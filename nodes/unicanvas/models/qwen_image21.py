"""Qwen-Image-2.1 model family, Viggle turbo LoRA (spec section 9).

Model stack (official Qwen-Image-2.1 architecture, ComfyUI-native weights from
Comfy-Org/Qwen-Image-2.1): 7B / 32-layer single-stream DiT diffusion model,
Qwen3-VL 8B text encoder (encodes instructions and condition images), and the
64-channel RGBA image VAE with 16x spatial compression. Loading follows ComfyUI
core (>= 0.37) node semantics: UNETLoader, CLIPLoader (type "qwen_image") and
VAELoader, driven through ``DiffusionModelUniCanvasLoader``.
"""

from __future__ import annotations

import math
import os
import threading
from dataclasses import dataclass, field
from typing import Any, ClassVar

import torch
from PIL import Image

from ..comfy_bridge import _call_comfy_node
from ..debug import _conditioning_debug, _latent_debug, _uc_log
from ..loaders import _load_generation_assets
from ..imaging import _decode_data_url, _pil_rgba_to_image_tensor, _pil_to_image_tensor, _pil_to_mask_image
from ..latents import _encode_source_latent, _unwrap_latent_samples
from .. import loras
from ..loras import LoraRequirement, _lora_name_matches
from ..paths import _get_full_path_agnostic, _resolve_model_filename, _safe_get_folder_paths
from ..sampling import _ensure_direct_sampling_prompt_context, _report_comfy_sampling_progress, _suppress_direct_sampling_comfy_progress
from .base import UniCanvasModelModule, _reference_image_slots
from .capabilities import STANDARD_TASKS, ModelCapabilities, PromptGuide, ReferenceInputs
from .qwen_image21_inpaint import (
    Qwen21InpaintSampler,
    base_inpaint_sigmas,
    official_turbo_inpaint_sigmas,
    prepare_inpaint_masks,
)
from .qwen_image21_viggle import apply_viggle_turbo_lora, has_viggle_turbo, viggle_turbo_sigmas



# Official Qwen-Image-2.1 subject-extraction instruction (Comfy-Org workflow
# template image_qwen_image_2_1_background_removal.json) used by
# QwenImage21UniCanvasModule.remove_background().
QWEN_IMAGE21_SUBJECT_EXTRACTION_PROMPT = "Remove the background, and output a PNG image"

def _qwen21_sampling_model(model: Any, settings: dict[str, Any] | None = None):
    settings = settings or {}
    device = settings.get("qwen21_cache_device")
    dtype = settings.get("qwen21_cache_dtype")
    model = _call_comfy_node(
        "QwenImage21Cache", model=model,
        device=device if device in ("auto", "gpu", "cpu", "off") else "auto",
        dtype=dtype if dtype in ("default", "int8", "int4") else "default",
    )[0]
    # Use ComfyUI's SDPA backend for QI2 reference attention after fatal CK-path failures.
    return _call_comfy_node("ModelAttentionBackend", model=model, attention="pytorch attention")[0]


def _uses_official_turbo_checkpoint(model: Any, settings: dict[str, Any]) -> bool:
    # Native loader metadata also identifies the checkpoint in config-fed draws.
    patcher_init = getattr(model, "cached_patcher_init", None)
    args = patcher_init[1] if patcher_init else ()
    filename = args[0] if args and isinstance(args[0], (str, os.PathLike)) else None
    if filename is None and settings.get("model_loader") != "external":
        key = "gguf_model_name" if settings.get("model_loader") == "gguf" else "diffusion_model_name"
        filename = settings.get(key)
    name = str(filename or "").replace("\\", "/").rsplit("/", 1)[-1].lower().replace("-", "_")
    return name.startswith(("qwen_image_2.1_turbo_", "qwen_image_2.1_turbo."))


QWEN_IMAGE21_DEFAULTS: dict[str, Any] = {
    "generation_mode": "qwen_image21",
    "model_loader": "diffusion_model",
    "diffusion_model_name": "qwen_image_2.1_int8_convrot.safetensors",
    "clip_name": "qwen3vl_8b_int8_convrot.safetensors",
    "vae_name": "qwen_image_2.1_vae_bf16.safetensors",
    "clip_type": "qwen_image",
    "sampler": "euler",
    "sampler_name": "euler",
    "scheduler": "simple",
    # Viggle turbo on by default: 6 steps at CFG 1 (verified subject extraction in ~9 s).
    "steps": 6,
    "cfg": 1.0,
    "denoise": 0.75,
    "qwen21_turbo_enabled": True,
    "qwen_lora_name": "",  # filled below with the turbo LoRA name
    "qwen_lora_strength": 1.0,
    "qwen21_outpaint_lora_name": "",  # filled below with the outpaint LoRA name
    "qwen21_outpaint_lora_strength": 1.0,
    "lora_stack": [],
}

# Viggle QI2.1 turbo (v0.2.1, 6-step DMD distillation, https://huggingface.co/Viggle/
# Qwen-Image-2.1-viggle-turbo): the LoRA student variant applied over the base
# transformer, following the same "turbo switch" pattern as the other families.
QWEN21_TURBO_LORA_REPO_ID = "Viggle/Qwen-Image-2.1-viggle-turbo"
QWEN21_TURBO_LORA_REVISION = "b77064be8b3f0b1a13c6a212067cb3d281c60c84"
QWEN21_TURBO_LORA_FILENAME = "Qwen-Image-2.1-viggle-turbo-v0.2.1-6step-lora-r128.safetensors"
QWEN21_TURBO_LORA_NAME = f"QI2/Viggle/{QWEN21_TURBO_LORA_FILENAME}"
QWEN21_TURBO_STEPS = 6
QWEN_IMAGE21_DEFAULTS["qwen_lora_name"] = QWEN21_TURBO_LORA_NAME

# AusBoss QI2.1 outpaint LoRA v2 (https://huggingface.co/ausboss/Qwen-Image-2.1-Outpaint-LoRA):
# trained on canvases padded with flat gray #808080.
QWEN21_OUTPAINT_LORA_REPO_ID = "ausboss/Qwen-Image-2.1-Outpaint-LoRA"
QWEN21_OUTPAINT_LORA_REVISION = "449336db42ff074aee970ba0facc0ac0feb77863"
QWEN21_OUTPAINT_LORA_FILENAME = "qwen-image-2.1-outpaint-v2.safetensors"
QWEN21_OUTPAINT_LORA_NAME = f"ausboss/{QWEN21_OUTPAINT_LORA_FILENAME}"
QWEN21_OUTPAINT_FILL = (128, 128, 128)
QWEN21_OUTPAINT_INSTRUCTION = "Outpaint the image: replace the solid gray areas with a seamless continuation of the scene, keeping the existing picture unchanged."
QWEN_IMAGE21_DEFAULTS["qwen21_outpaint_lora_name"] = QWEN21_OUTPAINT_LORA_NAME
QWEN21_POSE_LORA_REPO_ID = "MIUProject/VNCCS_PoseStudio_QI2.1"
QWEN21_POSE_LORA_REVISION = "7bec8407e327be44d0b5dd75adb43341fe6919a4"
QWEN21_POSE_LORA_FILENAME = "VNCCS_QI2_PoseStudioV3.safetensors"
QWEN21_POSE_LORA_NAME = f"QI2.1/VNCCS/{QWEN21_POSE_LORA_FILENAME}"
_QWEN21_POSE_LORA_LOCK = threading.Lock()
_QWEN21_POSE_LORA_DOWNLOAD: dict[str, Any] = {"status": "missing", "progress": 0.0, "message": "Missing"}

_QWEN21_TURBO_LORA_LOCK = threading.Lock()
_QWEN21_TURBO_LORA_DOWNLOAD: dict[str, Any] = {"status": "missing", "progress": 0.0, "message": "Missing"}
_QWEN21_OUTPAINT_LORA_LOCK = threading.Lock()
_QWEN21_OUTPAINT_LORA_DOWNLOAD: dict[str, Any] = {"status": "missing", "progress": 0.0, "message": "Missing"}


def _resolve_hf_lora(repo_id: str, revision: str, filename: str, lora_name: str, lock, status: dict[str, Any], label: str) -> str:
    """Resolve a pinned Hugging Face LoRA, downloading it into models/loras/<dir of lora_name>/.

    Returns the ComfyUI loras-relative name used by _apply_lora_cached. Any installed copy
    with the same file name counts (e.g. loras/qwen/<file>).
    """
    import shutil

    import folder_paths

    def installed_name() -> str | None:
        name = _resolve_model_filename(folder_paths, "loras", lora_name, allow_subfolder_fallback=True)
        path = _get_full_path_agnostic(folder_paths, "loras", name)
        return name if path and os.path.exists(path) else None

    found = installed_name()
    if found:
        return found
    with lock:
        found = installed_name()
        if found:
            return found
        status.update({"status": "downloading", "progress": 0.1, "message": f"Downloading {label}"})
        try:
            from huggingface_hub import hf_hub_download

            cached = hf_hub_download(repo_id=repo_id, filename=filename, revision=revision, token=False)
            lora_dirs = _safe_get_folder_paths(folder_paths, "loras")
            if not lora_dirs:
                raise RuntimeError("no ComfyUI loras folder is configured")
            target_dir = os.path.join(lora_dirs[0], os.path.dirname(lora_name))
            os.makedirs(target_dir, exist_ok=True)
            target = os.path.join(target_dir, filename)
            if os.path.abspath(cached) != os.path.abspath(target):
                shutil.copyfile(cached, target)
            status.update({"status": "success", "progress": 1.0, "message": "Installed"})
            return lora_name
        except Exception as exc:
            status.update({"status": "error", "progress": 0.0, "message": str(exc)})
            raise RuntimeError(f"[VNCCS UniCanvas] {label} download failed: {exc}") from exc


def resolve_qwen21_turbo_lora() -> str:
    """Resolve (downloading when missing) the Viggle QI2.1 turbo LoRA into models/loras/QI2/Viggle/."""
    return _resolve_hf_lora(
        QWEN21_TURBO_LORA_REPO_ID, QWEN21_TURBO_LORA_REVISION, QWEN21_TURBO_LORA_FILENAME, QWEN21_TURBO_LORA_NAME,
        _QWEN21_TURBO_LORA_LOCK, _QWEN21_TURBO_LORA_DOWNLOAD, "Viggle QI2.1 turbo LoRA",
    )


def resolve_qwen21_outpaint_lora() -> str:
    """Resolve (downloading when missing) the AusBoss QI2.1 outpaint LoRA into models/loras/ausboss/."""
    return _resolve_hf_lora(
        QWEN21_OUTPAINT_LORA_REPO_ID, QWEN21_OUTPAINT_LORA_REVISION, QWEN21_OUTPAINT_LORA_FILENAME,
        QWEN21_OUTPAINT_LORA_NAME, _QWEN21_OUTPAINT_LORA_LOCK, _QWEN21_OUTPAINT_LORA_DOWNLOAD, "QI2.1 outpaint LoRA",
    )


def resolve_qwen21_pose_lora() -> str:
    """Reuse an installed Pose Studio LoRA or download the pinned public version."""
    return _resolve_hf_lora(
        QWEN21_POSE_LORA_REPO_ID, QWEN21_POSE_LORA_REVISION, QWEN21_POSE_LORA_FILENAME,
        QWEN21_POSE_LORA_NAME, _QWEN21_POSE_LORA_LOCK, _QWEN21_POSE_LORA_DOWNLOAD, "QI2.1 Pose Studio LoRA",
    )


# Editing prompts are short imperatives with a preserve clause (Qwen-Image-2.1 prompt guide,
# https://github.com/kjranyone/qwen-image-2.1-prompt-guide - image-editing.md).
QWEN_IMAGE21_EDIT_PROMPT_GUIDE = PromptGuide(
    hint="Change X to Y. Keep everything else unchanged.",
    guide=(
        "Editing prompts are short imperative sentences in one paragraph: name only what should "
        "change and lock the rest with a preserve clause (\"Keep everything else unchanged\"). "
        "Refer to preserved things by role or position instead of re-describing them, use "
        "affirmative, decisive wording, and make one logical change per pass - chain a few small "
        "edits for big changes.\n\n"
        "With references, give each connected image a role. When Use Layers is enabled and an "
        "image is present, <image1> is the working area and <image2>, <image3>, ... are donors "
        "of a person, product, background or style. Otherwise uploads start at <image1>. "
        "(\"Place <image2>'s character in <image1>. Keep hairstyle, clothing and facial features "
        "identical.\"). Describe what should appear in the inpaint mask. Inpaint uploads start at "
        "<image1>, and Use Layers adds the clean working area after the uploads. For outpaint describe what "
        "extends into the empty area. Text to keep or write goes in quotes, verbatim."
    ),
    examples=(
        "Change the background to a sunset beach. Keep the subject, pose, and lighting unchanged.",
        "Re-render <image1> in the art style of <image2>. Preserve subject identity, clothing, and layout.",
    ),
    sources=("https://github.com/kjranyone/qwen-image-2.1-prompt-guide/blob/main/skills/qwen-image-prompt-en/references/image-editing.md",),
)


@dataclass(frozen=True)
class QwenImage21UniCanvasModule(UniCanvasModelModule):
    """UniCanvas adapter for Qwen-Image-2.1 (RGBA by default).

    Inpaint denoises the source latent inside a gradient mask. Other draws start
    from an empty latent at full denoise. Outpaint fills gray holes.
    The decoded alpha channel is preserved.
    """

    capabilities: ModelCapabilities = ModelCapabilities(
        label="Qwen Edit 2.1",
        supports_pose_edit=True,
        tasks=(
            STANDARD_TASKS["text_to_image"],
            *(STANDARD_TASKS[key].with_prompt_guide(QWEN_IMAGE21_EDIT_PROMPT_GUIDE) for key in ("image_to_image", "inpaint", "outpaint")),
        ),
        references=ReferenceInputs(max_images=10, slot_label="<image{n}>"),
        default_loader="diffusion_model",
        prompt_guide=PromptGuide(
            hint="Fluent English sentences, subject first; text to draw goes in \"double quotes\"",
            guide=(
                "Qwen-Image-2.1 is prompted with natural sentences, never tag lists or (term:1.5) "
                "weights. Front-load the subject, then environment, style, composition and lighting. "
                "Any text that must appear in the image goes in double quotes, verbatim. Do not add "
                "quality boosters (masterpiece, 8K, highly detailed) and do not write aspect ratios or "
                "resolution in the prompt - use the size controls. Layouts and posters need a longer, "
                "observational paragraph.\n\n"
                "The model supports RGBA output; UniCanvas preserves its alpha channel without adding "
                "transparency instructions. Describe any desired background in your prompt. With reference images "
                "connected, name them <image1>, <image2>, ... in connected order. The working area "
                "comes first only when Use Layers is enabled and the bbox contains an image; with no "
                "references do not use tags. At CFG 1 (the default and the Viggle turbo) the negative "
                "prompt has no effect."
            ),
            examples=('A neon shop sign that reads "GRAND OPENING", rainy night, reflections on wet pavement.',),
            sources=(
                "https://github.com/kjranyone/qwen-image-2.1-prompt-guide",
                "README.md#qwen-image-21",
            ),
        ),
    )

    key: str = "qwen_image21"
    aliases: tuple[str, ...] = ("qwen-image-2.1", "qwen_image_21", "qwenimage21", "qi21", "qwen21")
    defaults: dict[str, Any] = field(default_factory=lambda: dict(QWEN_IMAGE21_DEFAULTS))
    is_edit_model: bool = True
    sequential_images: ClassVar[bool] = True
    decode_tiled: ClassVar[bool] = False

    sampling_scratch_keys: ClassVar[tuple[str, ...]] = (
        "_qwen21_source_empty",
        "_qwen21_clip",
        "_qwen21_prompts",
        "_qwen21_prompt",
        "_qwen21_negative_prompt",
        "_qwen21_pose_edit",
        "_attention_backend",
    )
    lora_requirements: tuple[LoraRequirement, ...] = (
        LoraRequirement(
            name_setting="qwen_lora_name",
            strength_setting="qwen_lora_strength",
            default_strength=0.0,
            require_positive_strength=True,
            clip_strength=0.0,
            # Looked up at call time so the lazy download (and tests) can replace it.
            resolver=lambda: resolve_qwen21_turbo_lora(),
            resolve_match=QWEN21_TURBO_LORA_NAME,
            # Viggle turbo needs its own schedule after the native LoRA loader.
            apply=lambda model, clip, name, strength: (
                apply_viggle_turbo_lora(model, clip, name, strength)
                if _lora_name_matches(name, QWEN21_TURBO_LORA_NAME)
                else loras._apply_lora_cached(model, clip, name, strength, clip_strength=0.0)
            ),
            description="Qwen-Image-2.1 LoRA (Viggle turbo downloads on first use)",
        ),
        LoraRequirement(
            name_setting="qwen21_outpaint_lora_name",
            strength_setting="qwen21_outpaint_lora_strength",
            draw_modes=frozenset({"outpaint"}),
            require_positive_strength=True,
            clip_strength=0.0,
            resolver=lambda: resolve_qwen21_outpaint_lora(),
            resolve_match=QWEN21_OUTPAINT_LORA_NAME,
            description="Qwen-Image-2.1 outpaint LoRA (AusBoss v2, downloads on first use)",
        ),
        LoraRequirement(
            name_setting="qwen21_pose_lora_name",
            default_name=QWEN21_POSE_LORA_NAME,
            enabled_setting="_qwen21_pose_edit",
            required=True,
            fixed_strength=1.0,
            clip_strength=0.0,
            resolver=lambda: resolve_qwen21_pose_lora(),
            resolve_match=QWEN21_POSE_LORA_NAME,
            description="Qwen Edit 2.1 Pose Studio LoRA (pose layers only)",
        ),
    )

    def normalize_settings(self, settings: dict[str, Any]) -> dict[str, Any]:
        settings["denoise"] = 1.0
        return settings

    def decode_uploaded_reference(self, data_url: str) -> Any:
        return _pil_rgba_to_image_tensor(_decode_data_url(data_url, "RGBA"))

    def supports_step_cache(self, settings: dict[str, Any]) -> bool:
        return False

    def prepare_model_for_sampling(self, ctx) -> Any:
        model = _qwen21_sampling_model(ctx.model, ctx.settings)
        ctx.settings["_attention_backend"] = "attention_pytorch"
        return model

    def prepare_masked_inputs(self, ctx) -> None:
        ctx.settings["_qwen21_source_empty"] = ctx.source_empty
        if not ctx.pose_images and ctx.mode != "outpaint":
            ctx.reference_image_tensor = _pil_rgba_to_image_tensor(ctx.source_rgba)

    def prepare_masks(self, ctx, mask_image: Image.Image, original_mask: Image.Image) -> tuple[Image.Image, Image.Image]:
        if ctx.mode != "inpaint":
            return super().prepare_masks(ctx, mask_image, original_mask)
        size = self.canvas_latent_image_size(ctx.width, ctx.height)
        return prepare_inpaint_masks(original_mask, size, ctx.output_size, ctx.request.coherence_edge_size, ctx.request.mask_blur)

    def prepare_pose_edit(self, ctx) -> None:
        super().prepare_pose_edit(ctx)
        ctx.settings["_qwen21_pose_edit"] = True

    def on_masked_mode_dropped(self, ctx) -> None:
        # An empty outpaint mask turned the draw into img2img after the LoRAs were applied:
        # rebuild the model so the outpaint LoRA does not leak into the img2img run.
        if ctx.request.mode != "outpaint" or self.lora_requirements[1].resolve({**ctx.settings, "draw_mode": "outpaint"}) is None:
            return
        model, clip, _vae = _load_generation_assets(ctx.settings)
        ctx.model, ctx.clip = self.apply_loras(*self.clone_assets(model, clip), ctx.settings)
        self.bind_draw_assets(ctx)

    def outpaint_prompt_suffix(self) -> str:
        return ""

    def prepare_outpaint_reference_image(self, source_rgba: Image.Image, mask_image: Image.Image, draw_id: str) -> Image.Image:
        # The outpaint LoRA was trained on canvases padded with flat gray #808080.
        background = Image.new("RGBA", source_rgba.size, (*QWEN21_OUTPAINT_FILL, 255))
        background.alpha_composite(source_rgba.convert("RGBA"))
        if mask_image is not None:
            # Keep the conditioning hole solid gray; feathering belongs to the paste mask.
            hole = _pil_to_mask_image(mask_image).point(lambda value: 255 if value > 8 else 0)
            background.paste((*QWEN21_OUTPAINT_FILL, 255), (0, 0, *source_rgba.size), hole)
        _uc_log(draw_id, "QI2.1 outpaint reference flattened on gray", {"source_size": source_rgba.size})
        return background.convert("RGB")

    def uses_edit_masked_latents(self, mode: str) -> bool:
        return False

    def uses_differential_diffusion(self, mode: str) -> bool:
        return False

    def reference_image_slots(self, image_tensor: Any, gen_settings: dict[str, Any] | None) -> dict[int, Any]:
        """Match the native encoder's consecutive numbering of connected images."""
        pose_images = (gen_settings or {}).get("_pose_edit_images")
        if pose_images:
            return dict(enumerate(pose_images, start=1))
        settings = gen_settings or {}
        if settings.get("draw_mode") == "inpaint":
            images = list(_reference_image_slots(None, settings).values())
            if image_tensor is not None and settings.get("edit_use_layers_as_reference") is not False:
                images.append(image_tensor)
            return dict(enumerate(images, start=1))
        if settings.get("draw_mode") == "outpaint":
            # The outpaint LoRA reads the gray-padded canvas as the first reference.
            settings = {**settings, "edit_use_layers_as_reference": True}
        slots = _reference_image_slots(image_tensor, settings)
        if (settings.get("draw_mode") == "txt2img" or settings.get("_qwen21_source_empty")) and settings.get("edit_use_layers_as_reference") is not False:
            slots.pop(1, None)
        return dict(enumerate(slots.values(), start=1))

    def assemble_instruction(self, prompt: str, slots, outpaint: bool = False, use_layers: bool = True) -> str:
        """Outpaint uses the LoRA's trigger followed by the user's instruction."""
        prompt = str(prompt or "")
        if outpaint and not prompt.lstrip().lower().startswith("outpaint the image:"):
            return f"{QWEN21_OUTPAINT_INSTRUCTION} {prompt}".strip()
        return prompt

    def encode_prompt(self, clip: Any, text: str, gen_settings: dict[str, Any]):
        # The Qwen3-VL encoder needs the <image N> condition images, so the real
        # encode is deferred to prepare_reference_conditioning. The draw flow
        # calls this for the positive prompt first and the negative prompt
        # second; collect both for the deferred encode.
        prompts = gen_settings.setdefault("_qwen21_prompts", [])
        prompts.append(text or "")
        gen_settings["_qwen21_prompt"] = prompts[0]
        gen_settings["_qwen21_negative_prompt"] = prompts[1] if len(prompts) > 1 else ""
        gen_settings.setdefault("_qwen21_clip", clip)
        return [[torch.zeros(1, 4), {}]]

    def prepare_reference_conditioning(
        self,
        positive: Any,
        negative: Any,
        vae: Any,
        image_tensor: torch.Tensor,
        gen_settings: dict[str, Any],
        draw_id: str = "unknown",
        *,
        preserve_canvas_size: bool = True,
    ) -> tuple[Any, Any]:
        try:
            scale = float(gen_settings.get("inference_scale", 1.0))
        except (TypeError, ValueError, OverflowError):
            scale = 1.0
        scale = max(0.5, min(3.0, scale)) if math.isfinite(scale) and scale else 1.0
        megapixels = math.floor(scale ** 2 * 10 + 0.5) / 10
        resolution = 32 * round(32 * math.sqrt(megapixels))
        if vae is None:
            raise RuntimeError("[VNCCS UniCanvas] Qwen-Image-2.1 requires the 64-channel RGBA image VAE.")
        clip = gen_settings.get("_qwen21_clip") or (gen_settings.get("_external") or {}).get("clip")
        if clip is None:
            raise RuntimeError("[VNCCS UniCanvas] Qwen-Image-2.1 requires a Qwen3-VL text encoder (CLIP).")
        slots = self.reference_image_slots(image_tensor, gen_settings)
        use_layers = gen_settings.get("edit_use_layers_as_reference") is not False
        mode = gen_settings.get("draw_mode")
        pose_edit = bool(gen_settings.get("_pose_edit_images"))
        instruction = str(gen_settings.get("_qwen21_prompt") or "") if pose_edit else self.assemble_instruction(
            gen_settings.get("_qwen21_prompt"), slots, outpaint=mode == "outpaint", use_layers=use_layers,
        )
        negative_prompt = str(gen_settings.get("_qwen21_negative_prompt") or "")
        condition_images = {slot: self._prepare_qi21_condition_image(tensor) for slot, tensor in slots.items()}
        if preserve_canvas_size and pose_edit:
            resolution = 0
        elif mode == "inpaint":
            resolution = 1024
        elif preserve_canvas_size and slots and slots.get(1) is image_tensor:
            # The encoder has one resolution for every slot, so scale only the extra references here.
            for slot, image in condition_images.items():
                if slot == 1:
                    continue
                height, width = image.shape[1:3]
                ratio = math.sqrt(width / height)
                target_w = max(32, 32 * round(resolution * ratio / 32))
                target_h = max(32, 32 * round(resolution / ratio / 32))
                if (width, height) != (target_w, target_h):
                    condition_images[slot] = _call_comfy_node(
                        "ImageScale", image=image[:1], width=target_w, height=target_h, upscale_method="lanczos", crop="disabled",
                    )[0]
            resolution = 0
        positive, negative = self._encode_qi21(
            clip=clip,
            vae=vae,
            prompt=instruction,
            negative_prompt=negative_prompt,
            images=condition_images,
            resolution=resolution,
            draw_id=draw_id,
        )
        _uc_log(
            draw_id,
            "Qwen-Image-2.1 conditioning prepared",
            {
                "slots": sorted(slots),
                "encoder_resolution": resolution,
                "positive": _conditioning_debug(positive),
                "negative": _conditioning_debug(negative),
            },
        )
        return positive, negative

    def remove_background(self, image: torch.Tensor, settings: dict[str, Any] | None = None) -> torch.Tensor:
        """QI2.1 RGBA subject extraction over the pixels (spec 10.3).

        Contract: (H,W,3) float 0..1 in, (H,W,4) float 0..1 out where the
        alpha channel carries the extracted subject mask. ``settings`` (loader,
        model files, steps, cfg, scheduler, seed) override the family defaults.
        """
        pixels = self._require_rgb_pixels(image)
        rgba = self._subject_extraction(pixels, settings)
        return self._coerce_rgba_result(rgba, pixels.shape[:2])

    def _require_rgb_pixels(self, image: Any) -> torch.Tensor:
        if not torch.is_tensor(image):
            raise ValueError("[VNCCS UniCanvas] Remove bg – QI2.1 expects a torch.Tensor (H,W,3) float 0..1 image.")
        if image.ndim != 3 or int(image.shape[-1]) != 3:
            raise ValueError(
                f"[VNCCS UniCanvas] Remove bg – QI2.1 expects a (H,W,3) image tensor, got {tuple(image.shape)}."
            )
        if not torch.is_floating_point(image):
            raise ValueError("[VNCCS UniCanvas] Remove bg – QI2.1 expects a float 0..1 image tensor.")
        return image.clamp(0.0, 1.0)

    def _coerce_rgba_result(self, rgba: Any, size) -> torch.Tensor:
        if not torch.is_tensor(rgba):
            raise RuntimeError("[VNCCS UniCanvas] Remove bg – QI2.1 subject extraction returned no image.")
        result = rgba.detach().float()
        while result.ndim > 3 and int(result.shape[0]) == 1:
            result = result[0]
        if result.ndim == 4:
            result = result[0]
        if result.ndim != 3 or int(result.shape[-1]) != 4:
            raise RuntimeError(
                "[VNCCS UniCanvas] Remove bg – QI2.1 subject extraction must return an RGBA image, "
                f"got {tuple(result.shape)}."
            )
        target_h, target_w = int(size[0]), int(size[1])
        if (int(result.shape[0]), int(result.shape[1])) != (target_h, target_w):
            result = torch.nn.functional.interpolate(
                result.permute(2, 0, 1).unsqueeze(0),
                size=(target_h, target_w),
                mode="bilinear",
                align_corners=False,
            )[0].permute(1, 2, 0)
        return result.clamp(0.0, 1.0)

    def _subject_extraction(self, pixels: torch.Tensor, settings: dict[str, Any] | None = None) -> torch.Tensor:
        """Run the QI2.1 RGBA subject-extraction flow over the pixels.

        Uses the by-name QI2.1 stack (UNETLoader/CLIPLoader/VAELoader
        semantics) with the subject-extraction instruction; decoded alpha is preserved.
        """
        draw_id = "remove_background"
        # The public contract hands over (H,W,3) pixels; run the flow over the
        # batched (1,H,W,3) layout that every other call path uses.
        if pixels.ndim == 3:
            pixels = pixels.unsqueeze(0)
        gen_settings = dict(QWEN_IMAGE21_DEFAULTS)
        gen_settings.update(settings or {})
        if "lora_stack" in (settings or {}):
            # Remove bg picks its (turbo) LoRA explicitly, "None" included: no family default.
            # A picked Viggle turbo still goes through the family rule and its schedule;
            picked = next(
                (item for item in gen_settings.get("lora_stack") or []
                 if isinstance(item, dict) and _lora_name_matches(item.get("name"), QWEN21_TURBO_LORA_NAME)),
                None,
            )
            gen_settings["qwen_lora_name"] = QWEN21_TURBO_LORA_NAME if picked else ""
            if picked:
                gen_settings["qwen_lora_strength"] = float(picked.get("strength", 1.0))
        gen_settings["draw_mode"] = "img2img"
        gen_settings["_draw_id"] = draw_id
        try:
            model, clip, vae = _load_generation_assets(gen_settings)
        except Exception as exc:
            raise RuntimeError(
                "[VNCCS UniCanvas] Remove bg – QI2.1 requires a Qwen-Image-2.1 stack "
                f"(UNETLoader/CLIPLoader/VAELoader): {exc}"
            ) from exc
        # The family's LoRA rules plus the optional turbo LoRA picked for Remove bg.
        model, clip = self.apply_loras(*self.clone_assets(model, clip), gen_settings)
        model = _qwen21_sampling_model(model)
        gen_settings["_qwen21_clip"] = clip
        gen_settings["_qwen21_prompt"] = str(gen_settings.get("prompt") or "").strip() or QWEN_IMAGE21_SUBJECT_EXTRACTION_PROMPT
        gen_settings["_qwen21_negative_prompt"] = ""
        height, width = pixels.shape[1:3]
        gen_settings.setdefault("inference_scale", math.sqrt(width * height) / 1024)
        positive, negative = self.prepare_reference_conditioning(
            None, None, vae, pixels, gen_settings, draw_id, preserve_canvas_size=False,
        )
        latent = self.create_empty_latent(width, height, gen_settings, draw_id)
        sampled = self.sample_latent(
            model=model,
            positive=positive,
            negative=negative,
            latent=latent,
            seed=int(gen_settings.get("seed") or 0),
            steps=int(gen_settings.get("steps") or 40),
            cfg=float(gen_settings.get("cfg") or 1.0),
            sampler_name=str(gen_settings.get("sampler_name") or "euler"),
            scheduler=str(gen_settings.get("scheduler") or "simple"),
            denoise=1.0,
            gen_settings=gen_settings,
            draw_id=draw_id,
        )
        decoded = self.decode_samples(vae, sampled, gen_settings)
        if torch.is_tensor(decoded) and decoded.ndim == 4:
            return decoded[0]
        return decoded

    def _prepare_qi21_condition_image(self, image: Any) -> torch.Tensor:
        if not torch.is_tensor(image):
            raise ValueError("[VNCCS UniCanvas] Qwen-Image-2.1 condition image must be a tensor.")
        tensor = image
        if tensor.ndim == 3:
            tensor = tensor.unsqueeze(0)
        if tensor.ndim != 4:
            raise ValueError("[VNCCS UniCanvas] Qwen-Image-2.1 condition image must be RGB or RGBA.")
        if not torch.is_floating_point(tensor):
            tensor = tensor.float()
        if tensor.numel() and float(tensor.detach().max()) > 1.5:
            tensor = tensor / 255.0
        tensor = tensor.clamp(0.0, 1.0)
        channels = int(tensor.shape[-1])
        if channels == 1:
            return tensor.repeat(1, 1, 1, 3)
        if channels not in {3, 4}:
            raise ValueError("[VNCCS UniCanvas] Qwen-Image-2.1 condition image must be RGB or RGBA.")
        return tensor

    def _encode_qi21(
        self,
        clip: Any,
        vae: Any,
        prompt: str,
        negative_prompt: str,
        images: dict[int, Any],
        resolution: int,
        draw_id: str = "unknown",
    ) -> tuple[Any, Any]:
        """Encode the instruction and <image N> condition images with the
        Qwen3-VL 8B text encoder through ComfyUI core's TextEncodeQwenImage21.

        The node takes the condition images as its Autogrow ``images`` dict
        ({"image_1": ..., "image_2": ...}). V3 nodes are called through a
        ``**kwargs`` wrapper, so executor-style "images.image_N" keys must not be
        passed as well: execute() rejects them.
        """
        slot_images = {f"image_{slot}": tensor for slot, tensor in sorted(images.items())}
        encoded = _call_comfy_node(
            "TextEncodeQwenImage21",
            clip=clip,
            vae=vae,
            prompt=prompt,
            negative_prompt=negative_prompt or "",
            resolution=int(resolution),
            images=slot_images,
        )
        if encoded is None:
            raise RuntimeError("[VNCCS UniCanvas] Qwen-Image-2.1 text encoding returned no conditioning.")
        if isinstance(encoded, (list, tuple)):
            positive = encoded[0]
            negative = encoded[1] if len(encoded) > 1 else None
        else:
            positive = encoded
            negative = None
        if negative is None:
            negative = [(torch.zeros_like(cond[0]), cond[1]) for cond in positive]
        return positive, negative

    def sample_latent(
        self,
        model: Any,
        positive: Any,
        negative: Any,
        latent: Any,
        seed: int,
        steps: int,
        cfg: float,
        sampler_name: str,
        scheduler: str,
        denoise: float,
        gen_settings: dict[str, Any],
        draw_id: str = "unknown",
        width: int | None = None,
        height: int | None = None,
    ):
        external = gen_settings.get("_external")
        config_loras = loras._active_lora_names(external.get("lora_stack") if isinstance(external, dict) else None)
        inpaint = gen_settings.get("draw_mode") == "inpaint"
        official_turbo = inpaint and _uses_official_turbo_checkpoint(model, gen_settings)
        # A Viggle LoRA merged by a linked VNCSS Config still needs the student schedule.
        viggle = not official_turbo and (has_viggle_turbo(model) or loras._lora_name_in(QWEN21_TURBO_LORA_NAME, config_loras))
        if not (inpaint or viggle):
            return super().sample_latent(
                model, positive, negative, latent, seed, steps, cfg, sampler_name, scheduler,
                denoise, gen_settings, draw_id,
            )
        if viggle and (int(steps) != QWEN21_TURBO_STEPS or abs(float(cfg) - 1.0) > 1e-6 or (not inpaint and denoise != 1.0)):
            raise ValueError("[VNCCS UniCanvas] QI2 turbo requires 6 steps, CFG 1 and denoise 1.")
        if official_turbo:
            sigmas = official_turbo_inpaint_sigmas(steps)
        elif viggle:
            sigmas = viggle_turbo_sigmas(latent)
        else:
            height, width = latent["samples"].shape[-2:]
            sigmas = base_inpaint_sigmas(steps, height * width)
        total = len(sigmas) - 1
        _ensure_direct_sampling_prompt_context()
        _uc_log(draw_id, "QI2.1 sampling", {
            "sigmas": [round(float(s), 4) for s in sigmas], "cfg": cfg, "seed": seed,
            "turbo": "official" if official_turbo else "viggle" if viggle else False, "inpaint": inpaint,
        })
        noise = _call_comfy_node("RandomNoise", noise_seed=seed)[0]
        if inpaint and cfg > 1.0 and not viggle:
            guider = _call_comfy_node("CFGGuider", model=model, positive=positive, negative=negative, cfg=cfg)[0]
        else:
            guider = _call_comfy_node("BasicGuider", model=model, conditioning=positive)[0]
        sampler = Qwen21InpaintSampler() if inpaint else _call_comfy_node("KSamplerSelect", sampler_name="euler")[0]
        with _suppress_direct_sampling_comfy_progress(), _report_comfy_sampling_progress(draw_id, total):
            out = _call_comfy_node("SamplerCustomAdvanced", noise=noise, guider=guider, sampler=sampler,
                                   sigmas=sigmas, latent_image=latent)[0]
        if inpaint:
            out.pop("noise_mask", None)
        _uc_log(draw_id, "QI2.1 sampling output", _latent_debug(out))
        return out

    # -- draw hooks -----------------------------------------------------------------------

    @staticmethod
    def canvas_latent_image_size(width: int, height: int) -> tuple[int, int]:
        # Match the native encoder's 32 px rounding for older inference sizes.
        return max(32, 32 * round(width / 32)), max(32, 32 * round(height / 32))

    def prepare_generation_latent(self, ctx) -> Any:
        ctx.denoise = ctx.settings["denoise"] = 1.0
        size = self.canvas_latent_image_size(ctx.width, ctx.height)
        if ctx.mode == "inpaint":
            if ctx.source_empty or ctx.mask is None:
                raise ValueError("Qwen inpaint requires an image and a mask inside the bbox.")
            image = ctx.image_tensor if ctx.source.size == size else _pil_to_image_tensor(ctx.source.resize(size, Image.Resampling.LANCZOS))
            latent = _encode_source_latent(ctx.vae, image, None, 0, ctx.draw_id)
            latent["noise_mask"] = ctx.mask
        else:
            latent = self.create_empty_latent(*size, ctx.settings, draw_id=ctx.draw_id)
        _uc_log(ctx.draw_id, "Qwen-Image-2.1 latent prepared", {"mode": ctx.mode, "latent": _latent_debug(latent)})
        return latent

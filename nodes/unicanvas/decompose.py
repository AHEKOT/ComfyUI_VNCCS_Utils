"""Ming Image decomposition for the UniCanvas layer tool and MCP."""

from __future__ import annotations

import json
import math
import re

from .presets import _enqueue_preset_download, _unicanvas_enrich_asset

_MAX_LAYERS = 16
_REVISION = "6d403d8d73dcad7de33d60c856ceeb1e6a90e591"
_TACHIE_REVISION = "e4c6936fbd0ce832b2d0656d21c6679ce35f6188"
_TACHIE_FILES = {
    "turbo": "ming_image_0.2_design_layer_tachie_turbo_int8_convrot.safetensors",
    "turbo_v2": "ming_image_0.2_design_layer_tachie_v2_clean_ultra_turbo_int8_convrot.safetensors",
}
_VARIANTS = {
    "model": ("diffusion_models/ming_image_0.2_design_layer", {"int8_convrot": 6.18, "bf16": 12.3}),
    "encoder": ("text_encoders/ming_image_0.2_ling_mini_2.0_layer", {"w4a8": 12.8, "int8_convrot": 19.5, "bf16": 36.7}),
    "vae": ("vae/ming_image_vae", {"bf16": 0.254}),
}
_NODES = (
    "UNETLoader", "CLIPLoader", "VAELoader", "ModelSamplingFlux", "TextEncodeMingImageEdit",
    "ConditioningZeroOut", "EmptyQwenImageLayeredLatentImage", "KSampler", "LatentCutToBatch", "VAEDecode",
)
_SYSTEM = (
    "Analyze the reference image and user request for Ming Image layer decomposition. "
    "Return only a JSON array of exactly the requested number of objects with keys name and description, "
    "ordered by layer number from front to back. Write concise English names and visual descriptions. "
    "Each specified layer instruction belongs to its fixed position. For these, write only extra details "
    "visible in the reference about the specified contents (shape, colors, position, texture or markings). "
    "Do not rewrite the user's instruction, add other objects, move elements to other layers or invent occluded details. "
    "Use an empty description for a specified layer when no such details are visible. "
    "For each unspecified layer, choose its contents from the image and user request and describe them. "
    "Keep the requested count even if some layer instructions are empty."
)


def _asset(role, variant):
    prefix, sizes = _VARIANTS[role]
    if not isinstance(variant, str) or variant not in sizes:
        raise ValueError(f"Unknown Ming Image {role} variant.")
    path = f"{prefix}_{variant}.safetensors"
    return _unicanvas_enrich_asset({
        "variant": variant, "size_gb": sizes[variant], "hf_repo": "Comfy-Org/Ming-Image",
        "hf_path": path, "hf_revision": _REVISION, "local_path": f"models/{path}",
    }, f"decompose:{role}:{variant}")


def _tachie_model(profile):
    if not isinstance(profile, str) or profile not in _TACHIE_FILES:
        raise ValueError("Unknown Tachie profile.")
    filename = _TACHIE_FILES[profile]
    return _unicanvas_enrich_asset({
        "variant": profile, "size_gb": 6.18,
        "hf_repo": "LogicalKeizaiMan/Ming-Image-0.2-Tachie-Turbo",
        "hf_path": filename, "hf_revision": _TACHIE_REVISION,
        "local_path": f"models/diffusion_models/{filename}",
    }, f"decompose:tachie:{profile}")


def _selected(payload):
    profile = payload.get("tachie", "")
    if profile == "":
        model = _asset("model", payload.get("model", "int8_convrot"))
    else:
        model = _tachie_model(profile)
        if payload.get("model", model["variant"]) != model["variant"]:
            raise ValueError("Incompatible Tachie model selection.")
    return [
        model,
        _asset("encoder", payload.get("encoder", "w4a8")),
        _asset("vae", "bf16"),
    ]


def model_action(payload):
    if payload["action"] == "decompose_assets":
        from nodes import NODE_CLASS_MAPPINGS

        profile = payload.get("tachie", "")
        assets = {role: [_asset(role, variant) for variant in variants] for role, (_, variants) in _VARIANTS.items()
                  if role != "model" or profile == ""}
        required = list(_NODES)
        if profile != "":
            assets["model"] = [_tachie_model(profile)]
            required.append("ModelSamplingAuraFlow")
        return {
            "assets": assets,
            "max_layers": _MAX_LAYERS,
            "missing_nodes": [name for name in required if name not in NODE_CLASS_MAPPINGS],
        }
    queued = []
    for asset in _selected(payload):
        if not asset["installed"]:
            key = asset["download_key"]
            _enqueue_preset_download(key, asset)
            queued.append(key)
    return {"queued": queued}


def _text(value, label, maximum, *, optional=False):
    if not isinstance(value, str) or len(value) > maximum or (not optional and not value.strip()):
        raise ValueError(f"Invalid {label}.")
    return " ".join(value.split())


def _layer_spec(raw, count, instructions=None):
    if not isinstance(raw, list) or len(raw) != count:
        raise ValueError(f"Expected exactly {count} descriptions in layer order.")
    layers = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise ValueError(f"Invalid description for layer {index + 1}.")
        instruction = instructions[index] if instructions else ""
        name = _text(item.get("name", ""), "layer name", 160, optional=bool(instruction))
        description = _text(item.get("description", ""), "layer description", 1024, optional=bool(instruction))
        if instruction:
            name = name or f"Layer {index + 1}"
            description = f"{instruction.rstrip('. ')}. {description}".strip()
        layers.append({"name": name, "description": description})
    return layers


def format_prompt(layers, *, template=False):
    count = len(layers)
    lines = [f"Decompose this image into {count} layers with the following specifications:"]
    if not template:
        lines.append("")
    lines.append(f"Number of layers: {count}")
    for index, layer in enumerate(layers, 1):
        # Tachie body descriptions already include the subject in the editable text.
        label = "" if template else layer["name"].rstrip(". ") + ". "
        lines.append(f"Layer {index}: {label}{layer['description']}")
    return "\n".join(lines)


def validate_count(count):
    if type(count) is not int or not 1 <= count <= _MAX_LAYERS:
        raise ValueError(f"Layer count must be between 1 and {_MAX_LAYERS}.")
    return count


def _analyze(clip, image, count, request, instructions):
    from .prompt_enhance import generate_text

    text = json.dumps({"layer_count": count, "request": request, "layer_instructions": instructions}, ensure_ascii=False)
    answer = generate_text(clip, text, _SYSTEM, [image]).rsplit("</think>", 1)[-1].strip()
    answer = re.sub(r"^```(?:json)?\s*|\s*```$", "", answer, flags=re.IGNORECASE)
    try:
        raw = json.loads(answer)
    except ValueError as exc:
        raise ValueError("Prompt Enhancer did not return a layer list. Try again.") from exc
    return _layer_spec(raw, count, instructions)


def run_decomposition(payload):
    import torch
    from PIL import Image
    from nodes import NODE_CLASS_MAPPINGS

    from .comfy_bridge import _call_comfy_node
    from .draw import draw_model_operation
    from .imaging import _decode_data_url, _encode_png_data_url, _pil_rgba_to_image_tensor, _uc_rgba_tensor_to_image
    from .loaders import _load_generation_assets
    from .progress import _set_draw_progress
    from .prompt_enhance import load_enhance_clip, resolve_enhance_clip_name
    from .sampling import _sample_generation_latent_default

    count = validate_count(payload.get("layer_count"))
    draw_id = _text(payload.get("debug_id"), "job ID", 256)
    selection = _selected(payload)
    model, encoder, vae_file = selection
    turbo = bool(payload.get("tachie"))
    missing = [asset for asset in selection if not asset["installed"]]
    if missing:
        return {"missing_assets": missing}
    if any(name not in NODE_CLASS_MAPPINGS for name in _NODES):
        raise ValueError("Update ComfyUI to a version that supports Ming Image decomposition.")
    layers = _layer_spec(payload["layers"], count) if "layers" in payload else None
    image = _decode_data_url(payload.get("image"), "RGBA")
    scale = min(math.sqrt(1024 ** 2 / (image.width * image.height)), 2048 / max(image.size))
    width, height = (max(32, round(side * scale / 16) * 16) for side in image.size)
    source = image.resize((width, height), Image.Resampling.LANCZOS)

    with draw_model_operation(draw_id), torch.inference_mode():
        if layers is None:
            request = _text(payload.get("request", ""), "decomposition request", 4000, optional=True)
            instructions = payload.get("instructions", [""] * count)
            if not isinstance(instructions, list) or len(instructions) != count:
                raise ValueError(f"Expected {count} layer instruction fields.")
            instructions = [_text(item, "layer instruction", 500, optional=True) for item in instructions]
            _set_draw_progress(draw_id, "conditioning", 0.07, message="Analyzing image with Prompt Enhancer")
            pe_name = resolve_enhance_clip_name(payload.get("enhance_model"))
            clip = load_enhance_clip(pe_name)
            layers = _analyze(clip, source, count, request, instructions)
            del clip

        _set_draw_progress(draw_id, "loading", 0.19, message="Loading Ming Image")
        unet, clip, vae = _load_generation_assets({
            "model_loader": "diffusion_model", "diffusion_model_name": model["relative_name"],
            "clip_name": encoder["relative_name"], "clip_type": "lumina2", "vae_name": vae_file["relative_name"],
        })
        if turbo:
            unet, = _call_comfy_node("ModelSamplingAuraFlow", model=unet, shift=3.16)
        else:
            unet, = _call_comfy_node("ModelSamplingFlux", model=unet, max_shift=1.15, base_shift=0.5, width=width, height=height)
        prompt = format_prompt(layers, template=turbo and payload.get("stage") == "body")
        positive, = _call_comfy_node("TextEncodeMingImageEdit", clip=clip, vae=vae, prompt=prompt,
                                     images={"image_1": _pil_rgba_to_image_tensor(source)})
        del clip
        negative, = _call_comfy_node("ConditioningZeroOut", conditioning=positive)
        latent, = _call_comfy_node("EmptyQwenImageLayeredLatentImage", width=width, height=height, layers=count, batch_size=1)
        steps, cfg = (6, 1.0) if turbo else (12, 2.0)
        sampled = _sample_generation_latent_default(unet, positive, negative, latent, 1234, steps, cfg,
                                                    "euler", "simple", 1.0, {}, draw_id)
        del unet, positive, negative, latent
        _set_draw_progress(draw_id, "decoding", 0.89, message="Decoding transparent layers")
        batch, = _call_comfy_node("LatentCutToBatch", samples=sampled, dim="t", slice_size=1)
        if batch["samples"].shape[0] != count + 1:
            raise RuntimeError("Ming Image returned an unexpected number of layers.")
        output = []
        for index, layer in enumerate(layers, 1):
            _set_draw_progress(draw_id, "decoding", 0.89 + 0.1 * (index - 1) / count,
                               index, count, f"Decoding layer {index}/{count}")
            frame, = _call_comfy_node("VAEDecode", vae=vae,
                                      samples={**batch, "samples": batch["samples"][index:index + 1]})
            if frame.ndim != 4 or frame.shape[0] != 1 or frame.shape[-1] != 4:
                raise RuntimeError("Ming Image VAE did not return an RGBA layer.")
            output.append({**layer, "image": _encode_png_data_url(_uc_rgba_tensor_to_image(frame[0]))})
            del frame
        _set_draw_progress(draw_id, "complete", 1.0, message="Layers ready to preview")
    return {"layers": output}

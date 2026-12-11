"""VNCCS Flow. Generation is interactive and PSD publication is explicit."""
from __future__ import annotations

import json
import re
import sys


class VNCCS_Flow:
    CATEGORY = "VNCCS/canvas"
    FUNCTION = "flow"
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    DESCRIPTION = "Prepare a character, review the Live2D layer plan and save a layered PSD in Flow."

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"flow_state": ("STRING", {"default": "{}", "multiline": True})}}

    def flow(self, flow_state="{}"):
        # Running the surrounding graph must never approve a plan or write a file.
        return ()


def creator_profiles():
    """Use the installed Creator's defaults without writing to a character preview cache."""
    from nodes import NODE_CLASS_MAPPINGS
    from .unicanvas.presets import _unicanvas_load_preset_registry

    creator = NODE_CLASS_MAPPINGS.get("CharacterCreatorV2")
    owner = sys.modules.get(getattr(creator, "__module__", ""))
    normalize = getattr(owner, "normalize_gen_settings", None)
    tag_defaults = getattr(owner, "CREATOR_TAG_PROMPT_DEFAULTS", {})
    presets = {p["id"]: p["settings"] for p in _unicanvas_load_preset_registry()["presets"]}
    profiles = {}
    for mode, preset, steps, cfg, sampler in (
        ("qi2", "qwen_image21", 25, 1, "euler"),
        ("illustrious", "sdxl", 20, 8, "euler"),
        ("anima", "anima", 30, 4, "er_sde"),
    ):
        defaults = normalize({"generation_mode": mode}) if normalize else {}
        base = presets[preset]
        tags = tag_defaults.get(mode, {})
        profiles[mode] = {
            "aesthetics": tags.get("aesthetics", ""), "negative": tags.get("negative_prompt", ""),
            "steps": defaults.get("steps", steps), "cfg": defaults.get("cfg", cfg),
            "sampler_name": defaults.get("sampler", sampler),
            "scheduler": defaults.get("scheduler", base["scheduler"]),
            "target_size": defaults.get("target_size", 1024),
            **{key: defaults.get(key) or base[key] for key in
               ("ckpt_name", "diffusion_model_name", "clip_name", "clip_type", "vae_name") if key in base},
        }
    return profiles


_COMMON = """You plan visible Live2D parts for Ming Image layer separation. Inspect only the image.
Return only a JSON array ordered front to back. Use this schema for each object:
{"name":"...","description":"...","role":"part","paired":false}
Each item must have a short unique English name,
a concise English description locating the exact pixels by color, position, outline and material,
and a role. No invented parts. Cover every visible pixel exactly once. No Markdown.
At most 15 foreground layers after expanding pairs. Background is added by the application.
Left and right ALWAYS mean the viewer's left and right."""
_STAGES = {
    "head": """Separate the portrait into movable head parts including face base, eyes, brows,
mouth, hair sections and visible adornments. Use role "part" for head parts. Use role "discard"
for shoulders, neck, clothes and anything outside the head. For matching facial parts use
"paired":true on ONE item per pair. Count those items twice toward the budget.""",
    "body": """Identify the top-level groups of this specific character. Use role "head" exactly
once for the entire head including upper hair and ornaments, excluding neck. Use role "part"
for all other visible groups. Keep pairs together at this pass. Separate hair continuing below
the portrait as its own group, only the lengths below the shoulders. Retain any unusual visible
silhouette, attachments, clothing, props and appendages. Do not assume any fixed inventory.""",
    "detail": """Split ONLY this isolated parent into its movable components. Use role "part".
For each matching pair return ONE item with "paired":true. The application will create two
distinct layers, one per side. For example if present separate each sleeve, forearm and hand,
or each upper wing, lower wing and hinge by side. Only include what is visible here. Count each
pair twice toward the budget. Combine small components on the same side if needed. For a single
indivisible part return one item.""",
}


def parse_plan(answer, stage):
    from .unicanvas.decompose import _layer_spec, validate_count

    text = answer.rsplit("</think>", 1)[-1].strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    try:
        raw = json.loads(text)
    except ValueError as exc:
        raise ValueError("Invalid layer plan. Analyze the image again.") from exc
    if stage not in _STAGES or not isinstance(raw, list):
        raise ValueError("Expected an ordered layer plan.")
    specs = _layer_spec(raw, validate_count(len(raw)))
    plan = []
    for spec, item in zip(specs, raw):
        role = item.get("role", "part")
        if role == "background":
            continue
        if not isinstance(role, str) or role not in ("part", {"body": "head", "head": "discard"}.get(stage)):
            raise ValueError("Unexpected layer role. Analyze the image again.")
        if stage != "body" and role == "part" and item.get("paired") is True:
            for side in ("Left", "Right"):
                plan.append({"role": role, "name": f"{side} {spec['name']}",
                             "description": f"Only the viewer's {side.lower()} side. {spec['description']}"})
        else:
            plan.append({**spec, "role": role})
    if not any(p["role"] == "part" for p in plan):
        raise ValueError("No usable foreground parts. Analyze the image again.")
    if stage == "body" and sum(p["role"] == "head" for p in plan) != 1:
        raise ValueError("One alignment head is required. Analyze the full body again.")
    plan.append({"role": "background", "name": "Background",
                 "description": "Only the empty background, excluding all character parts."})
    validate_count(len(plan))
    _layer_spec(plan, len(plan))
    return plan


def plan_layers(payload):
    import torch
    from PIL import Image
    from .unicanvas.decompose import _text
    from .unicanvas.draw import draw_model_operation
    from .unicanvas.imaging import _decode_data_url
    from .unicanvas.prompt_enhance import generate_text, load_enhance_clip, resolve_enhance_clip_name

    stage = payload.get("stage")
    if not isinstance(stage, str) or stage not in _STAGES:
        raise ValueError("Unknown Flow stage.")
    job = _text(payload.get("debug_id"), "job ID", 256)
    parent = _text(payload.get("parent", ""), "parent name", 160, optional=True)
    image = _decode_data_url(payload.get("image"), "RGBA")
    matte = Image.new("RGB", image.size, "#888888")
    matte.paste(image, mask=image.getchannel("A"))
    with draw_model_operation(job), torch.inference_mode():
        clip = load_enhance_clip(resolve_enhance_clip_name())
        prompt = f"Plan this {stage} image. Parent: {parent}"
        system = _COMMON + "\n" + _STAGES[stage]
        answer = generate_text(clip, prompt, system, [matte])
        try:
            return {"layers": parse_plan(answer, stage)}
        except ValueError as error:
            # A long paired list can exceed Ming's limit even when the raw list fits.
            retry = f"{prompt}\nCorrect the plan. {error} Use fewer groups if needed. Each pair costs two slots."
            return {"layers": parse_plan(generate_text(clip, retry, system, [matte]), stage)}

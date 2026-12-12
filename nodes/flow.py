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


def _creator():
    from nodes import NODE_CLASS_MAPPINGS

    creator = NODE_CLASS_MAPPINGS.get("CharacterCreatorV2")
    return creator, sys.modules.get(getattr(creator, "__module__", ""))


def creator_profiles():
    """Use the installed Creator's defaults without writing to a character preview cache."""
    from .unicanvas.presets import _unicanvas_load_preset_registry

    _, owner = _creator()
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


def character_prompt(payload):
    """Prepare a dressed reference without modifying a VNCCS character or its preview."""
    from .unicanvas.decompose import _text

    mode, fields = payload.get("mode"), payload.get("character_info")
    if mode not in ("qi2", "anima", "illustrious") or not isinstance(fields, dict):
        raise ValueError("Invalid Character Creator settings.")
    age, sex = fields.get("age"), fields.get("sex")
    if type(age) is not int or not 1 <= age <= 100 or sex not in ("male", "female"):
        raise ValueError("Choose age and gender.")
    traits = ("race", "skin_color", "body", "face", "hair", "eyes", "additional_details")
    if sex == "female":
        traits += ("breast_size",)
    info = {key: _text(fields.get(key, ""), key, 2048, optional=True) for key in traits}
    framing = fields.get("framing", "Full_body")
    background = fields.get("background_color", "Transparent" if mode == "qi2" else "Green")
    if framing not in ("Full_body", "cowboy_shot") or background not in ("Green", "Blue", "Transparent"):
        raise ValueError("Invalid character framing or background.")
    if background == "Transparent" and mode != "qi2":
        background = "Green"
    info.update(age=age, sex=sex, framing=framing, background_color=background)
    for key in ("style", "style_prompt", "custom_style"):
        value = fields.get(key, "")
        if not isinstance(value, str) or len(value) > 16000:
            raise ValueError("Invalid style.")
        info[key] = value
    costume = payload.get("costume_info", {})
    if not isinstance(costume, dict):
        raise ValueError("Invalid Clothes Designer settings.")
    pieces = [_text(costume.get(key, ""), key, 2048, optional=True)
              for key in ("top", "bottom", "shoes", "head", "face")]
    outfit = ", ".join(filter(None, pieces)) or "complete everyday outfit with shoes"
    creator, owner = _creator()
    if creator:
        positive, negative = creator.construct_creator_prompt(info, mode)
        # Creator supplies base garments for its separate dressing pass. Flow draws both together.
        clothing = getattr(owner, "_character_clothing_prompt", None)
        base = clothing(info) if clothing else ""
        if base and base in positive:
            positive = positive.replace(base, outfit, 1)
        else:
            positive += ", " + outfit
    else:
        profile = creator_profiles()[mode]
        style = info["custom_style"] if info["style"] == "custom" else info["style_prompt"]
        positive = ", ".join(filter(None, (style, profile["aesthetics"], "solo, standing, fully dressed",
                                           framing.replace("_", " ").lower(), sex, f"{age} years old",
                                           *(info[k] for k in traits), outfit, background.lower() + " background")))
        negative = profile["negative"]
    return {"positive": positive, "negative": negative}


_COMMON = """You plan visible Live2D parts for Ming Image layer separation. Inspect only the image.
Return only a JSON array ordered front to back. Use this schema for each object:
{"name":"...","description":"...","role":"part","paired":false}
Use short unique English names with spaces. Identify each part by its actual color, shape
and location in this image. Describe the visible design, not the definition of the part.
Cover the visible character exactly once. No hidden or invented parts. No Markdown.
Use the smallest set that supports Live2D movement. Leave unused capacity empty.
15 non-background layers is a hard ceiling after pair expansion, never a target.
The application adds the background. Keep outlines, shading, prints and fixed decorations
with the part they move with. Only add a nonstandard layer if that feature is clearly visible
on this character and needs independent motion or separate overlap.
Left and right mean the viewer's sides. Use paired:true only for ONE shared, side-neutral
entry describing two visible matching parts that need separate layers. It costs two slots.
For a single side or asymmetric parts use paired:false and name each visible side once.
Never list a pair alongside its individual sides or a whole part alongside its components."""
_STAGES = {
    "head": """Use role "part" for individual portrait layers. Never list the whole head.
Face Base is only the visible skin and facial features not assigned to other layers.
Keep hair and headwear out of the face base. Prioritize a face base, eyebrows, blinking,
gaze, mouth and hair movement. For each visible eye prefer lashes, iris with pupil, and
eye white when distinguishable. Use one whole eye per side if too simple to subdivide.
Always separate the two visible sides for eye parts, eyebrows and eyelashes. Prefer explicit
entries "Left eye" and "Right eye" with paired:false and describe just that side in each.
If only one side is visible, list only that side. Keep different colors or shapes side-specific.
When space is tight combine components within each eye, never across the two eyes.
Keep a closed mouth line together. Separate upper lip, lower lip and mouth interior only
where distinctly drawn. Prefer bangs, side hair and back hair over individual strands.
Keep small ears and nose with the face unless clearly distinct and useful to animate.
If space is tight, group static details before sacrificing facial movement.
Use one "discard" group for visible neck, shoulders and clothing outside the head.""",
    "body": """Use role "head" exactly once for the entire head including upper hair and
head ornaments, excluding neck. Use role "part" for the remaining visible Live2D groups.
Prefer neck, clothed torso, arms and legs. Keep pairs together with paired:false in this
pass for later subdivision. Separate a moving skirt if visible. For long hair continuing
below the portrait, isolate only the lengths below the shoulders.""",
    "detail": """Use role "part". Split only this isolated group at visible joints or
independent motion boundaries. Prefer upper arm, forearm and hand for arms, keeping fitted
sleeves with the corresponding segments. Separate legs by side. Keep attached clothing
together unless it moves separately. Return one item for an indivisible part.""",
}

_DESCRIBE = """Inspect the image again to caption a fixed set of layers for Ming Image.
Return only a JSON object mapping each supplied number to one self-contained English
sentence, e.g. {"1":"...","2":"..."}. Keep the numbered assignments exactly as given.
Use the image as evidence. The draft identifies the region, not the wording to copy.
Describe what makes these pixels recognizable: specific hues and tones, silhouette,
size, position and overlaps, visible markings, shading or highlights. Include only
traits you can see. Do not just repeat the label or list generic anatomical components.
For eyes describe the drawn shape, iris color, pupil and reflections where visible.
For brows and lashes describe thickness, color and curve. For the mouth describe the
line, expression and placement. For hair describe the cut, color and where locks fall.
For clothing and accessories describe the cut, material, trim and motifs if visible.
Describe only what belongs to that layer. Never include features assigned elsewhere.
Left and right are the viewer's sides. Identify the side in each sided caption and
inspect it independently. Describe the backdrop itself in the background caption."""


_EYE_PARTS = {
    "eyes": "eye", "eyebrows": "eyebrow", "brows": "brow", "lashes": "lashes",
    "eyelashes": "eyelashes", "eyelids": "eyelid", "irises": "iris", "pupils": "pupil",
    "eye whites": "eye white", "sclerae": "sclera",
}
_EYE_WORDS = re.compile(r"\b(" + "|".join(_EYE_PARTS) + r")\b", re.IGNORECASE)
_BOTH_SIDES = re.compile(r"\b(?:left\s*(?:and|&|/)\s*right|right\s*(?:and|&|/)\s*left)\b", re.I)


def _pair_spec(spec, stage, paired):
    # Models sometimes mark each already isolated side as paired (left_eye, Eye.R, handLeft).
    name = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", spec["name"])
    if stage == "head":
        name = _BOTH_SIDES.sub("", name.replace("_", " ")).strip()
    if re.search(r"(?<![a-z0-9])(?:left|right|l|r)(?![a-z0-9])", name, re.IGNORECASE):
        return None
    description = spec["description"]
    sides = set(re.findall(r"\b(?:left|right)\b", description.lower()))
    if len(sides) == 1:
        return None
    if stage == "head":
        # A plural eye group is often returned with paired:false or no flag at all.
        key = re.sub(r"^(?:both |pair of )", "", name.lower())
        prefix, part = (key.split(" ", 1) if key.startswith(("upper ", "lower ")) else ("", key))
        if part in _EYE_PARTS or part in _EYE_PARTS.values():
            if re.search(r"\b(?:only one|one visible|(?:one|single) (?:eye|eyebrow|iris|pupil)\b)", description, re.I):
                return None
            if paired or part in _EYE_PARTS or re.search(r"\b(?:both|two|pair of)\b", description, re.I):
                description = _BOTH_SIDES.sub("", description)
                if re.search(r"\b(?:left|right)\b", description, re.I):
                    raise ValueError("Describe asymmetric parts in separate left and right entries.")
                description = re.sub(r"\b(?:both|two|(?:a )?pair of)\s+", "", description, flags=re.I)
                description = _EYE_WORDS.sub(lambda m: _EYE_PARTS[m.group().lower()], description)
                singular = (prefix + " " + _EYE_PARTS[part]).strip() if part in _EYE_PARTS else name
                return singular, description.strip()
    return (spec["name"], description) if paired else None


def _plan_json(answer):
    text = answer.rsplit("</think>", 1)[-1].strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    try:
        return json.loads(text)
    except ValueError as exc:
        raise ValueError("Invalid layer plan. Analyze the image again.") from exc


def parse_plan(answer, stage):
    from .unicanvas.decompose import _layer_spec, validate_count

    raw = _plan_json(answer)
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
        pair = _pair_spec(spec, stage, item.get("paired") is True) if stage != "body" and role == "part" else None
        if pair:
            name, description = pair
            for side in ("Left", "Right"):
                plan.append({"role": role, "name": f"{side} {name}",
                             "description": f"Only the viewer's {side.lower()} side. {description}"})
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


def _describe_layers(clip, matte, plan, stage, transparent):
    from .unicanvas.decompose import _text
    from .unicanvas.prompt_enhance import generate_text

    # Caption the final slots together, after pair expansion. Only text may change.
    slots = {str(i): layer for i, layer in enumerate(plan, 1)}
    system = _DESCRIBE
    if stage == "head":
        system += "\nThe portrait face base is skin, not the entire head with hair or headwear."
    if transparent:
        system += "\nThe neutral gray matte represents transparency. Do not describe it as painted gray."
    answer = generate_text(clip, json.dumps(slots, ensure_ascii=False), system, [matte])
    try:
        captions = _plan_json(answer)
    except ValueError:
        return
    if not isinstance(captions, dict) or captions.keys() != slots.keys():
        return
    for key, layer in slots.items():
        try:
            caption = _text(captions[key], "layer description", 1024)
        except ValueError:
            continue
        if caption.rstrip(". ").casefold() != layer["name"].casefold():
            layer["description"] = caption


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
    alpha = image.getchannel("A")
    matte.paste(image, mask=alpha)
    with draw_model_operation(job), torch.inference_mode():
        clip = load_enhance_clip(resolve_enhance_clip_name())
        prompt = f"Plan this {stage} image. Parent: {parent}"
        system = _COMMON + "\n" + _STAGES[stage]
        answer = generate_text(clip, prompt, system, [matte])
        try:
            plan = parse_plan(answer, stage)
        except ValueError as error:
            # A long paired list can exceed Ming's limit even when the raw list fits.
            retry = f"{prompt}\nCorrect the plan. {error} Keep only the necessary visible groups. Each paired:true item counts twice."
            plan = parse_plan(generate_text(clip, retry, system, [matte]), stage)
        _describe_layers(clip, matte, plan, stage, alpha.getextrema()[0] == 0)
        return {"layers": plan}

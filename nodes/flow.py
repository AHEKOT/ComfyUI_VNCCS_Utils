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
Use at most 15 foreground entries. The application supplies Background last.
Layer 1 is closest to the viewer. Follow actual overlaps, with covering parts before
covered parts. Assign fixed decorations and shading to their moving part.
For two separate matching parts use ONE plural entry with paired:true. Start its
description with "Both" or "A pair of". Include any differences on the viewer's left and right.
The application splits disjoint sides after generation. Never request duplicate sides.
Use paired:false for one visible side. If two parts overlap, use separate Near and Far
layers in actual depth order. Never list a whole part alongside its components."""
_STAGES = {
    "head": """Plan this portrait in front-to-back order. Use role "part" for head layers.
Use these names only for visible elements. A raised hood, hat or other distinct covering
is Headwear. Describe its fabric and rim separately from hair and shoulder clothing.
Use Front Hair for bangs and locks crossing the face. Back Hair is behind the face.
Keep visible eyewear above the eyes. Use Eyes for both complete eyes together, including
pupils, highlights and lashes.
Use Eyebrows for both brows. Mark these bilateral layers paired:true.
Give a drawn nose line or shape its own Nose layer. Do not infer one from faint shading.
Give a visible mouth its own Mouth layer, even a small closed line.
Place all facial features BEFORE Head (Source Base). This base contains only the face
skin, contour, shading and attached ears. Keep ears with this base until Details. Never include extracted features, hair, hood
or the composite head. Place Back Hair after the base. Use role "discard" and the
descriptive name Neck and Clothing for visible shoulders, neck and clothing below the head.
Use the real name of each part even when it is excluded from export.""",
    "body": """Use role "head" exactly once for the entire head including upper hair and
head ornaments, excluding neck. Use role "part" for the remaining visible Live2D groups.
For a standing character use Head, Topwear, Arms Sleeves and Hands, Bottomwear,
Legs and Footwear in this order where visible. Give arms their own group immediately
after Topwear. Include both complete arms from shoulder to fingertips, sleeves and
cuffs here only. Topwear contains the central garment, neck and attached chest bow,
tie or ribbon. Name the garment, e.g. Blouse. Keep the skirt or other separate
bottom garment in its own Body layer above the legs. Keep both legs
with their socks and shoes in one group below Bottomwear. If no arms are visible,
set "arms_visible":false on Head. Keep a one-piece garment together.
Only separate overlapping limbs as Near and Far. For long hair continuing below the
portrait, isolate the lengths below the shoulders at their actual depth.""",
    "detail": """Use role "part". Split only this isolated group at visible joints or
independent motion boundaries. Prefer Upper Arms, Forearms and Hands for arms, keeping
fitted sleeves with the corresponding segments. Each non-overlapping pair of segments,
limbs or accessories belongs to one paired:true layer. Keep attached clothing together
unless it moves separately. Return one item for an indivisible part.""",
}

_DESCRIBE = """Inspect the image again to caption a fixed set of layers for Ming Image.
Return only a JSON object mapping each supplied number to one self-contained English
visual sentence of about 8 to 25 words, e.g. {"1":"...","2":"..."}. Keep the numbered assignments exactly as given.
Use the image as evidence. The draft identifies the region, not the wording to copy.
Describe what makes these pixels recognizable: specific hues and tones, silhouette,
size, position and overlaps, visible markings, shading or highlights. Include only
traits you can see. Do not just repeat the label or list generic anatomical components.
For eyes describe the drawn shape, iris color, pupil and reflections where visible.
For brows and lashes describe thickness, color and curve. For the mouth describe the
line, expression and placement. For hair describe the cut, color and where locks fall.
For clothing and accessories describe the cut, material, trim and motifs if visible.
Describe only what belongs to that layer. Never include features assigned elsewhere.
Use positive descriptions. For a paired entry begin with Both, Two or A pair of. Use the
viewer's sides when specifying differences. Describe the backdrop itself in the background caption."""

# Adapt Tachie templates C (V1) and A (V2) to separate garment and leg groups in Body.
_TACHIE_RULES = {
    "turbo": {
        "head": "Classic V1. Limit front hair to locks above the collar. Keep fabric and ornaments out of hair.",
        "detail": "Classic V1. Define touching boundaries explicitly. Keep sleeves out of hair and shoes with legs.",
    },
    "turbo_v2": {
        "head": "Clean V2. Follow front locks across the face and garment. Rear hair lies behind the shoulders.",
        "detail": "Clean V2. Even wide, folded sleeves belong with arms. Follow continuous garment edges behind them.",
    },
}

_BODY_INVENTORY = """Inspect this full-body illustration for a fixed layer template.
Return one JSON object. For each key supply a short English visual phrase describing
actual colors, shapes, trim, marks and pose. Include every key. Use null for absent features. No Markdown.
Each visual phrase must be a single string under 320 characters. Describe both sides
in that same string. Do not use arrays or nested objects for left and right.
accessories: headwear, glasses, hair decorations or facial effects.
front_hair: bangs and side locks. brows: eyebrow shape and color. eyes: iris, lashes and highlights.
mouth: position and expression. skin: face outline, skin tone and attached ears.
arms: inspect BOTH sides from shoulders to fingers. Include all sleeves, cuffs, hands and gloves.
Covered arms count as arms. Use null only if neither arms nor sleeves can be seen.
top_name: short garment noun (e.g. Blouse, Jacket, Dress), no color or decoration.
torso: entire neck from under the chin and central upper garment with collar and any attached ornament. Exclude sleeves,
legs and separate lower garments. Describe a one-piece dress entirely here.
bottom_name: short noun for a separate lower garment (e.g. Skirt, Shorts), otherwise null.
bottomwear: separate lower garment from waist to hem only. Use null for a one-piece dress.
legs: both legs through the feet including socks and footwear.
back_hair: rear hair. background: actual empty backdrop.
For one visible side of a pair start the phrase with "Single left" or "Single right".
long_hair: boolean, true only for rear lengths extending below the shoulders.
rear_name: short name of a distinct moving object BEHIND the figure, excluding hair
and normal clothes. rear: its visual phrase. Use null for both if absent.
rear_pair: boolean, true only for two matching rear objects. Use a plural rear_name in that case."""


def _inventory_phrase(value, limit=400):
    """Accept visual descriptions grouped by side or garment as well as plain text."""
    if isinstance(value, str):
        text = " ".join(value.split()).rstrip(". ")
    elif isinstance(value, (list, dict)):
        items = value.items() if isinstance(value, dict) else (("", item) for item in value)
        descriptions = []
        for label, item in items:
            # Leave space for the other side even when one description is very long.
            budget = max(32, limit // len(value) - len(label) - 4)
            caption = _inventory_phrase(item, budget)
            if caption:
                label = label.replace("_", " ").strip()
                descriptions.append(f"{label}: {caption}" if label else caption)
        text = ", ".join(descriptions)
        if isinstance(value, dict) and len(descriptions) == 1 and re.match(r"^(left|right)\b", text, re.I):
            text = "Single " + text
    else:
        return ""
    if len(text) <= limit:
        return text
    return (text[:limit + 1].rpartition(" ")[0] or text[:limit]).rstrip("., ")


def _tachie_body(answer, profile, transparent):
    data = _plan_json(answer)
    required = {"arms", "torso", "bottomwear", "legs", "skin", "brows", "eyes", "mouth", "front_hair", "back_hair", "accessories"}
    if not isinstance(data, dict) or not required <= data.keys():
        raise ValueError("Supply all visual keys, including arms and legs. Use null for absent features.")
    classic = profile == "turbo"
    layers = []

    def phrase(key):
        return _inventory_phrase(data.get(key), 160 if key.endswith("_name") else 400)

    def subject(key, plural, singular):
        return singular if re.search(r"\b(single|only one|only the (left|right))\b", phrase(key), re.I) else plural

    def slot(name, instruction, *keys, role="head"):
        details = [phrase(key) for key in keys]
        if keys and not any(details) and not any(data.get(key) is True for key in keys):
            instruction = f"{name} absent, leave this layer transparent"
            role = "discard"
        description = ". ".join([instruction, *filter(None, details)]) + "."
        layers.append({"name": name, "description": description, "role": role})

    slot("Accessories", "Foreground head ornaments and facial accessories only, excluding hair" if classic else
         "Visible headwear, hair accessories, glasses and cheek effects", "accessories")
    slot("Front Hair", "Front hair and side locks above the collar, excluding fabric and collar" if classic else
         "Front and side locks crossing the face, shoulders, outfit or arms", "front_hair")
    slot("Eyebrows", subject("brows", "Both eyebrows", "Visible eyebrow") + " above the eyes", "brows")
    slot("Eyes", subject("eyes", "Both eyes", "Visible eye") +
         " with iris detail, pupils, whites, reflections and lashes", "eyes")
    slot("Mouth", "Mouth and expression", "mouth")
    slot(_BASE, "Head (Source Base): solid continuous skin and facial outline, filled behind the eyes, brows "
         "and mouth, excluding those features and leaving no cutouts", "skin")
    slot("Arms, Sleeves and Hands", subject("arms", "Both arms", "Visible arm") +
         " with sleeves and hands, reconstructed under overlapping strands with no attached hair", "arms", role="part")
    top = phrase("top_name").title() or "Topwear"
    bottom = phrase("bottom_name").title() or "Bottomwear"
    slot(top, f"Central {top.lower()} with full neck up to the jaw and attached trim, " +
         ("excluding sleeves and lower garments" if classic else "continuous behind hair, without arms"),
         "torso", role="part")
    if phrase("bottomwear"):
        slot(bottom, f"{bottom} only, from waist to hem, complete under the {top.lower()}",
             "bottomwear", role="part")
    if phrase("legs"):
        slot("Legs and Footwear", subject("legs", "Both complete legs", "Visible leg") +
             " through the feet including visible footwear, excluding arms and garments above",
             "legs", role="part")
    long_hair = data.get("long_hair") is True and phrase("back_hair")
    hair = ("Back hair behind the figure, excluding sleeves and legs" if classic else
            "Rear locks or tied hair behind the head, torso and shoulders")
    slot("Back Hair", hair + (", lengths below the shoulders only" if long_hair else ""),
         "back_hair", role="part" if long_hair else "head")
    if phrase("rear_name") and phrase("rear"):
        name = phrase("rear_name")
        slot(name, ("Both " if data.get("rear_pair") is True else "") + name +
             " behind the torso, arms and rear hair", "rear", role="part")
    background = "transparent canvas" if transparent else phrase("background") or "empty backdrop"
    slot("Background", "Remaining background, " + background, role="background")
    return layers


_PAIRS = {
    "eyes": "Eye", "eyebrows": "Eyebrow", "brows": "Eyebrow", "lashes": "Eyelashes",
    "eyelashes": "Eyelashes", "eyelids": "Eyelid", "irises": "Iris", "irides": "Iris",
    "pupils": "Pupil", "eye whites": "Eye White", "sclerae": "Eye White",
    "arms": "Arm", "forearms": "Forearm", "legs": "Leg", "hands": "Hand",
    "feet": "Foot", "wings": "Wing", "sleeves": "Sleeve", "ears": "Ear",
}
_SIDE = re.compile(r"\b(left|right|l|r)\b")
_BASE = "Head (Source Base)"
_PORTRAIT_NAMES = {
    "face": _BASE, "head": _BASE, "face base": _BASE, "head base": _BASE,
    "head source base": _BASE, "face source base": _BASE, "face skin": _BASE,
    "hood": "Headwear", "headwear": "Headwear", "hair": "Front Hair", "bangs": "Front Hair",
    "back hair": "Back Hair", "front hair": "Front Hair", "mouth": "Mouth", "nose": "Nose",
    "rear hair": "Back Hair", "discard": "Neck and Clothing",
}


def _portrait_depth(layer):
    # Stable within each depth so the model can order accessories by actual overlap.
    if layer["role"] == "discard":
        return 9
    name = layer["name"].lower()
    if name == _BASE.lower():
        return 7
    if re.search(r"\b(back|rear)\b.*hair|hair.*\b(back|rear)\b", name):
        return 8
    if re.search(r"\b(headwear|hood|hat|cap)\b", name):
        return 0
    if re.search(r"\b(hair|bangs|fringe|glasses|eyewear)\b", name):
        return 1
    if re.search(r"lash|eyelid", name):
        return 2
    if re.search(r"sclera|eye[ _-]*white", name):
        return 4
    if re.search(r"mouth|lip", name):
        return 6
    if "nose" in name:
        return 5
    return 3


def _pair_key(key, description, paired):
    if re.search(r"\b(near|far)\b", key):
        return None
    sides = {word[0] for word in _SIDE.findall(key)}
    key = " ".join(re.sub(r"\b(both|pair of)\b", "", _SIDE.sub("", key)).split())
    key = key.removeprefix("and ").removesuffix(" and")
    if not key:
        return None
    prefix, _, part = key.rpartition(" ")
    if key in _PAIRS:
        prefix, part = "", key
    if not sides:
        if re.search(r"\b(?:only one|one visible|single)\b", description):
            return None
        sides = set(re.findall(r"\b(left|right)\b", description))
        eye = key in ("iris", "eye", "eyebrow", "eye white", "pupil", "eyelash")
        eye_pair = eye and (sides or re.search(r"\b(both|two|pair of)\b", description))
        if not paired and part not in _PAIRS and not eye_pair:
            return None
    singular = _PAIRS.get(part)
    if not singular:
        singular = (part if part.endswith(("is", "ss")) else part.removesuffix("s")).title()
    label = (prefix.title() + " " + singular).strip()
    return label, len(sides) == 1


def _group_parts(layers, stage):
    # Merge explicit L/R entries too. A lone side stays exactly as drawn.
    groups = {}
    result = []
    for layer in layers:
        name = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", layer["name"])
        key = " ".join(re.findall(r"[a-z0-9]+", name.lower()))
        if stage == "head":
            layer["name"] = _PORTRAIT_NAMES.get(key, layer["name"])
            if key in ("discard", "shoulders", "clothing", "clothing and shoulders") or re.match(r"^neck\b", key):
                layer["role"] = "discard"
        paired = layer.pop("paired")
        pair = _pair_key(key, layer["description"].lower(), paired) if layer["role"] == "part" else None
        if not pair:
            result.append(layer)
            continue
        label, single = pair
        if label not in groups:
            groups[label] = []
            result.append(layer)
        groups[label].append((layer, single))

    for label, members in groups.items():
        first, single = members[0]
        if len(members) == 1 and single:
            continue
        first["paired"] = True
        if len(members) > 1:
            first["description"] = " ".join(dict.fromkeys(p["description"] for p, _ in members))
        if label.endswith("Eyelashes"):
            first["name"] = label
        elif len(members) > 1 or label in _PAIRS.values():
            first["name"] = {"Iris": "Irises", "Foot": "Feet"}.get(label, label + "s")
        # Body pairs stay together until their detail pass.
        if stage != "body":
            first["split"] = label
    if stage == "head":
        names = [p["name"].lower() for p in result]
        if names.count(_BASE.lower()) > 1:
            raise ValueError("Use only one Head (Source Base) for the underlying skin.")
        if any(re.search(r"\b(hair (and|&) (hood|headwear|hat)|(hood|headwear|hat) (and|&) hair)\b", name)
               for name in names):
            raise ValueError("Give headwear its own layer above the hair.")
        result.sort(key=_portrait_depth)
    return result


def _plan_json(answer):
    text = answer.rsplit("</think>", 1)[-1].strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    try:
        return json.loads(text)
    except ValueError as exc:
        raise ValueError("Invalid layer plan. Analyze the image again.") from exc


def parse_plan(answer, stage, *, check_arms=False):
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
        plan.append({**spec, "role": role, "paired": item.get("paired") is True})
    plan = _group_parts(plan, stage)
    if not any(p["role"] == "part" for p in plan):
        raise ValueError("No usable foreground parts. Analyze the image again.")
    if stage == "body" and sum(p["role"] == "head" for p in plan) != 1:
        raise ValueError("One alignment head is required. Analyze the full body again.")
    if stage == "body" and check_arms:
        arms = [p for p in plan if p["role"] == "part" and re.search(r"\barms?\b", p["name"], re.I)]
        if not arms and not any(p.get("role") == "head" and p.get("arms_visible") is False for p in raw):
            raise ValueError("Missing Arms, Sleeves and Hands. Place them immediately after Topwear.")
        top = next((p for p in plan if p["role"] == "part" and _TOP.search(p["name"])), None)
        if top:
            for item in plan[:]:
                if (item["role"] == "part" and item is not top and _BOW.search(item["name"])
                        and re.search(r"\b(chest|collar|neckline|blouse|shirt)\b", item["description"], re.I)
                        and len(plan) > 2):
                    top["description"] = (top["description"] + " " + item["description"])[:1024]
                    plan.remove(item)
        if len(arms) == 1 and top and top is not arms[0] and not re.search(r"\b(near|far)\b", arms[0]["name"], re.I):
            plan.remove(arms[0])
            plan.insert(plan.index(top) + 1, arms[0])
    plan.append({"role": "background", "name": "Background",
                 "description": "Only the empty background, excluding all character parts."})
    validate_count(len(plan))
    _layer_spec(plan, len(plan))
    return plan


def _describe_layers(clip, rgb, plan, stage, transparent, rules=""):
    from .unicanvas.decompose import _text
    from .unicanvas.prompt_enhance import generate_text

    # Caption the final slots together, after grouping and depth ordering. Only text may change.
    slots = {str(i): {"name": layer["name"], "description": layer["description"], "paired": layer.get("paired", False)}
             for i, layer in enumerate(plan, 1)}
    system = _DESCRIBE + "\n" + rules
    if stage == "head":
        system += "\nDescribe the base by skin tone and contour only. Distinguish headwear fabric from hair strands."
    if transparent:
        system += "\nThe area outside this RGBA cutout is transparent. Describe the background as transparent."
    answer = generate_text(clip, json.dumps(slots, ensure_ascii=False), system, [rgb])
    try:
        captions = _plan_json(answer)
    except ValueError:
        return
    if not isinstance(captions, dict) or captions.keys() != slots.keys():
        return
    for key, layer in zip(slots, plan):
        try:
            caption = _text(captions[key], "layer description", 1024)
        except ValueError:
            continue
        if caption.rstrip(". ").casefold() != layer["name"].casefold():
            layer["description"] = caption


def _ensure_pairs(plan):
    for layer in plan:
        if not layer.get("paired"):
            continue
        caption = layer["description"]
        if not (re.search(r"\b(both|two|pair of)\b", caption, re.I) or
                {"left", "right"} <= set(_SIDE.findall(caption.lower()))):
            prefix = f"Both {layer['name'].lower()}. "
            layer["description"] = prefix + caption[:1024 - len(prefix)]


_TOP = re.compile(r"\b(blouse|shirt|jacket|dress|topwear|top|uniform|sweater|hoodie|bodice|coat|tunic|vest|torso)\b", re.I)
_BOW = re.compile(r"\b(bow(?: tie)?|necktie|tie|ribbon)\b", re.I)


def _detail_rules(parent):
    name = parent.casefold()
    clothing = ("For clothing, separate visible independently movable elements such as folded collars, "
                "bows, ties, hanging ribbons, pendants, flaps and loose straps. Name each by its actual type. "
                "Keep tiny buttons, seams, prints, piping, zippers and fabric folds on their host fabric. "
                "Do not invent accessories or split a continuous garment into panels. ")
    if name == "arms, sleeves and hands":
        return ("For visible articulated arms use three entries in order: Upper Arms and Sleeves "
                "(shoulders through elbows including short cuffs), Forearms (elbows to wrists), "
                "Hands (wrists through fingertips). Describe both sides together for each pair. "
                "Keep long sleeves on the segment they cover. Omit invisible parts. " + clothing)
    if name == "legs and footwear":
        return ("Use Legs for the complete legs down to the ankles. Include both sides in this entry. "
                "Use a second entry Shoes for both complete shoes including laces and soles if visible. " + clothing)
    return clothing + f"Keep the base named {parent}. Return just that layer if nothing moves separately."


def _detail_slots(plan, parent):
    # Ming sometimes assigns the second leg to the shoe layer. Give each visible
    # leg its own slot, but still split the two disconnected shoes by alpha.
    if parent.casefold() == "legs and footwear":
        for i, layer in enumerate(plan):
            if layer.get("split") == "Leg" and len(plan) < 16:
                plan[i:i+1] = [
                    dict(name=f"{side.title()} Leg", role="part",
                         description=f"The viewer's {side} leg only, from upper thigh to ankle above the shoe.")
                    for side in ("left", "right")
                ]
                break
    if parent.casefold() == "arms, sleeves and hands":
        # The small planner often echoes the entire parent. Use the second
        # vision pass to caption articulated segments instead of the whole pair.
        if len(plan) == 2 and plan[0].get("paired") and re.search(r"\barms\b", plan[0]["name"], re.I):
            plan[:1] = [
                dict(name=name, split=split, paired=True, role="part", description=region)
                for name, split, region in (
                    ("Upper Arms and Sleeves", "Upper Arm", "Both shoulders to elbows, including any short sleeves and cuffs."),
                    ("Forearms", "Forearm", "Both forearms between elbows and wrists."),
                    ("Hands", "Hand", "Both hands from wrists to fingertips."),
                )
            ]
        for layer in plan:
            if layer.get("paired") and re.search(r"\bupper arms?\b", layer["name"], re.I):
                layer["split"] = "Upper Arm"
    if _TOP.search(parent):
        # A chest ornament is cut from the garment here, never a Body sibling.
        ornament = next((p for p in plan if _BOW.fullmatch(p["name"])), None)
        if ornament:
            plan.remove(ornament)
            plan.insert(0, ornament)
        elif len(plan) == 2 and (match := _BOW.search(plan[0]["description"])):
            plan.insert(0, dict(name=match.group().title(), role="part",
                                description="Chest decoration only, including its knot and hanging ends."))
    if len(plan) == 2 and not plan[0].get("split") and parent and re.search(
            rf"\b{re.escape(parent)}\b", plan[0]["name"], re.I):
        plan[0]["name"] = parent
    return plan


_INVENTORY = """Inspect the image for Live2D layer separation. Return one JSON object, no Markdown.
Include every key below. Use null for absent or completely hidden items. Use a descriptive English
sentence per visible part: actual color, shape, location, distinctive shading and details.
Use a short phrase per key. Use the viewer's left and right. Check each side independently.
extras: array of {"name":"...","description":"...","paired":false} for other moving elements
in front-to-back order. Use [] when none. Do not duplicate any named field."""
_FACE_FIELDS = """This cutout is the isolated underlying head without hair or facial features.
face: skin color, outline from forehead through jaw, chin shape and shading. Exclude neck and ears.
ears: look for protruding ears beside the cheeks. Describe both together with inner folds and rim color.
If only one is visible, specify the side. neck: skin and shadow extending below the chin.
Use extras: []. Do not describe any other features."""
_TOP_FIELDS = """collar: folded fabric around the opening, including both lapels and trim. Check for a
sailor collar, even if partly covered by a tie. Use null for a simple neckline.
garment: central fabric ONLY from shoulders to bottom hem, include small buttons, seams, prints
and fabric folds. Describe its color, silhouette and fasteners. Exclude collar, ornaments and skin.
neck: actual skin tone and shape of the exposed skin between the collar edges, even if only collarbones are visible.
Use extras for all visible independently moving decorations including a bow with its tails, tie,
pendant, loose strap, hanging ribbons or flaps. Do not list fixed tiny details as extras."""


def _inventory_plan(data, parent):
    slots = data.get("extras") or []
    if not isinstance(slots, list) or not all(isinstance(item, dict) for item in slots):
        raise ValueError("Supply extras as an array of named parts.")
    slots = [item for item in slots if not re.fullmatch(
        r"(?:(?:small|tiny|fixed) )?(?:buttons?|seams?|stitching|prints?|piping|folds?)",
        str(item.get("name")), re.I)]

    def add(key, name, role="part"):
        if key not in data:
            raise ValueError(f"Supply the {key} field, using null if absent.")
        text = _inventory_phrase(data[key])
        if text and text.casefold() not in ("none", "null", "absent", "not visible"):
            slots.append(dict(name=name, role=role, description=text + "."))

    if parent == _BASE:
        slots.clear()
        add("face", "Face Base")
        if not slots:
            raise ValueError("Describe the isolated face outline and skin.")
        slots[0]["description"] += " Smooth continuous face oval only, down to the chin and jaw contour. No neck or ears."
        add("ears", "Ears")
        add("neck", "Neck")
    else:
        add("collar", "Collar")
        add("garment", parent)
        add("neck", "Neck")
    plan = parse_plan(json.dumps(slots), "detail")
    if parent == _BASE:
        for layer in plan:
            if layer["name"] == "Neck":
                layer["role"] = "discard"
    plan[-1]["description"] = "Empty transparent background."
    return plan


def _flow_plan(answer, stage, profile, transparent, parent=""):
    if profile and stage == "body":
        return _tachie_body(answer, profile, transparent)
    if stage == "detail" and (parent == _BASE or _TOP.search(parent)):
        data = _plan_json(answer)
        if isinstance(data, dict):
            return _inventory_plan(data, parent)
    plan = parse_plan(answer, stage, check_arms=True)
    return _detail_slots(plan, parent) if stage == "detail" else plan


def plan_layers(payload):
    import torch
    from .unicanvas.decompose import _text
    from .unicanvas.draw import draw_model_operation
    from .unicanvas.imaging import _decode_data_url
    from .unicanvas.prompt_enhance import generate_text, load_enhance_clip, resolve_enhance_clip_name

    stage = payload.get("stage")
    if not isinstance(stage, str) or stage not in _STAGES:
        raise ValueError("Unknown Flow stage.")
    profile = payload.get("tachie", "")
    if profile != "" and (not isinstance(profile, str) or profile not in _TACHIE_RULES):
        raise ValueError("Unknown Tachie profile.")
    job = _text(payload.get("debug_id"), "job ID", 256)
    parent = _text(payload.get("parent", ""), "parent name", 160, optional=True)
    image = _decode_data_url(payload.get("image"), "RGBA")
    # Match Ming fetch_image and ComfyUI’s RGB encoder. Keep the original RGBA for the VAE.
    rgb = image.convert("RGB")
    transparent = image.getchannel("A").getextrema()[0] == 0
    with draw_model_operation(job), torch.inference_mode():
        clip = load_enhance_clip(resolve_enhance_clip_name())
        prompt = f"Plan this {stage} image. Parent: {parent}"
        rules = _TACHIE_RULES.get(profile, {}).get(stage, "")
        upper = stage == "detail" and _TOP.search(parent)
        face_base = stage == "detail" and parent == _BASE
        if upper or face_base:
            system = "\n".join((_INVENTORY, _TOP_FIELDS if upper else _FACE_FIELDS, rules))
            prompt = f"Return a visual inventory of this {parent} using the supplied keys."
        elif profile and stage == "body":
            system = "\n".join([_BODY_INVENTORY, *_TACHIE_RULES[profile].values()])
            prompt = "Return the visual inventory of this standing character as one JSON object."
        else:
            if profile and stage == "head":
                rules += "\nUse one Eyebrows group followed by one complete Eyes group including lashes. Keep face skin solid."
            elif stage == "head":
                rules = ("Only when clearly separable in a detailed portrait, replace Eyes with Eyelashes, "
                         "Irises and Eye Whites in that order, each covering both sides.")
            elif stage == "detail":
                rules = _detail_rules(parent)
            system = "\n".join((_COMMON, _STAGES[stage], rules))
        answer = generate_text(clip, prompt, system, [rgb])
        try:
            plan = _flow_plan(answer, stage, profile, transparent, parent)
        except ValueError as error:
            retry = f"{prompt}\nCorrect the plan. {error}"
            plan = _flow_plan(generate_text(clip, retry, system, [rgb]), stage, profile, transparent, parent)
        if not (profile and stage == "body"):
            if stage == "detail" and parent.casefold() == "legs and footwear":
                rules = ("For each named side describe only that leg from thigh to ankle on the viewer's "
                         "specified side. Shoes belong to the footwear layer only.")
            if not upper and not face_base:
                _describe_layers(clip, rgb, plan, stage, transparent, rules)
            if upper:
                for layer in plan:
                    if layer["name"] == "Neck":
                        layer["description"] = (layer["description"][:800].rstrip(". ") +
                                                ". Skin only, from behind the chin down to the bottom of the neckline, "
                                                "with the jaw shadow above and both collarbones below. "
                                                "Continuous skin behind the collar. No fabric.")
                    elif layer["name"] == parent:
                        layer["description"] = (layer["description"][:860].rstrip(". ") +
                                                ". Fabric only from shoulders down to the complete bottom hem. "
                                                "Empty neckline between both shoulder panels.")
                    elif layer["name"] == "Collar":
                        layer["description"] += " Both folded edges around the neck opening with matching trim."
                    elif _BOW.fullmatch(layer["name"]):
                        layer["description"] = (layer["description"][:900].rstrip(". ") +
                                                ". Include matching strips up to the collar and hanging ends.")
                if payload.get("head_guide") and any(p["name"] == "Neck" for p in plan):
                    if len(plan) >= 16:
                        raise ValueError("Leave one layer for the head above the neck.")
                    plan.insert(0, dict(name="Head", role="discard", description=(
                        "Complete head above the jaw, including the face, ears and all hair down to the tips.")))
            _ensure_pairs(plan)
        return {"layers": plan}

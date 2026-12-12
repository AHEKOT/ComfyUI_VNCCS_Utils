"""Layer planning with independent images and model responses."""
from contextlib import nullcontext
import json
import sys
from types import SimpleNamespace

from PIL import Image
import pytest

from helpers.unicanvas_package import load_unicanvas_package

uc = load_unicanvas_package("_flow_test")
from _flow_test.flow import VNCCS_Flow, character_prompt, creator_profiles, parse_plan, plan_layers


def layer(name, role="part", paired=False):
    return dict(name=name, description=f"Visible {name}", role=role, paired=paired)


def test_body_templates_keep_both_arms_separate_and_shoes_with_legs():
    from _flow_test.flow import _flow_plan
    from _flow_test.unicanvas.decompose import format_prompt

    features = dict(accessories=None, front_hair="Brown fringe", brows="Thin arches", eyes="Amber irises",
                    mouth="Closed line", skin="Warm oval face", arms="White puff sleeves and bare hands",
                    top_name="Blouse", torso="White sailor blouse with scarlet ribbon",
                    bottom_name="Skirt", bottomwear="Blue pleats",
                    legs="White sneakers with red laces", back_hair="Short brown bob", background="White")
    for profile in ("turbo", "turbo_v2"):
        layers = _flow_plan(json.dumps(features), "body", profile, False)
        assert len(layers) == 12
        assert layers[0]["role"] == "discard"
        assert [p["name"] for p in layers if p["role"] == "part"] == [
            "Arms, Sleeves and Hands", "Blouse", "Skirt", "Legs and Footwear"]
        prompt = format_prompt(layers, template=True).splitlines()
        assert prompt[8].startswith("Layer 7: Both arms") and "puff sleeves" in prompt[8]
        assert "scarlet" in prompt[9] and "pleats" not in prompt[9]
        assert "Blue pleats" in prompt[10] and "scarlet" not in prompt[10]
        assert "Both complete legs" in prompt[11] and "red laces" in prompt[11]
        assert ("above the collar" in prompt[3]) == (profile == "turbo")
        assert ("without arms" in prompt[9]) == (profile == "turbo_v2")
        assert prompt[-1].startswith("Layer 12: Remaining background")
    features.update(rear_name="Fins", rear="Violet fins", rear_pair=True, long_hair=True,
                    back_hair="A waist-length braid", arms="Single left sleeve and grey glove")
    layers = _flow_plan(json.dumps(features), "body", "turbo_v2", True)
    assert "Both arms" not in layers[6]["description"]
    assert len(layers) == 13 and layers[10]["role"] == "part"
    assert layers[11]["description"].startswith("Both Fins")
    assert "transparent" in layers[-1]["description"]


@pytest.mark.parametrize("arms", [
    {"left": "White sleeve " * 65, "right": {"cuff": "gold trim"}},
    ["White sleeve", "gold trim"],
    "White sleeve with gold trim " * 40,
])
def test_structured_or_long_arm_descriptions_stay_in_the_body_plan(arms):
    from _flow_test.flow import _flow_plan
    from _flow_test.unicanvas.decompose import _layer_spec

    features = dict(accessories=None, front_hair=None, brows=None, eyes=None, mouth=None,
                    skin="Face", arms=arms, torso="Jacket", bottomwear=None, legs="Boots", back_hair=None)
    for profile in ("turbo", "turbo_v2"):
        layers = _flow_plan(json.dumps(features), "body", profile, False)
        assert layers[6]["role"] == "part"
        caption = _layer_spec(layers, len(layers))[6]["description"]
        assert "Both arms" in caption and "White sleeve" in caption and "gold trim" in caption


def test_portrait_ears_and_upper_garment_are_independent():
    from _flow_test.flow import _flow_plan

    face = dict(face="Round peach face", ears="Both ears with small rims", neck="Slender neck")
    for model in ("", "turbo", "turbo_v2"):
        plan = _flow_plan(json.dumps(face), "detail", model, True, "Head (Source Base)")
        assert [p["name"] for p in plan if p["role"] == "part"] == ["Face Base", "Ears"]
        assert plan[1]["split"] == "Ear"
        assert plan[2]["role"] == "discard"
    top = dict(extras=[layer("Pendant"), layer("Small buttons")], collar="Folded lapels", garment="Linen with small buttons",
               neck="Exposed skin")
    plan = _flow_plan(json.dumps(top), "detail", "", True, "Blouse")
    assert [p["name"] for p in plan] == ["Pendant", "Collar", "Blouse", "Neck", "Background"]
    top.update(extras=[], collar=None, neck=None)
    assert [p["name"] for p in _flow_plan(json.dumps(top), "detail", "", True, "Blouse")] == [
        "Blouse", "Background"]


def test_detail_slots_keep_bow_in_blouse_and_leg_sides_out_of_footwear():
    from _flow_test.flow import _flow_plan

    def details(parent, *names):
        answer = json.dumps([layer(name, paired=name in {"Legs", "Shoes"}) for name in names])
        return _flow_plan(answer, "detail", "", True, parent)

    assert [p["name"] for p in details("Blouse", "Blouse", "Bow")] == ["Bow", "Blouse", "Background"]
    chest = dict(layer("Bow"), description="Scarlet bow at the collar")
    body = _flow_plan(json.dumps([layer("Head", "head"), chest, layer("Blouse"), layer("Arms")]),
                      "body", "", False)
    assert [p["name"] for p in body] == ["Head", "Blouse", "Arms", "Background"]
    assert "Scarlet bow" in body[1]["description"]
    arms = _flow_plan(json.dumps([layer("arms sleeves and hands", paired=True)]),
                      "detail", "", True, "Arms, Sleeves and Hands")
    assert [p["split"] for p in arms[:-1]] == ["Upper Arm", "Forearm", "Hand"]
    assert details("Skirt", "Pleated Skirt")[0]["name"] == "Skirt"
    legs = details("Legs and Footwear", "Legs", "Shoes")
    assert [p["name"] for p in legs] == ["Left Leg", "Right Leg", "Shoes", "Background"]
    assert not any(p.get("split") for p in legs[:2])
    assert legs[2]["split"] == "Shoe"
    assert details("Legs and Footwear", "Left Leg")[0]["name"] == "Left Leg"


def test_standard_missing_arms_requires_correction_and_caption_keeps_pair():
    from _flow_test.flow import _flow_plan, _ensure_pairs

    draft = [layer("Head", "head"), layer("White shirt"), layer("Blue skirt"), layer("Legs")]
    with pytest.raises(ValueError, match="Missing Arms"):
        _flow_plan(json.dumps(draft), "body", "", False)
    draft.append(layer("Arms, Sleeves and Hands", paired=True))
    plan = _flow_plan(json.dumps(draft), "body", "", False)
    assert plan[2]["name"] == "Arms, Sleeves and Hands"
    plan[2]["description"] = "Pale skin and blue cuffs."
    _ensure_pairs(plan)
    assert plan[2]["description"] == "Both arms, sleeves and hands. Pale skin and blue cuffs."


def test_body_pairs_keep_one_parent_and_split_after_detail_generation():
    plan = parse_plan(json.dumps([layer("Head", "head"), layer("Jacket"), layer("Fins", paired=True)]), "body")
    assert [item["name"] for item in plan] == ["Head", "Jacket", "Fins", "Background"]
    assert "split" not in plan[2]
    for pair in ["Sleeves", "Upper Wings", "Fins"]:
        answer = json.dumps([layer(pair, paired=True), layer("Pin")])
        children = parse_plan("<think>analysis</think>\n```json\n" + answer + "\n```", "detail")
        assert [item["name"] for item in children] == [pair, "Pin", "Background"]
        assert children[0]["split"] == pair[:-1]


def test_explicit_sides_merge_before_captioning_and_keep_distinct_colors():
    eyes = [layer("left_eye", paired=True), layer("right_eye", paired=True)]
    eyes[0]["description"] = "The left eye with blue iris."
    eyes[1]["description"] = "The right eye with amber iris."
    plan = parse_plan(json.dumps(eyes + [layer("Eyebrow", paired=True)]), "head")
    assert [p["name"] for p in plan] == ["Eyes", "Eyebrows", "Background"]
    assert [p["split"] for p in plan[:2]] == ["Eye", "Eyebrow"]
    assert "blue" in plan[0]["description"] and "amber" in plan[0]["description"]


def test_portrait_depth_and_grouped_eye_layers_without_pair_flags():
    plan = parse_plan(json.dumps([
        layer("Face Base"), layer("Back Hair"), layer("mouth"), layer("Nose"),
        {"name": "eyes", "description": "both blue eyes with visible irises, pupils, and eye whites"},
        dict(layer("eyebrows"), description="dark eyebrows above both eyes"),
        layer("hair"), layer("hood"), layer("Discard"),
    ]), "head")
    assert [p["name"] for p in plan] == [
        "Headwear", "Front Hair", "Eyes", "Eyebrows", "Nose", "Mouth",
        "Head (Source Base)", "Back Hair", "Neck and Clothing", "Background",
    ]
    assert [p["split"] for p in plan if "split" in p] == ["Eye", "Eyebrow"]
    assert "both blue eyes" in plan[2]["description"]
    assert plan[-2]["role"] == "discard"


def test_eye_components_occlude_in_the_right_order_and_a_lone_eye_stays_single():
    plan = parse_plan(json.dumps([
        layer("face"), layer("eye_whites"), layer("irises"), layer("upper lashes"),
    ]), "head")
    assert [p["split"] for p in plan[:3]] == ["Upper Eyelashes", "Iris", "Eye White"]
    lone = dict(layer("eyes"), description="Only the left eye is visible")
    assert "split" not in parse_plan(json.dumps([lone]), "head")[0]


def test_overlapping_parts_keep_depth_and_combined_hair_and_hood_require_replanning():
    plan = parse_plan(json.dumps([layer("Near Leg"), layer("Far Leg")]), "detail")
    assert [p["name"] for p in plan] == ["Near Leg", "Far Leg", "Background"]
    assert all("split" not in p for p in plan)
    with pytest.raises(ValueError, match="headwear"):
        parse_plan(json.dumps([layer("Hair and Hood"), layer("Face Base")]), "head")


@pytest.mark.parametrize("name", ["Hand.R", "leftSleeve", "Forearm (Left)", "arm_right", "EyeL"])
def test_only_one_visible_side(name):
    part = dict(layer(name, paired=True), description="A visible part")
    assert [p["name"] for p in parse_plan(json.dumps([part]), "detail")] == [name, "Background"]


def test_side_in_description_prevents_inventing_a_counterpart():
    part = dict(layer("Earring", paired=True), description="Gold hoop on the viewer's left ear")
    assert [p["name"] for p in parse_plan(json.dumps([part]), "head")] == ["Earring", "Background"]


def test_reserved_background_and_pair_budget():
    pairs = [layer(str(i), paired=True) for i in range(14)]
    assert len(parse_plan(json.dumps(pairs + [layer("Trim")]), "detail")) == 16
    with pytest.raises(ValueError):
        parse_plan(json.dumps(pairs + [layer("Trim"), layer("Cuffs", paired=True)]), "detail")
    with pytest.raises(ValueError, match="alignment"):
        parse_plan(json.dumps([layer("Jacket")]), "body")
    with pytest.raises(ValueError):
        parse_plan("not a plan", "head")
    assert VNCCS_Flow().flow() == ()


def test_creator_profile_uses_installed_creator_settings(monkeypatch):
    creator = SimpleNamespace(__module__="fixture_creator")
    monkeypatch.setitem(sys.modules, "nodes", SimpleNamespace(NODE_CLASS_MAPPINGS={"CharacterCreatorV2": creator}))
    monkeypatch.setitem(sys.modules, "fixture_creator", SimpleNamespace(
        normalize_gen_settings=lambda values: {"steps": 13, "sampler": "fixture_" + values["generation_mode"]},
        CREATOR_TAG_PROMPT_DEFAULTS={"anima": {"aesthetics": "illustration"}},
    ))
    profiles = creator_profiles()
    assert profiles["anima"]["aesthetics"] == "illustration"
    assert profiles["illustrious"]["sampler_name"] == "fixture_illustrious"
    assert profiles["qi2"]["steps"] == 13


@pytest.mark.parametrize("mode", ["anima", "illustrious", "qi2"])
def test_character_attributes_use_creator_and_preserve_its_negative_prompt(monkeypatch, mode):
    def build(info, family):
        assert info["framing"] == "Full_body"
        assert info["age"] == 32
        assert info["sex"] == "male"
        assert "breast_size" not in info
        assert info["face"] == "freckles"
        return " ".join([family, info["style"], info["hair"], info["additional_details"], "base costume"]), "negative"

    creator = SimpleNamespace(__module__="fixture_creator", construct_creator_prompt=build)
    monkeypatch.setitem(sys.modules, "fixture_creator", SimpleNamespace(_character_clothing_prompt=lambda info: "base costume"))
    monkeypatch.setitem(sys.modules, "nodes", SimpleNamespace(NODE_CLASS_MAPPINGS={"CharacterCreatorV2": creator}))
    info = {"sex": "male", "age": 32, "hair": "red hair", "face": "freckles", "additional_details": "scar", "style": "ink"}
    result = character_prompt({"mode": mode, "character_info": info, "costume_info": {
        "top": "yellow jacket", "bottom": "jeans", "shoes": "sneakers", "head": "cap", "face": "glasses",
    }})
    assert result == {"positive": mode + " ink red hair scar yellow jacket, jeans, sneakers, cap, glasses", "negative": "negative"}
    assert "base costume" not in character_prompt({"mode": mode, "character_info": info})["positive"]


def test_planner_recovers_from_an_oversized_response_without_running_ming(monkeypatch):
    from _flow_test.unicanvas import prompt_enhance

    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(inference_mode=nullcontext))
    monkeypatch.setattr(uc.draw, "draw_model_operation", lambda job: nullcontext())
    monkeypatch.setattr(prompt_enhance, "resolve_enhance_clip_name", lambda: "fixture")
    monkeypatch.setattr(prompt_enhance, "load_enhance_clip", lambda name: name)
    answers = iter([[layer(str(n), paired=True) for n in range(16)], [layer("Fins", paired=True)],
                    {"2": "Transparent space around the fins.",
                     "1": "Two fins, blue on the left and violet on the right."}])

    def predict(clip, prompt, system, images):
        assert images[0].mode == "RGB"
        assert images[0].getpixel((0, 0)) == (12, 35, 72)
        assert images[0].getpixel((1, 1)) == (180, 55, 36)
        return json.dumps(next(answers))

    monkeypatch.setattr(prompt_enhance, "generate_text", predict)
    cutout = Image.new("RGBA", (64, 64), (12, 35, 72, 0))
    cutout.putpixel((1, 1), (180, 55, 36, 128))
    image = uc.imaging._encode_png_data_url(cutout)
    result = plan_layers({"stage": "detail", "parent": "Fins", "image": image, "debug_id": "test"})
    assert [p["name"] for p in result["layers"]] == ["Fins", "Background"]
    assert result["layers"][0]["split"] == "Fin"
    from _flow_test.unicanvas.decompose import format_prompt
    prompt = format_prompt(result["layers"])
    assert "Layer 1: Fins. Two fins, blue on the left and violet on the right." in prompt
    assert "Layer 2: Background. Transparent space around the fins." in prompt


def test_malformed_captions_keep_draft_and_side_assignments(monkeypatch):
    from _flow_test.flow import _describe_layers
    from _flow_test.unicanvas import prompt_enhance

    plan = parse_plan(json.dumps([layer("Eyes"), layer("Neck", "discard")]), "head")
    original = [p.copy() for p in plan]
    image = Image.new("RGB", (64, 64), "white")
    for answer in ("invalid", '{"0":"Wrong index"}', '{"1":"","2":null,"3":{}}'):
        monkeypatch.setattr(prompt_enhance, "generate_text", lambda *args: answer)
        _describe_layers(None, image, plan, "head", False)
        assert plan == original


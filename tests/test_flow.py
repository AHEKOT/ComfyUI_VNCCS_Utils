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


def test_plans_are_specific_to_the_image_and_expansion_is_per_parent():
    plan = parse_plan(json.dumps([layer("Head", "head"), layer("Jacket"), layer("Fins", paired=True)]), "body")
    assert [item["name"] for item in plan] == ["Head", "Jacket", "Fins", "Background"]
    for pair in ["Sleeves", "Upper wings", "Fins"]:
        answer = json.dumps([layer(pair, paired=True), layer("Pin")])
        children = parse_plan("<think>analysis</think>\n```json\n" + answer + "\n```", "detail")
        assert [item["name"] for item in children] == [f"Left {pair}", f"Right {pair}", "Pin", "Background"]
        assert "viewer's left" in children[0]["description"]
        assert "viewer's right" in children[1]["description"]


def test_explicit_eye_sides_are_not_split_again():
    eyes = [layer("left_eye", paired=True), layer("right_eye", paired=True)]
    eyes[0]["description"] = "The left eye with blue iris."
    eyes[1]["description"] = "The right eye, symmetrical to the left eye."
    plan = parse_plan(json.dumps(eyes + [layer("Eyebrow", paired=True)]), "head")
    assert plan[:2] == [{k: v for k, v in eye.items() if k != "paired"} for eye in eyes]
    assert [p["name"] for p in plan[2:]] == ["Left Eyebrow", "Right Eyebrow", "Background"]


def test_portrait_eye_groups_split_even_without_pair_flags():
    plan = parse_plan(json.dumps([
        layer("face"),
        {"name": "eyes", "description": "both blue eyes with visible irises, pupils, and eye whites"},
        dict(layer("eyebrows"), description="dark eyebrows above both eyes"),
        dict(layer("lashes"), description="long eyelashes on both eyes"),
        layer("hair"), layer("hood"), layer("neck", "discard"),
    ]), "head")
    assert [p["name"] for p in plan] == [
        "face", "Left eye", "Right eye", "Left eyebrow", "Right eyebrow",
        "Left lashes", "Right lashes", "hair", "hood", "neck", "Background",
    ]
    for item in plan[1:7]:
        assert "viewer's " + item["name"].split()[0].lower() in item["description"]
        assert "both" not in item["description"] and "eyes" not in item["description"]
    assert "blue eye" in plan[1]["description"]


def test_only_visible_eye_and_individual_eye_components():
    plan = parse_plan(json.dumps([
        dict(layer("eyes"), description="Only the left eye is visible"),
        layer("irises"), layer("eye_whites"), layer("upper lashes"),
    ]), "head")
    assert [p["name"] for p in plan] == [
        "eyes", "Left iris", "Right iris", "Left eye white", "Right eye white",
        "Left upper lashes", "Right upper lashes", "Background",
    ]


@pytest.mark.parametrize("name", ["Hand.R", "leftSleeve", "Forearm (Left)", "arm_right", "EyeL"])
def test_only_one_visible_side(name):
    part = dict(layer(name, paired=True), description="A visible part")
    assert [p["name"] for p in parse_plan(json.dumps([part]), "detail")] == [name, "Background"]


def test_side_in_description_prevents_inventing_a_counterpart():
    part = dict(layer("Earring", paired=True), description="Gold hoop on the viewer's left ear")
    assert [p["name"] for p in parse_plan(json.dumps([part]), "head")] == ["Earring", "Background"]


def test_reserved_background_and_pair_budget():
    pairs = [layer(str(i), paired=True) for i in range(7)]
    assert len(parse_plan(json.dumps(pairs + [layer("Trim")]), "detail")) == 16
    with pytest.raises(ValueError):
        parse_plan(json.dumps(pairs + [layer("Cuffs", paired=True)]), "detail")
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
    answers = iter([[layer(str(n), paired=True) for n in range(8)], [layer("Fin", paired=True)],
                    {"2": "A pointed violet fin on the right with a white tip.",
                     "1": "A rounded blue fin on the left with two dark stripes.",
                     "3": "Transparent space around the fins."}])

    def predict(clip, prompt, system, images):
        assert images[0].getpixel((0, 0)) == (136, 136, 136)
        return json.dumps(next(answers))

    monkeypatch.setattr(prompt_enhance, "generate_text", predict)
    image = uc.imaging._encode_png_data_url(Image.new("RGBA", (64, 64)))
    result = plan_layers({"stage": "detail", "parent": "Fins", "image": image, "debug_id": "test"})
    assert [p["name"] for p in result["layers"]] == ["Left Fin", "Right Fin", "Background"]
    from _flow_test.unicanvas.decompose import format_prompt
    prompt = format_prompt(result["layers"])
    assert "Layer 1: Left Fin. A rounded blue fin on the left with two dark stripes." in prompt
    assert "Layer 2: Right Fin. A pointed violet fin on the right with a white tip." in prompt
    assert "Layer 3: Background. Transparent space around the fins." in prompt


def test_malformed_captions_keep_draft_and_side_assignments(monkeypatch):
    from _flow_test.flow import _describe_layers
    from _flow_test.unicanvas import prompt_enhance

    plan = parse_plan(json.dumps([layer("Eyes"), layer("Neck", "discard")]), "head")
    original = [p.copy() for p in plan]
    image = Image.new("RGB", (64, 64), "white")
    for answer in ("invalid", '{"0":"Wrong index"}', '{"1":"","2":null,"3":"Neck","4":{}}'):
        monkeypatch.setattr(prompt_enhance, "generate_text", lambda *args: answer)
        _describe_layers(None, image, plan, "head", False)
        assert plan == original


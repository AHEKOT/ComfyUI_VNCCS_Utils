"""Layer planning with independent images and model responses."""
from contextlib import nullcontext
import json
import sys
from types import SimpleNamespace

from PIL import Image
import pytest

from helpers.unicanvas_package import load_unicanvas_package

uc = load_unicanvas_package("_flow_test")
from _flow_test.flow import VNCCS_Flow, creator_profiles, parse_plan, plan_layers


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


def test_planner_recovers_from_an_oversized_response_without_running_ming(monkeypatch):
    from _flow_test.unicanvas import prompt_enhance

    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(inference_mode=nullcontext))
    monkeypatch.setattr(uc.draw, "draw_model_operation", lambda job: nullcontext())
    monkeypatch.setattr(prompt_enhance, "resolve_enhance_clip_name", lambda: "fixture")
    monkeypatch.setattr(prompt_enhance, "load_enhance_clip", lambda name: name)
    answers = iter([[layer(str(n), paired=True) for n in range(8)], [layer("Fin", paired=True)]])

    def predict(clip, prompt, system, images):
        assert images[0].getpixel((0, 0)) == (136, 136, 136)
        return json.dumps(next(answers))

    monkeypatch.setattr(prompt_enhance, "generate_text", predict)
    image = uc.imaging._encode_png_data_url(Image.new("RGBA", (64, 64)))
    result = plan_layers({"stage": "detail", "parent": "Fins", "image": image, "debug_id": "test"})
    assert [p["name"] for p in result["layers"]] == ["Left Fin", "Right Fin", "Background"]


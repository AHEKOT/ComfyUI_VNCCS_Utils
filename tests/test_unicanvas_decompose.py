"""Decompose independent raster inputs with a stub ComfyUI runtime."""

from contextlib import nullcontext
from types import SimpleNamespace
import sys

import numpy as np
from PIL import Image
import pytest

from helpers.unicanvas_package import load_unicanvas_package


uc = load_unicanvas_package("_unicanvas_decompose_test")
from _unicanvas_decompose_test.unicanvas import decompose


def test_manual_instruction_is_preserved_and_count_is_required(monkeypatch):
    monkeypatch.setattr(uc.prompt_enhance, "generate_text", lambda *_: """
        ```json
        [{"name":"Scarf","description":"A red scarf with two visible tassels."},
         {"name":"Coat","description":"A dark blue coat."}]
        ```
    """)
    layers = decompose._analyze(None, Image.new("RGBA", (10, 10)), 2, "", ["Only the scarf", ""])
    assert decompose.format_prompt(layers).splitlines() == [
        "Decompose this image into 2 layers with the following specifications:",
        "", "Number of layers: 2",
        "Layer 1: Scarf. Only the scarf. A red scarf with two visible tassels.",
        "Layer 2: Coat. A dark blue coat.",
    ]
    with pytest.raises(ValueError, match="exactly 3"):
        decompose._analyze(None, Image.new("RGBA", (10, 10)), 3, "", ["", "", ""])


@pytest.mark.parametrize("count", [1, 4])
def test_agent_descriptions_skip_enhancer_and_decode_only_requested_rgba_layers(monkeypatch, count):
    available = {name: object() for name in decompose._NODES}
    monkeypatch.setitem(sys.modules, "nodes", SimpleNamespace(NODE_CLASS_MAPPINGS=available))
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(inference_mode=nullcontext))
    monkeypatch.setattr(uc.draw, "draw_model_operation", lambda _: nullcontext())
    monkeypatch.setattr(uc.progress, "_set_draw_progress", lambda *_, **__: None)
    monkeypatch.setattr(uc.imaging, "_pil_rgba_to_image_tensor", lambda image: image)
    monkeypatch.setattr(uc.imaging, "_uc_rgba_tensor_to_image", lambda frame: Image.fromarray(frame))
    monkeypatch.setattr(decompose, "_unicanvas_enrich_asset", lambda entry, key: {
        **entry, "installed": True, "relative_name": key,
    })

    def load(settings):
        assert settings["diffusion_model_name"] == "decompose:model:bf16"
        assert settings["clip_name"] == "decompose:encoder:w4a8"
        return object(), object(), object()

    monkeypatch.setattr(uc.loaders, "_load_generation_assets", load)
    monkeypatch.setattr(uc.sampling, "_sample_generation_latent_default", lambda *args: args[3])
    monkeypatch.setattr(uc.prompt_enhance, "load_enhance_clip", lambda _name: pytest.fail("MCP called the enhancer"))
    decoded = []

    def node(name, **kwargs):
        if name == "TextEncodeMingImageEdit":
            assert kwargs["images"]["image_1"].mode == "RGBA"
            assert f"Number of layers: {count}" in kwargs["prompt"]
        if name == "EmptyQwenImageLayeredLatentImage":
            assert kwargs["layers"] == count
        if name == "LatentCutToBatch":
            return ({"samples": np.arange(count + 1)},)
        if name == "VAEDecode":
            index = int(kwargs["samples"]["samples"][0])
            decoded.append(index)
            return (np.full((1, 2, 2, 4), index, dtype=np.uint8),)
        return (object(),)

    monkeypatch.setattr(uc.comfy_bridge, "_call_comfy_node", node)
    result = decompose.run_decomposition({
        "debug_id": "test-id", "layer_count": count, "model": "bf16", "encoder": "w4a8",
        "image": uc.imaging._encode_png_data_url(Image.new("RGBA", (12, 12))),
        "layers": [{"name": f"Part {n}", "description": "A visible element."} for n in range(1, count + 1)],
    })
    assert decoded == list(range(1, count + 1))
    assert [layer["name"] for layer in result["layers"]] == [f"Part {n}" for n in decoded]
    assert [uc.imaging._decode_data_url(layer["image"], "RGBA").getpixel((0, 0))[3] for layer in result["layers"]] == decoded


def test_install_only_enqueues_selected_missing_variants(monkeypatch):
    monkeypatch.setattr(decompose, "_unicanvas_enrich_asset", lambda entry, key: {
        **entry, "download_key": key, "installed": ":encoder:" in key,
    })
    queued = []
    monkeypatch.setattr(decompose, "_enqueue_preset_download", lambda key, _asset: queued.append(key))
    selection = {"action": "install_decompose", "model": "bf16", "encoder": "int8_convrot"}
    assert decompose.model_action(selection)["queued"] == queued == ["decompose:model:bf16", "decompose:vae:bf16"]
    with pytest.raises(ValueError, match="Unknown Ming Image encoder"):
        decompose.model_action({**selection, "encoder": "unregistered"})


@pytest.mark.parametrize("profile", ["turbo", "turbo_v2"])
def test_tachie_install_reuses_existing_assets(monkeypatch, profile):
    queued = []
    monkeypatch.setattr(decompose, "_unicanvas_enrich_asset", lambda entry, key: {
        **entry, "download_key": key, "installed": key.startswith(("decompose:encoder:", "decompose:vae:")) or key in queued,
    })
    monkeypatch.setattr(decompose, "_enqueue_preset_download", lambda key, asset: queued.append(key))
    selection = {"action": "install_decompose", "tachie": profile}
    assert [a["local_path"].split("/")[1] for a in decompose._selected(selection) if not a["installed"]] == ["diffusion_models"]
    assert decompose.model_action(selection)["queued"] == queued
    assert len(queued) == 1
    assert decompose.model_action(selection)["queued"] == []
    with pytest.raises(ValueError, match="Incompatible"):
        decompose.model_action({**selection, "model": "int8_convrot"})
    with pytest.raises(ValueError, match="Unknown Tachie"):
        decompose.model_action({**selection, "tachie": "unknown"})

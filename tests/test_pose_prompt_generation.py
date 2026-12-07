import asyncio
import io
import json
import sys
from types import SimpleNamespace
from unittest.mock import Mock
from zipfile import ZipFile

import pytest

from helpers.backend_package import service_package


load = service_package("vnccs_pose_prompt_test")
api = load("api.pose_prompt_generation")
model = load("nodes.posestudio.posescript")


def make_request(payload, content_type="application/json", **match_info):
    async def request_json():
        return payload

    return SimpleNamespace(
        content_type=content_type,
        headers={"Content-Length": str(len(json.dumps(payload)))},
        json=request_json,
        match_info=match_info,
    )


def test_prompt_route_validates_before_starting_inference(monkeypatch):
    generate = Mock(return_value=[[[1, 0, 0], [0, 1, 0], [0, 0, 1]]] * 52)
    monkeypatch.setattr(api, "generate_pose_rotations", generate)

    def call(payload, content_type="application/json"):
        return asyncio.run(api.generate_prompt_pose(make_request(payload, content_type)))

    for payload in ([], {}, {"prompt": None}, {"prompt": "  "}, {"prompt": "A" * 2001}):
        assert call(payload).status == 400
    assert call({"prompt": "A" * (16 * 1024)}).status == 413
    assert call({"prompt": "hello"}, "text/plain").status == 415
    generate.assert_not_called()

    response = call({"prompt": "  Raise your right arm.  "})
    assert response.status == 200
    assert len(json.loads(response.body)["rotations"]) == 52
    generate.assert_called_once_with("Raise your right arm.")


@pytest.mark.parametrize("result, expected_status", [
    ({"status": "applied", "node_id": "12:4"}, 200),
    ({"error": "Pose Studio selection changed."}, 409),
])
def test_targeted_prompt_waits_for_browser_application(monkeypatch, result, expected_status):
    send = Mock()
    server = SimpleNamespace(sockets={"browser-a": object(), "browser-b": object()}, send_sync=send)
    monkeypatch.setitem(sys.modules, "server", SimpleNamespace(PromptServer=SimpleNamespace(instance=server)))
    inference = Mock()
    monkeypatch.setattr(api, "generate_pose_rotations", inference)

    async def roundtrip():
        payload = {"prompt": "Raise your right arm.", "node_id": "12:4", "client_id": "browser-b"}
        reply = asyncio.create_task(api.generate_prompt_pose(make_request(payload)))
        await asyncio.sleep(0)
        send.assert_called_once()
        event, data, client_id = send.call_args.args
        assert event == "vnccs_apply_pose_prompt"
        assert client_id == "browser-b"
        assert data["node_id"] == "12:4" and data["prompt"] == payload["prompt"]
        assert not reply.done()
        ack = make_request(result, request_id=data["request_id"])
        assert (await api.acknowledge_prompt_pose(ack)).status == 204
        response = await reply
        assert response.status == expected_status
        assert json.loads(response.body) == result
        assert (await api.acknowledge_prompt_pose(ack)).status == 404

        payload["client_id"] = "disconnected"
        assert (await api.generate_prompt_pose(make_request(payload))).status == 404
        send.assert_called_once()

    asyncio.run(roundtrip())
    inference.assert_not_called()


@pytest.mark.parametrize("result, expected_status", [
    ({"status": "applied", "node_id": "7"}, 200),
    ({"error": "Choose a node.", "nodes": [{"node_id": "7", "title": "Hero"}, {"node_id": "9", "title": "Extra"}]}, 409),
])
def test_apply_without_ids_selects_only_connected_client(monkeypatch, result, expected_status):
    send = Mock()
    server = SimpleNamespace(sockets={"browser-a": object()}, send_sync=send)
    monkeypatch.setitem(sys.modules, "server", SimpleNamespace(PromptServer=SimpleNamespace(instance=server)))

    async def roundtrip():
        payload = {"apply": True, "prompt": "Raise your right arm."}
        reply = asyncio.create_task(api.generate_prompt_pose(make_request(payload)))
        await asyncio.sleep(0)
        _, data, client_id = send.call_args.args
        assert client_id == "browser-a" and data["node_id"] is None
        assert not reply.done()
        ack = make_request(result, request_id=data["request_id"])
        assert (await api.acknowledge_prompt_pose(ack)).status == 204
        response = await reply
        assert response.status == expected_status
        expected = {**result, "client_id": "browser-a"} if expected_status == 409 else result
        assert json.loads(response.body) == expected

        server.sockets["browser-b"] = object()
        response = await api.generate_prompt_pose(make_request(payload))
        assert response.status == 409
        assert json.loads(response.body)["client_ids"] == ["browser-a", "browser-b"]
        send.assert_called_once()

    asyncio.run(roundtrip())


def test_first_use_download_retries_and_reuses_tensor_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(model, "_TRAINING_METADATA_OFFSET", 0)

    def write_release(destination, metadata):
        nested = io.BytesIO()
        with ZipFile(nested, "w") as checkpoint:
            checkpoint.writestr("archive/data.pkl", metadata)
            checkpoint.writestr("archive/data/0", b"tensor storage")
            checkpoint.writestr("archive/version", b"3\n")
        with ZipFile(destination, "w") as release:
            release.writestr(f"{model._MODEL_NAME}/seed1/checkpoint_best.pth", nested.getvalue())

    def download(url, destination, hash_prefix):
        assert url == model._MODEL_URL
        assert hash_prefix == model._MODEL_SHA256
        metadata = b"wrong layout" if downloader.call_count == 1 else b"X\x04\x00\x00\x00args"
        write_release(destination, metadata)

    downloader = Mock(side_effect=download)
    torch = SimpleNamespace(hub=SimpleNamespace(download_url_to_file=downloader))
    with pytest.raises(ValueError, match="checkpoint layout"):
        model._checkpoint_path(torch, tmp_path)
    assert not list(tmp_path.iterdir())

    cached = model._checkpoint_path(torch, tmp_path)
    assert model._checkpoint_path(torch, tmp_path) == cached
    assert downloader.call_count == 2
    with ZipFile(cached) as checkpoint:
        assert checkpoint.read("archive/data.pkl") == b"u."
        assert checkpoint.read("archive/data/0") == b"tensor storage"
    assert list(tmp_path.iterdir()) == [cached]

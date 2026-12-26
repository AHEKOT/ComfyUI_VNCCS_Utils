"""UniCanvas MCP setup is local, explicit and persistent."""

import asyncio
import json
import os
import unittest
import pytest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer, make_mocked_request
from tests.helpers.backend_package import service_package


bridge = service_package("_unicanvas_mcp_test")("api.unicanvas_mcp")
ORIGIN = "http://127.0.0.1:8188"


@pytest.mark.parametrize("required", ["layer_count", "layers", "revision"])
def test_decomposition_mcp_requires_start_arguments(required):
    from asyncio import run

    pytest.importorskip("mcp")
    studio = service_package("_unicanvas_mcp_tool_test")("api.unicanvas_mcp_stdio")
    arguments = {"session_id": "editor", "revision": 3, "action": "start", "layer_id": "source",
                 "layer_count": 1, "layers": [{"name": "Scarf", "description": "Visible red silk."}]}
    arguments.pop(required)
    execute_tool = AsyncMock()
    response = run(studio.call_tool("unicanvas_decompose_layers", arguments, execute_tool))
    assert response.isError
    execute_tool.assert_not_awaited()


class TestUniCanvasMcpBridge(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "mcp.json"
        self.make_routes()

    def make_routes(self):
        routes = web.RouteTableDef()
        with patch.object(bridge, "_settings_path", return_value=self.path):
            bridge.register_routes(routes)
        self.handlers = {(route.method, route.path.rsplit("/", 1)[-1]): route.handler for route in routes}

    async def call(self, path, *, remote="127.0.0.1", data=None, **headers):
        method = "GET" if data is None else "POST"
        request = make_mocked_request(method, f"/vnccs/unicanvas/mcp/{path}",
                                      headers={"Host": "127.0.0.1:8188", **headers}).clone(remote=remote)
        if data is not None:
            request.json = AsyncMock(return_value=data)
        return await self.handlers[method, path](request)

    async def test_initial_settings_exclude_token_and_disabled_server_rejects_clients(self):
        result = await self.call("settings")
        self.assertEqual(json.loads(result.text), {"enabled": False, "url": ORIGIN})
        with self.assertRaises(web.HTTPForbidden):
            await self.call("sessions")
        with self.assertRaises(web.HTTPForbidden):
            await self.call("settings", data={"action": "connection"}, Origin=ORIGIN)
        self.assertFalse(self.path.exists())

    async def test_enable_connection_and_disable_persist(self):
        data = {"action": "set_enabled", "enabled": True}
        result = await self.call("settings", data=data, Origin=ORIGIN)
        self.assertEqual(json.loads(result.text), {"enabled": True, "url": ORIGIN})
        connection = await self.call("settings", data={"action": "connection"}, Origin=ORIGIN)
        config = json.loads(connection.text)
        self.assertEqual(connection.headers["Cache-Control"], "no-store")
        token = json.loads(self.path.read_text(encoding="utf-8"))["token"]
        self.assertGreaterEqual(len(token), 40)
        self.assertEqual(config, {"url": ORIGIN + "/vnccs/unicanvas/mcp",
                                  "headers": {"Authorization": "Bearer " + token}})
        if os.name != "nt":
            self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.make_routes()
        response = await self.call("sessions", Authorization="Bearer " + token)
        self.assertEqual(json.loads(response.text), {"sessions": []})
        await self.call("settings", data={**data, "enabled": False}, Origin=ORIGIN)
        self.make_routes()
        with self.assertRaises(web.HTTPForbidden):
            await self.call("sessions", Authorization="Bearer " + token)
        await self.call("settings", data=data, Origin=ORIGIN)
        self.assertEqual((await self.call("sessions", Authorization="Bearer " + token)).status, 200)

    async def test_sessions_need_a_token_and_accept_comfyui_network_clients(self):
        self.path.write_text('{"enabled":true,"token":"only-a-fixture-token"}', encoding="utf-8")
        self.make_routes()
        with self.assertRaises(web.HTTPUnauthorized):
            await self.call("sessions")
        response = await self.call("sessions", remote="192.168.1.10", Host="192.168.1.240:8188",
                                   Authorization="Bearer only-a-fixture-token")
        self.assertEqual(json.loads(response.text), {"sessions": []})

    async def test_comfyui_settings_work_from_another_machine(self):
        peer = {"remote": "192.168.1.10", "Host": "192.168.1.240:8188"}
        origin = "http://192.168.1.240:8188"
        result = await self.call("settings", **peer)
        self.assertFalse(json.loads(result.text)["enabled"])
        await self.call("settings", data={"action": "set_enabled", "enabled": True}, Origin=origin, **peer)
        connection = await self.call("settings", data={"action": "connection"}, Origin=origin, **peer)
        self.assertEqual(json.loads(connection.text)["url"], origin + "/vnccs/unicanvas/mcp")

    async def test_enabled_settings_from_the_old_launcher_get_a_local_token(self):
        self.path.write_text('{"enabled":true,"token":null}', encoding="utf-8")
        self.make_routes()
        self.assertTrue(json.loads((await self.call("settings")).text)["enabled"])
        self.assertTrue(json.loads(self.path.read_text(encoding="utf-8"))["token"])

    async def test_cross_origin_editor_and_settings_are_rejected(self):
        with self.assertRaises(web.HTTPForbidden):
            await self.call("editor", Origin="http://example.test")
        for origin in ({}, {"Origin": "http://example.test"}):
            with self.subTest(origin=origin), self.assertRaises(web.HTTPForbidden):
                await self.call("settings", data={"action": "set_enabled", "enabled": True}, **origin)
            with self.subTest(origin=origin), self.assertRaises(web.HTTPForbidden):
                await self.call("settings", data={"action": "connection"}, **origin)
        self.assertFalse(self.path.exists())


class TestUniCanvasMcpHttpHandoff(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / "mcp.json"
        path.write_text('{"enabled":true,"token":"test-agent-token"}', encoding="utf-8")
        routes = web.RouteTableDef()
        with patch.object(bridge, "_settings_path", return_value=path):
            bridge.register_routes(routes)
        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.root = "/vnccs/unicanvas/mcp"
        self.origin = {"Origin": str(self.client.make_url("/")).rstrip("/")}
        self.agent = {"Authorization": "Bearer test-agent-token"}
        self.editor = {"id": "1", "mode": "standalone", "ready": True, "canvas_id": "test-canvas"}

    async def post_editor(self, action, **message):
        return await self.client.post(self.root + "/editor/http", headers=self.origin,
                                      json={"action": action, **message})

    async def discover(self):
        response = await self.client.get(self.root + "/sessions", headers=self.agent)
        self.assertEqual(response.status, 200)
        return (await response.json())["sessions"]

    async def test_websocket_hands_off_to_http_and_a_command_is_delivered_once(self):
        async with self.client.ws_connect(self.root + "/editor", headers=self.origin) as socket:
            await socket.send_json({"type": "ping"})
            self.assertEqual(await socket.receive_json(timeout=2), {"type": "pong"})
            discovery = asyncio.create_task(self.discover())
            query = await socket.receive_json(timeout=2)
            await socket.send_json({"id": query["id"], "result": {"sessions": [self.editor]}})
            previous = (await discovery)[0]["session_id"]

        response = await self.post_editor("poll", sessions=[self.editor])
        self.assertEqual(response.status, 200)
        browser_id = (await response.json())["browser_id"]
        session = (await self.discover())[0]
        self.assertEqual(session["session_id"], f"{browser_id}/1")
        self.assertNotEqual(previous, session["session_id"])

        def inspect(session_id):
            return self.client.post(self.root + "/command", headers=self.agent,
                                    json={"session_id": session_id, "tool": "inspect"})

        self.assertEqual((await inspect(previous)).status, 410)
        pending = asyncio.create_task(inspect(session["session_id"]))
        try:
            async with asyncio.timeout(2):
                command = None
                while command is None:
                    poll = await self.post_editor("poll", browser_id=browser_id, sessions=[self.editor])
                    command = (await poll.json())["command"]
            self.assertEqual((command["tool"], command["session"]), ("inspect", "1"))
            poll = await self.post_editor("poll", browser_id=browser_id, sessions=[self.editor])
            self.assertIsNone((await poll.json())["command"])
            reply = {"id": command["id"], "result": {"revision": 3}}
            self.assertEqual((await self.post_editor("reply", browser_id=browser_id, reply=reply)).status, 204)
            self.assertEqual(await (await asyncio.wait_for(pending, 2)).json(), {"result": {"revision": 3}})
        finally:
            pending.cancel()
        self.assertEqual((await self.post_editor("close", browser_id=browser_id)).status, 204)
        self.assertEqual(await self.discover(), [])

    async def test_many_browser_tabs_have_distinct_sessions_and_expire(self):
        bad_origin = await self.client.post(self.root + "/editor/http", headers={"Origin": "http://other.test"},
                                            json={"action": "poll", "sessions": [self.editor]})
        self.assertEqual(bad_origin.status, 403)
        for index in range(30):
            with patch.object(bridge, "monotonic", return_value=100):
                response = await self.post_editor("poll", sessions=[self.editor | {"foreground": index == 29}])
            self.assertEqual(response.status, 200)
        with patch.object(bridge, "monotonic", return_value=101):
            sessions = await self.discover()
        self.assertEqual(len({item["session_id"] for item in sessions}), 30)
        self.assertTrue(sessions[0]["foreground"])
        with patch.object(bridge, "monotonic", return_value=200):
            self.assertEqual(await self.discover(), [])
        old_browser = sessions[0]["session_id"].split("/", 1)[0]
        self.assertEqual((await self.post_editor("poll", browser_id=old_browser, sessions=[self.editor])).status, 410)


if __name__ == "__main__":
    unittest.main()


def test_pose_mcp_forwards_one_edit_and_returns_ordered_images():
    pytest.importorskip("mcp")
    studio = service_package("_unicanvas_pose_mcp_test")("api.unicanvas_mcp_stdio")
    studio.Draft202012Validator.check_schema(studio.TOOLS["unicanvas_pose"].inputSchema)
    args = {"session_id": "editor", "revision": 3, "action": "solve", "layer_id": "actor",
            "items": [{"id": "actor", "edit": {"revision": "p1", "goals": [
                {"point": {"tip": "index_03_r"}, "to": {"triangle": 12, "weights": [0.3, 0.4, 0.3]},
                 "joints": ["upperarm_r", "lowerarm_r", "hand_r"], "gap_cm": 0.1}]}}],
            "views": ["angle"], "locks": {"chains": ["foot_l"]}, "hands": [{"hand": "r", "avoid_mouth": True}]}
    diagram = "data:image/png;base64,"
    execute = AsyncMock(return_value={"image": diagram + "YQ==", "review_images": [diagram + "Yg=="],
                                     "review_views": [{"view": "angle"}], "solution_id": "preview"})
    response = asyncio.run(studio.call_tool("unicanvas_pose", args, execute))
    assert not response.isError
    execute.assert_awaited_once_with("pose", args)
    assert [block.data for block in response.content[1:]] == ["YQ==", "Yg=="]
    assert response.structuredContent == {"review_views": [{"view": "angle"}], "solution_id": "preview"}
    assert json.loads(response.content[0].text) == response.structuredContent


def test_pose_mcp_rejects_unversioned_edit_and_invalid_point():
    pytest.importorskip("mcp")
    studio = service_package("_unicanvas_pose_mcp_test")("api.unicanvas_mcp_stdio")
    execute = AsyncMock()
    for edit in [{"local": {"head": [0, 5, 0]}},
                 {"revision": "p1", "goals": [{"point": {"triangle": 12}, "joints": ["hand_l"]}]}]:
        response = asyncio.run(studio.call_tool("unicanvas_pose", {
            "session_id": "editor", "action": "solve", "layer_id": "actor", "edit": edit,
        }, execute))
        assert response.isError
    execute.assert_not_awaited()


def test_pose_placement_uses_world_coordinates_without_resize_controls():
    pytest.importorskip("mcp")
    studio = service_package("_unicanvas_pose_mcp_test")("api.unicanvas_mcp_stdio")
    validator = studio.Draft202012Validator(studio.TOOLS["unicanvas_pose"].inputSchema)
    args = {"session_id": "editor", "action": "solve", "layer_id": "actor", "edit": {"revision": "p1"}}
    validator.validate(dict(args, frame={"region": {"x": -100000, "y": 85000, "width": 8001, "height": 5521},
                                         "offset_y": -5031}))
    for frame in [{"width": 800, "height": 1200}, {"megapixels": 1}, {"allow_widen": True}]:
        assert not validator.is_valid(dict(args, frame=frame))

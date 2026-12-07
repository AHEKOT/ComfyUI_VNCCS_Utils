"""HTTP adapter for Pose Studio's static text-to-pose generation."""

import asyncio
import logging
import re
from uuid import uuid4

from aiohttp import web

from ..nodes.posestudio.posescript import MAX_PROMPT_CHARS, generate_pose_rotations
from ..nodes.shared.request_body import limit_request_body


_MAX_REQUEST_BYTES = 16 * 1024
_APPLY_TIMEOUT = 300
_MAX_TARGETS = 32
_NODE_ID = re.compile(r"[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*")
_pending_applies = {}
_log = logging.getLogger(__name__)


async def generate_prompt_pose(request):
    if request.content_type != "application/json":
        return web.json_response({"error": "Expected a JSON request."}, status=415)
    request = await limit_request_body(request, _MAX_REQUEST_BYTES)
    if request is None:
        return web.json_response({"error": "PoseScript request is too large."}, status=413)
    try:
        data = await request.json()
    except web.HTTPRequestEntityTooLarge:
        return web.json_response({"error": "PoseScript request is too large."}, status=413)
    except (ValueError, TypeError, RecursionError):
        return web.json_response({"error": "Invalid JSON request."}, status=400)
    prompt = data.get("prompt") if isinstance(data, dict) else None
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
        return web.json_response({"error": f"Provide a prompt of 1 to {MAX_PROMPT_CHARS} characters."}, status=400)
    prompt = prompt.strip()
    if data.get("apply") is True or "node_id" in data or "client_id" in data:
        return await _apply_prompt_pose(prompt, data.get("node_id"), data.get("client_id"))

    try:
        rotations = await asyncio.to_thread(generate_pose_rotations, prompt)
    except Exception:
        _log.exception("PoseScript generation failed")
        return web.json_response({"error": "PoseScript could not generate the pose. See the server log."}, status=500)
    return web.json_response({"rotations": rotations})


def _valid_node_id(node_id):
    return isinstance(node_id, str) and len(node_id) <= 128 and _NODE_ID.fullmatch(node_id) is not None


async def _apply_prompt_pose(prompt, node_id, client_id):
    if isinstance(node_id, int) and not isinstance(node_id, bool):
        node_id = str(node_id)
    if node_id is not None and not _valid_node_id(node_id):
        return web.json_response({"error": "Provide a valid Pose Studio node_id."}, status=400)
    if client_id is not None and (not isinstance(client_id, str) or not 0 < len(client_id) <= 128):
        return web.json_response({"error": "Provide the browser's ComfyUI client_id."}, status=400)

    from server import PromptServer

    server = PromptServer.instance
    if client_id is None:
        clients = [key for key, socket in server.sockets.items() if not getattr(socket, "closed", False)]
        if not clients:
            return web.json_response({"error": "Open ComfyUI in a connected browser."}, status=404)
        if len(clients) != 1:
            return web.json_response({
                "error": "Multiple ComfyUI clients are connected. Provide a client_id.",
                "client_ids": clients[:_MAX_TARGETS],
            }, status=409)
        client_id = clients[0]
    socket = server.sockets.get(client_id)
    if socket is None or getattr(socket, "closed", False):
        return web.json_response({"error": "The requested ComfyUI browser is not connected."}, status=404)
    if len(_pending_applies) >= 32:
        return web.json_response({"error": "Too many pending Pose Studio requests."}, status=429)

    request_id = uuid4().hex
    completion = asyncio.get_running_loop().create_future()
    _pending_applies[request_id] = completion
    try:
        server.send_sync("vnccs_apply_pose_prompt", {
            "node_id": node_id,
            "prompt": prompt,
            "request_id": request_id,
            "timeout_ms": (_APPLY_TIMEOUT - 5) * 1000,
        }, client_id)
        result = await asyncio.wait_for(completion, _APPLY_TIMEOUT)
    except asyncio.TimeoutError:
        return web.json_response({"error": "Pose Studio did not confirm the pose change."}, status=504)
    finally:
        _pending_applies.pop(request_id, None)
    if "error" in result:
        if "nodes" in result:
            result["client_id"] = client_id
        return web.json_response(result, status=409)
    if node_id is not None and result["node_id"] != node_id:
        return web.json_response({"error": "Pose Studio confirmed a different node."}, status=409)
    return web.json_response(result)


async def acknowledge_prompt_pose(request):
    completion = _pending_applies.get(request.match_info["request_id"])
    if completion is None or completion.done():
        return web.json_response({"error": "Pose Studio request is no longer pending."}, status=404)
    if request.content_type != "application/json":
        return web.json_response({"error": "Expected a JSON result."}, status=415)
    request = await limit_request_body(request, _MAX_REQUEST_BYTES)
    if request is None:
        return web.json_response({"error": "Pose Studio result is too large."}, status=413)
    try:
        data = await request.json()
    except web.HTTPRequestEntityTooLarge:
        return web.json_response({"error": "Pose Studio result is too large."}, status=413)
    except (ValueError, TypeError, RecursionError):
        return web.json_response({"error": "Invalid Pose Studio result."}, status=400)
    if not isinstance(data, dict):
        return web.json_response({"error": "Invalid Pose Studio result."}, status=400)
    if data.get("status") == "applied" and _valid_node_id(data.get("node_id")):
        result = {"status": "applied", "node_id": data["node_id"]}
    elif isinstance(data.get("error"), str) and 0 < len(data["error"]) <= 2048:
        result = {"error": data["error"]}
        if "nodes" in data:
            nodes = data["nodes"]
            if not isinstance(nodes, list) or len(nodes) > _MAX_TARGETS or not all(
                isinstance(node, dict) and _valid_node_id(node.get("node_id"))
                and isinstance(node.get("title"), str) and len(node["title"]) <= 64 for node in nodes
            ):
                return web.json_response({"error": "Invalid Pose Studio node list."}, status=400)
            result["nodes"] = [{"node_id": node["node_id"], "title": node["title"]} for node in nodes]
    else:
        return web.json_response({"error": "Invalid Pose Studio result."}, status=400)
    if completion.done():
        return web.json_response({"error": "Pose Studio request is no longer pending."}, status=404)
    completion.set_result(result)
    return web.Response(status=204)


def register_routes(app):
    for prefix in ("/api/vnccs", "/vnccs"):
        app.router.add_post(prefix + "/pose_studio/prompt_pose", generate_prompt_pose)
        app.router.add_post(prefix + r"/pose_studio/prompt_pose/{request_id:[0-9a-f]{32}}/result", acknowledge_prompt_pose)

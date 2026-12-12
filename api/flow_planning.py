"""HTTP interface for Flow's character settings and visual layer planner."""
import asyncio

from aiohttp import web

from ..nodes.flow import character_prompt, creator_profiles, plan_layers
from ..nodes.shared.request_body import limit_request_body
from ..nodes.unicanvas.constants import _MAX_UPLOAD_BYTES
from ..nodes.unicanvas.draw import DrawCancelled
from ..nodes.unicanvas.progress import interrupt_types


def register_routes(routes):
    @routes.get("/vnccs/flow/profiles")
    async def profiles(_request):
        return web.json_response(await asyncio.to_thread(creator_profiles))

    @routes.post("/vnccs/flow/character")
    async def character(request):
        request = await limit_request_body(request, 256 * 1024)
        if request is None:
            return web.json_response({"error": "Character data is too large."}, status=413)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("Expected character attributes.")
            return web.json_response(await asyncio.to_thread(character_prompt, payload))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @routes.post("/vnccs/flow/plan")
    async def plan(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES * 2)
        if request is None:
            return web.json_response({"error": "Flow image is too large."}, status=413)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("Expected a Flow planning request.")
            return web.json_response(await asyncio.to_thread(plan_layers, payload))
        except (DrawCancelled,) + interrupt_types():
            return web.json_response({"cancelled": True})
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

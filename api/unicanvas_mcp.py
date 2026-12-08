"""Opt-in transport from an MCP client to a live UniCanvas editor."""

import asyncio
import hmac
import json
import secrets
from pathlib import Path
from uuid import uuid4

from aiohttp import WSMsgType, web

from ..nodes.shared.request_body import limit_request_body
from ..nodes.shared.user_config import get_vnccs_user_config_path, write_private_json


_ROOT = "/vnccs/unicanvas/mcp"
_MAX_BYTES = 20 * 1024 * 1024
_TIMEOUT = 90
_NO_STORE = {"Cache-Control": "no-store"}


def _settings_path():
    try:
        from folder_paths import get_system_user_directory
    except ImportError:
        return Path(get_vnccs_user_config_path()).with_name("vnccs_unicanvas_mcp.json")
    return Path(get_system_user_directory("vnccs")) / "unicanvas_mcp.json"


def _save_settings(path, enabled, token):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    write_private_json(str(path), {"enabled": enabled, "token": token})


def _load_settings(path):
    try:
        with path.open(encoding="utf-8") as file:
            settings = json.load(file)
    except FileNotFoundError:
        return False, None
    if (not isinstance(settings, dict) or type(settings.get("enabled")) is not bool
            or (settings.get("token") is not None and not isinstance(settings["token"], str))):
        raise ValueError("Invalid UniCanvas MCP settings.")
    active, token = settings["enabled"], settings.get("token")
    if active and not token:
        token = secrets.token_urlsafe(32)
        _save_settings(path, active, token)
    return active, token


def register_unicanvas_mcp():
    try:
        from server import PromptServer
    except ImportError:
        return
    register_routes(PromptServer.instance.routes)


def register_routes(routes):
    path = _settings_path()
    try:
        active, stored_token = _load_settings(path)
        settings_error = None
    except (OSError, ValueError):
        active, stored_token = False, None
        settings_error = "Unable to read the saved UniCanvas MCP settings."
    settings_lock = asyncio.Lock()
    browsers = {}

    def require_browser(request):
        if request.headers.get("Origin") != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden(text="Open UniCanvas from the ComfyUI page.")

    def current_token():
        return stored_token if active else None

    def require_agent(request):
        token = current_token()
        if not token:
            raise web.HTTPForbidden(text="Enable the MCP server in Settings → VNCCS → UniCanvas.")
        header = request.headers.get("Authorization", "")
        if not hmac.compare_digest(header.encode(), f"Bearer {token}".encode()):
            raise web.HTTPUnauthorized(text="Incorrect UniCanvas MCP token.")

    async def call(browser, message, timeout=_TIMEOUT):
        socket, pending = browser
        if len(pending) >= 32:
            raise web.HTTPServiceUnavailable(text="The UniCanvas editor has too many pending requests.")
        request_id = uuid4().hex
        future = pending[request_id] = asyncio.get_running_loop().create_future()
        try:
            await socket.send_json({"id": request_id, **message})
            return await asyncio.wait_for(future, timeout)
        except TimeoutError as exc:
            raise web.HTTPGatewayTimeout(text="Editor response timed out. Inspect the session before retrying a write.") from exc
        except ConnectionError as exc:
            raise web.HTTPGone(text="The UniCanvas editor disconnected.") from exc
        finally:
            pending.pop(request_id, None)
            if not future.done():
                future.cancel()

    @routes.get(f"{_ROOT}/enabled")
    async def enabled(request):
        return web.json_response({"enabled": bool(current_token())}, headers=_NO_STORE)

    def settings_summary(request):
        if settings_error:
            raise web.HTTPInternalServerError(text=settings_error, headers=_NO_STORE)
        return {"enabled": bool(current_token()), "url": f"{request.scheme}://{request.host}"}

    @routes.get(f"{_ROOT}/settings")
    async def get_settings(request):
        return web.json_response(settings_summary(request), headers=_NO_STORE)

    @routes.post(f"{_ROOT}/settings")
    async def change_settings(request):
        nonlocal active, stored_token
        require_browser(request)
        settings_summary(request)
        bounded = await limit_request_body(request, 1024)
        if bounded is None:
            raise web.HTTPBadRequest(text="Invalid MCP settings request.")
        try:
            body = await bounded.json()
        except (ValueError, TypeError):
            body = None
        if not isinstance(body, dict):
            raise web.HTTPBadRequest(text="Invalid MCP settings request.")

        if body.get("action") == "connection":
            token = current_token()
            if not token:
                raise web.HTTPForbidden(text="Enable the MCP server first.", headers=_NO_STORE)
            return web.json_response({
                "url": f"{request.scheme}://{request.host}{_ROOT}",
                "headers": {"Authorization": f"Bearer {token}"},
            }, headers=_NO_STORE)

        if body.get("action") != "set_enabled" or type(body.get("enabled")) is not bool:
            raise web.HTTPBadRequest(text="Expected the MCP server enabled setting.")
        async with settings_lock:
            enabled_value = body["enabled"]
            next_token = stored_token
            if enabled_value and not next_token:
                next_token = secrets.token_urlsafe(32)
            try:
                await asyncio.to_thread(_save_settings, path, enabled_value, next_token)
            except OSError as exc:
                raise web.HTTPInternalServerError(text="Could not save the UniCanvas MCP settings.", headers=_NO_STORE) from exc
            active, stored_token = enabled_value, next_token
            if not active:
                await asyncio.gather(*(socket.close(code=1008, message=b"MCP disabled") for socket, _ in list(browsers.values())),
                                     return_exceptions=True)
            return web.json_response(settings_summary(request), headers=_NO_STORE)

    @routes.get(f"{_ROOT}/editor")
    async def editor(request):
        require_browser(request)
        if not current_token():
            raise web.HTTPForbidden(text="The MCP server is disabled.")
        if len(browsers) >= 16:
            raise web.HTTPServiceUnavailable(text="Too many connected browser tabs.")
        socket = web.WebSocketResponse(heartbeat=20, max_msg_size=_MAX_BYTES)
        await socket.prepare(request)
        if not current_token():
            await socket.close(code=1008, message=b"MCP disabled")
            return socket
        browser_id = uuid4().hex
        pending = {}
        browsers[browser_id] = (socket, pending)
        try:
            async for message in socket:
                if message.type != WSMsgType.TEXT:
                    continue
                try:
                    data = json.loads(message.data)
                    future = pending.get(data["id"])
                    if future and not future.done():
                        future.set_result(data)
                except (ValueError, KeyError, TypeError):
                    continue
        finally:
            browsers.pop(browser_id, None)
            for future in pending.values():
                if not future.done():
                    future.set_exception(ConnectionError("Editor disconnected."))
        return socket

    async def connected_sessions():
        active = list(browsers.items())
        if not active:
            return {"sessions": []}
        replies = await asyncio.gather(*(call(browser, {"tool": "sessions"}, 3) for _, browser in active),
                                       return_exceptions=True)
        result = []
        for (browser_id, _), reply in zip(active, replies):
            if isinstance(reply, dict):
                for item in reply.get("result", {}).get("sessions", []):
                    result.append({**item, "session_id": f"{browser_id}/{item['id']}"})
        return {"sessions": result}

    @routes.get(f"{_ROOT}/sessions")
    async def sessions(request):
        require_agent(request)
        return web.json_response(await connected_sessions(), headers=_NO_STORE)

    async def editor_command(browser_id, session, tool, arguments):
        browser = browsers.get(browser_id)
        if not browser:
            raise web.HTTPGone(text="The editor session disconnected. List sessions again.")
        reply = await call(browser, {"session": session, "tool": tool, "args": arguments})
        return {key: reply[key] for key in ("result", "error") if key in reply}

    @routes.post(f"{_ROOT}/command")
    async def command(request):
        require_agent(request)
        bounded = await limit_request_body(request, _MAX_BYTES)
        if bounded is None:
            raise web.HTTPRequestEntityTooLarge(max_size=_MAX_BYTES, actual_size=_MAX_BYTES + 1)
        try:
            data = await bounded.json()
            browser_id, session = data["session_id"].split("/", 1)
            tool = data["tool"]
            arguments = data.get("arguments", {})
            if not isinstance(tool, str) or not isinstance(arguments, dict):
                raise ValueError
        except (AttributeError, KeyError, TypeError, ValueError):
            raise web.HTTPBadRequest(text="Expected a session_id, tool and arguments.")
        require_agent(request)
        return web.json_response(await editor_command(browser_id, session, tool, arguments))

    @routes.route("*", _ROOT)
    async def streamable_mcp(request):
        require_agent(request)
        origin = request.headers.get("Origin")
        if origin is not None and origin != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden(text="Origin does not match ComfyUI.")
        try:
            from .unicanvas_mcp_http import handle_mcp_http
            from .unicanvas_mcp_stdio import editor_arguments
        except ImportError as exc:
            raise web.HTTPServiceUnavailable(text="Install the UniCanvas MCP dependency in ComfyUI's Python.") from exc

        async def execute_tool(name, arguments):
            require_agent(request)
            if name == "sessions":
                return await connected_sessions()
            if name == "models":
                from ..nodes.unicanvas.routes import run_mcp_model_action
                return run_mcp_model_action(arguments)
            try:
                browser_id, session = arguments.pop("session_id").split("/", 1)
                prepared = await asyncio.to_thread(editor_arguments, name, arguments)
                require_agent(request)
                reply = await editor_command(browser_id, session, name, prepared)
            except web.HTTPException as exc:
                raise ValueError(exc.text) from exc
            if "error" in reply:
                raise ValueError(reply["error"])
            return reply["result"]

        return await handle_mcp_http(request, execute_tool, _MAX_BYTES)

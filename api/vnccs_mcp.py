"""Opt-in transport from an MCP client to a live VNCCS editor."""

import asyncio
import hmac
import json
import secrets
from pathlib import Path
from time import monotonic
from uuid import uuid4

from aiohttp import WSMsgType, web

from .mcp_tools import ENDPOINT, LEGACY_ENDPOINT, MODES
from ..nodes.shared.request_body import limit_request_body
from ..nodes.shared.user_config import get_vnccs_user_config_path, write_private_json


_MAX_BYTES = 20 * 1024 * 1024
_TIMEOUT = 90
_MAX_BROWSERS = 64
_HTTP_LEASE = 45
_NO_STORE = {"Cache-Control": "no-store"}


class _BrowserConnection:
    def __init__(self, socket=None):
        self.socket = socket
        self.pending = {}
        self.outbox = {}
        self.sessions = []
        self.last_poll = monotonic()

    def receive(self, reply):
        if not isinstance(reply, dict) or not isinstance(reply.get("id"), str):
            return
        future = self.pending.get(reply["id"])
        if future and not future.done() and ("result" in reply or "error" in reply):
            future.set_result(reply)


def _session_snapshot(items):
    if not isinstance(items, list) or len(items) > 128:
        raise web.HTTPBadRequest(text="Invalid VNCCS editor list.")
    result = []
    for item in items:
        if (not isinstance(item, dict) or not isinstance(item.get("id"), str)
                or not item["id"].isascii() or not item["id"].isdigit() or len(item["id"]) > 16
                or not isinstance(item.get("mode"), str) or item["mode"] not in MODES or type(item.get("ready")) is not bool):
            raise web.HTTPBadRequest(text="Invalid VNCCS editor.")
        for key in ("canvas_id", "node_id"):
            value = item.get(key)
            if value is not None and type(value) is not int and (not isinstance(value, str) or len(value) > 128):
                raise web.HTTPBadRequest(text="Invalid VNCCS editor metadata.")
        result.append({key: item.get(key) for key in ("id", "mode", "ready", "canvas_id", "node_id")}
                      | {"foreground": item.get("foreground") is True})
    return result


def _settings_path():
    try:
        from folder_paths import get_system_user_directory
    except ImportError:
        path = Path(get_vnccs_user_config_path()).with_name("vnccs_mcp.json")
        legacy = path.with_name("vnccs_unicanvas_mcp.json")
    else:
        path = Path(get_system_user_directory("vnccs")) / "mcp.json"
        legacy = path.with_name("unicanvas_mcp.json")
    # Existing stdio clients read this same file on every request.
    return legacy if not path.exists() and legacy.exists() else path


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
        raise ValueError("Invalid VNCCS MCP settings.")
    active, token = settings["enabled"], settings.get("token")
    if active and not token:
        token = secrets.token_urlsafe(32)
        _save_settings(path, active, token)
    return active, token


def register_vnccs_mcp():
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
        settings_error = "Unable to read the saved VNCCS MCP settings."
    settings_lock = asyncio.Lock()
    browsers = {}

    def require_browser(request):
        if request.headers.get("Origin") != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden(text="Open the editor from the ComfyUI page.")

    def current_token():
        return stored_token if active else None

    def require_agent(request):
        token = current_token()
        if not token:
            raise web.HTTPForbidden(text="Enable the MCP server in Settings → VNCCS → MCP.")
        header = request.headers.get("Authorization", "")
        if not hmac.compare_digest(header.encode(), f"Bearer {token}".encode()):
            raise web.HTTPUnauthorized(text="Incorrect VNCCS MCP token.")

    def disconnect(browser_id):
        browser = browsers.pop(browser_id, None)
        if browser:
            browser.outbox.clear()
            for future in browser.pending.values():
                if not future.done():
                    future.set_exception(ConnectionError("Editor disconnected."))

    def expire_http_connections():
        cutoff = monotonic() - _HTTP_LEASE
        for browser_id, browser in list(browsers.items()):
            if browser.socket is None and browser.last_poll < cutoff:
                disconnect(browser_id)

    async def call(browser, message, timeout=_TIMEOUT):
        if len(browser.pending) >= 32:
            raise web.HTTPServiceUnavailable(text="The VNCCS editor has too many pending requests.")
        request_id = uuid4().hex
        future = browser.pending[request_id] = asyncio.get_running_loop().create_future()
        try:
            command = {"id": request_id, **message}
            if browser.socket is None:
                browser.outbox[request_id] = command
            else:
                await browser.socket.send_json(command)
            return await asyncio.wait_for(future, timeout)
        except TimeoutError as exc:
            raise web.HTTPGatewayTimeout(text="Editor response timed out. Inspect the session before retrying a write.") from exc
        except ConnectionError as exc:
            raise web.HTTPGone(text="The VNCCS editor disconnected.") from exc
        finally:
            browser.pending.pop(request_id, None)
            browser.outbox.pop(request_id, None)
            if not future.done():
                future.cancel()
            elif not future.cancelled():
                future.exception()

    @routes.get(f"{LEGACY_ENDPOINT}/enabled")
    @routes.get(f"{ENDPOINT}/enabled")
    async def enabled(request):
        return web.json_response({"enabled": bool(current_token()), "http_editor": True}, headers=_NO_STORE)

    def settings_summary(request):
        if settings_error:
            raise web.HTTPInternalServerError(text=settings_error, headers=_NO_STORE)
        return {"enabled": bool(current_token()), "url": f"{request.scheme}://{request.host}"}

    @routes.get(f"{LEGACY_ENDPOINT}/settings")
    @routes.get(f"{ENDPOINT}/settings")
    async def get_settings(request):
        return web.json_response(settings_summary(request), headers=_NO_STORE)

    @routes.post(f"{LEGACY_ENDPOINT}/settings")
    @routes.post(f"{ENDPOINT}/settings")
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
                "url": f"{request.scheme}://{request.host}{ENDPOINT}",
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
                raise web.HTTPInternalServerError(text="Could not save the VNCCS MCP settings.", headers=_NO_STORE) from exc
            active, stored_token = enabled_value, next_token
            if not active:
                sockets = [browser.socket for browser in browsers.values() if browser.socket is not None]
                for browser_id in list(browsers):
                    disconnect(browser_id)
                await asyncio.gather(*(socket.close(code=1008, message=b"MCP disabled") for socket in sockets),
                                     return_exceptions=True)
            return web.json_response(settings_summary(request), headers=_NO_STORE)

    @routes.get(f"{LEGACY_ENDPOINT}/editor")
    @routes.get(f"{ENDPOINT}/editor")
    async def editor(request):
        require_browser(request)
        if not current_token():
            raise web.HTTPForbidden(text="The MCP server is disabled.")
        expire_http_connections()
        if len(browsers) >= _MAX_BROWSERS:
            raise web.HTTPServiceUnavailable(text="Too many connected browser tabs.")
        socket = web.WebSocketResponse(heartbeat=20, max_msg_size=_MAX_BYTES)
        await socket.prepare(request)
        if not current_token() or len(browsers) >= _MAX_BROWSERS:
            await socket.close(code=1008, message=b"MCP unavailable")
            return socket
        browser_id = uuid4().hex
        browser = browsers[browser_id] = _BrowserConnection(socket)
        try:
            async for message in socket:
                if message.type != WSMsgType.TEXT:
                    continue
                try:
                    data = json.loads(message.data)
                except ValueError:
                    continue
                if isinstance(data, dict) and data.get("type") == "ping":
                    await socket.send_json({"type": "pong"})
                else:
                    browser.receive(data)
        finally:
            disconnect(browser_id)
        return socket

    @routes.post(f"{LEGACY_ENDPOINT}/editor/http")
    @routes.post(f"{ENDPOINT}/editor/http")
    async def http_editor(request):
        require_browser(request)
        if not current_token():
            raise web.HTTPForbidden(text="The MCP server is disabled.")
        bounded = await limit_request_body(request, _MAX_BYTES)
        if bounded is None:
            raise web.HTTPRequestEntityTooLarge(max_size=_MAX_BYTES, actual_size=_MAX_BYTES + 1)
        try:
            data = await bounded.json()
        except (ValueError, TypeError) as exc:
            raise web.HTTPBadRequest(text="Expected an editor message.") from exc
        if not current_token():
            raise web.HTTPForbidden(text="The MCP server is disabled.")
        if not isinstance(data, dict) or data.get("action") not in ("poll", "reply", "close"):
            raise web.HTTPBadRequest(text="Expected an editor action.")
        action = data["action"]
        snapshot = _session_snapshot(data.get("sessions")) if action == "poll" else None
        expire_http_connections()
        browser_id = data.get("browser_id")
        if action == "poll" and browser_id is None:
            if len(browsers) >= _MAX_BROWSERS:
                raise web.HTTPServiceUnavailable(text="Too many connected browser tabs.")
            browser_id = uuid4().hex
            browsers[browser_id] = _BrowserConnection()
        browser = browsers.get(browser_id) if isinstance(browser_id, str) else None
        if browser is None or browser.socket is not None:
            raise web.HTTPGone(text="The editor session disconnected.")
        if action == "close":
            disconnect(browser_id)
            return web.Response(status=204, headers=_NO_STORE)
        if action == "reply":
            browser.receive(data.get("reply"))
            return web.Response(status=204, headers=_NO_STORE)
        browser.last_poll = monotonic()
        browser.sessions = snapshot
        queued_id = next(iter(browser.outbox), None)
        return web.json_response({"browser_id": browser_id, "command": browser.outbox.pop(queued_id, None)},
                                 headers=_NO_STORE)

    async def connected_sessions():
        expire_http_connections()
        active = list(browsers.items())
        if not active:
            return {"sessions": []}

        async def discover(browser):
            if browser.socket is None:
                return {"result": {"sessions": browser.sessions}}
            return await call(browser, {"tool": "sessions"}, 3)

        replies = await asyncio.gather(*(discover(browser) for _, browser in active),
                                       return_exceptions=True)
        result = []
        for (browser_id, browser), reply in zip(active, replies):
            if browsers.get(browser_id) is browser and isinstance(reply, dict):
                for item in reply.get("result", {}).get("sessions", []):
                    result.append({**item, "session_id": f"{browser_id}/{item['id']}"})
        result.sort(key=lambda item: (item.get("ready") is True, item.get("foreground") is True), reverse=True)
        return {"sessions": result}

    @routes.get(f"{LEGACY_ENDPOINT}/sessions")
    @routes.get(f"{ENDPOINT}/sessions")
    async def sessions(request):
        require_agent(request)
        return web.json_response(await connected_sessions(), headers=_NO_STORE)

    async def editor_command(browser_id, session, tool, arguments):
        expire_http_connections()
        browser = browsers.get(browser_id)
        if not browser:
            raise web.HTTPGone(text="The editor session disconnected. List sessions again.")
        reply = await call(browser, {"session": session, "tool": tool, "args": arguments})
        return {key: reply[key] for key in ("result", "error") if key in reply}

    @routes.post(f"{LEGACY_ENDPOINT}/command")
    @routes.post(f"{ENDPOINT}/command")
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

    @routes.route("*", LEGACY_ENDPOINT)
    @routes.route("*", ENDPOINT)
    async def streamable_mcp(request):
        require_agent(request)
        origin = request.headers.get("Origin")
        if origin is not None and origin != f"{request.scheme}://{request.host}":
            raise web.HTTPForbidden(text="Origin does not match ComfyUI.")
        try:
            from .vnccs_mcp_http import handle_mcp_http
            from .vnccs_mcp_stdio import COMMANDS, editor_arguments
        except ImportError as exc:
            raise web.HTTPServiceUnavailable(text="Install the VNCCS MCP dependency in ComfyUI's Python.") from exc

        async def execute_tool(name, arguments):
            require_agent(request)
            if name == "sessions":
                return await connected_sessions()
            handler = COMMANDS[name].handler
            if handler:
                return handler(arguments)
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

        return await handle_mcp_http(request, execute_tool, _MAX_BYTES, legacy=request.path == LEGACY_ENDPOINT)

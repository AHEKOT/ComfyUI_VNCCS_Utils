"""Run the MCP SDK's stateless Streamable HTTP transport in ComfyUI's aiohttp app."""

import asyncio
from functools import partial
from ipaddress import ip_address

from aiohttp import web

from .unicanvas_mcp_stdio import build_server, execute

from mcp.server.streamable_http_manager import StreamableHTTPSessionManager


async def handle_mcp_http(request, token, body_limit):
    if request.content_length is not None and request.content_length > body_limit:
        raise web.HTTPRequestEntityTooLarge(max_size=body_limit, actual_size=request.content_length)
    body = bytearray()
    async for chunk in request.content.iter_chunked(65536):
        body.extend(chunk)
        if len(body) > body_limit:
            raise web.HTTPRequestEntityTooLarge(max_size=body_limit, actual_size=len(body))

    # Forward only to this listener, never to the client-supplied Host.
    local = request.transport.get_extra_info("sockname")
    address = ip_address(local[0])
    address = getattr(address, "ipv4_mapped", None) or address
    host = f"[{address}]" if address.version == 6 else str(address)
    base = f"{request.scheme}://{host}:{local[1]}"
    server = build_server(partial(execute, base=base, token=token, http_client=True))
    manager = StreamableHTTPSessionManager(server, stateless=True, json_response=True, max_request_body_size=body_limit)
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": f"{request.version.major}.{request.version.minor}",
        "method": request.method, "scheme": request.scheme, "path": request.path,
        "root_path": "", "query_string": request.rel_url.raw_query_string.encode(),
        "headers": [(name.lower(), value) for name, value in request.raw_headers],
        "client": request.transport.get_extra_info("peername")[:2],
        "server": local[:2],
    }
    delivered = False
    response = {}
    chunks = []

    async def receive():
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}
        await asyncio.Future()

    async def send(message):
        if message["type"] == "http.response.start":
            response.update(message)
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    async with manager.run():
        await manager.handle_request(scope, receive, send)
    headers = {key.decode("latin-1"): value.decode("latin-1") for key, value in response["headers"]}
    headers["Cache-Control"] = "no-store"
    return web.Response(status=response["status"], body=b"".join(chunks), headers=headers)

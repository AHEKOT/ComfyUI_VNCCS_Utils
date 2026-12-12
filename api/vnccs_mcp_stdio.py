"""Stdio server launched with ComfyUI's Python using its generated client configuration."""

import argparse
import asyncio
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable
from urllib.parse import urlsplit

# Windows embedded Python suppresses .pth processing. The SDK's Windows imports
# need the paths and DLL loading setup from pywin32 even when running in stdio mode.
if sys.platform == "win32" and sys.flags.no_site:
    from importlib.metadata import distribution
    from site import addpackage

    pywin32_pth = Path(distribution("pywin32").locate_file("pywin32.pth"))
    addpackage(str(pywin32_pth.parent), pywin32_pth.name, None)

from httpx import AsyncClient
from jsonschema import Draft202012Validator
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import CallToolResult, ImageContent, TextContent, Tool


if __package__:
    from .mcp_tools import ENDPOINT, PROVIDERS
    from .mcp_tools.schema import INDEX, STRING, schema
else:
    # Embedded Python may omit the script directory from sys.path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from mcp_tools import ENDPOINT, PROVIDERS
    from mcp_tools.schema import INDEX, STRING, schema


@dataclass(frozen=True)
class Command:
    name: str
    tool: Tool
    prepare: Callable | None = None
    handler: Callable | None = None


COMMANDS = {}
TOOLS = {}
LEGACY_NAMES = {"vnccs_sessions": "unicanvas_sessions", "vnccs_flow": "unicanvas_flow"}


def declare(tool_name, description, required=(), *, session=True, conditions=None, namespace="vnccs",
            prepare=None, handler=None, **properties):
    name = f"{namespace}_{tool_name}"
    if tool_name in COMMANDS or name in TOOLS:
        raise ValueError(f"Duplicate MCP command: {tool_name}")
    if session:
        properties = {"session_id": STRING, "revision": INDEX, **properties}
        required = ("session_id", *required)
    tool = Tool(name=name, description=description, inputSchema=schema(
        "object", properties=properties, required=list(required), additionalProperties=False,
        **({"allOf": conditions} if conditions else {})))
    COMMANDS[tool_name] = TOOLS[name] = Command(tool_name, tool, prepare, handler)


declare("sessions", "List connected VNCCS editors with their modes and session IDs.", session=False)
for provider in PROVIDERS:
    provider.register(declare)


def editor_arguments(name, args):
    prepare = COMMANDS[name].prepare
    return prepare(name, args) if prepare else args


def loopback_endpoint(base):
    url = urlsplit(base.rstrip("/"))
    if (url.scheme != "http" or url.hostname not in ("localhost", "127.0.0.1", "::1")
            or url.path or url.query or url.fragment or url.username or url.password):
        raise ValueError("The ComfyUI address must be a loopback HTTP origin.")
    return url.geturl() + ENDPOINT


def read_token(settings_path):
    try:
        with settings_path.open(encoding="utf-8") as file:
            settings = json.load(file)
    except FileNotFoundError:
        settings = None
    except (OSError, ValueError) as exc:
        raise ValueError("Could not read the local VNCCS MCP settings.") from exc
    if not isinstance(settings, dict) or settings.get("enabled") is not True:
        raise ValueError("Enable the MCP server in ComfyUI Settings → VNCCS → MCP.")
    token = settings.get("token")
    if not isinstance(token, str) or not token:
        raise ValueError("Reopen the MCP server settings in ComfyUI.")
    return token


async def call_tool(name, arguments, execute_tool):
    try:
        name = next((key for key, alias in LEGACY_NAMES.items() if name == alias), name)
        command = TOOLS.get(name)
        if command is None:
            raise ValueError(f"Unknown VNCCS tool {name}.")
        error = next(Draft202012Validator(command.tool.inputSchema).iter_errors(arguments), None)
        if error:
            raise ValueError(f"Invalid {'.'.join(map(str, error.path)) or 'arguments'}: {error.message[:500]}")
        result = await execute_tool(command.name, dict(arguments))
        if isinstance(result, CallToolResult):
            return result
        image = result.pop("image", None)
        content = [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]
        if image:
            mime, encoded = image.split(";base64,", 1)
            content.append(ImageContent(type="image", mimeType=mime.removeprefix("data:"), data=encoded))
        return CallToolResult(content=content, structuredContent=result)
    except Exception as error:
        return CallToolResult(content=[TextContent(type="text", text=str(error))], isError=True)


def build_server(execute_tool, *, legacy=False):
    server = Server("vnccs", instructions=(
        "List sessions and select the intended editor by mode. Inspect and preview its content "
        "before editing. Use the latest revision for writes."
    ))

    @server.list_tools()
    async def list_tools():
        return [cmd.tool.model_copy(update={"name": LEGACY_NAMES[name]})
                if legacy and name in LEGACY_NAMES else cmd.tool for name, cmd in TOOLS.items()]

    @server.call_tool(validate_input=False)
    async def invoke(name, arguments):
        return await call_tool(name, arguments, execute_tool)

    return server


async def main(base, settings_path, *, legacy=False):
    endpoint = loopback_endpoint(base)

    async def forward_tool(name, arguments):
        headers = {"Authorization": f"Bearer {read_token(settings_path)}"}
        # Supply the SDK with an isolated client so the local token never goes through an environment proxy.
        async with AsyncClient(headers=headers, trust_env=False, max_redirects=0, timeout=95) as client:
            async with streamable_http_client(endpoint, http_client=client, terminate_on_close=False) as streams:
                async with ClientSession(*streams[:2]) as session:
                    await session.initialize()
                    return await session.call_tool(COMMANDS[name].tool.name, arguments)

    server = build_server(forward_tool, legacy=legacy)

    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


def cli(*, legacy=False):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="Local ComfyUI HTTP address")
    parser.add_argument("--settings", required=True, type=Path, help="Private VNCCS MCP settings file")
    options = parser.parse_args()
    asyncio.run(main(options.url, options.settings, legacy=legacy))


if __name__ == "__main__":
    cli()

"""Stdio server launched with ComfyUI's Python using its generated client configuration."""

import argparse
import asyncio
import base64
import json
import sys
from ipaddress import ip_address
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

# Windows embedded Python suppresses .pth processing. The SDK's Windows imports
# need the paths and DLL loading setup from pywin32 even when running in stdio mode.
if sys.platform == "win32" and sys.flags.no_site:
    from importlib.metadata import distribution
    from site import addpackage

    pywin32_pth = Path(distribution("pywin32").locate_file("pywin32.pth"))
    addpackage(str(pywin32_pth.parent), pywin32_pth.name, None)

from jsonschema import Draft202012Validator
from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import CallToolResult, ImageContent, TextContent, Tool


ROOT = "/vnccs/unicanvas"
MAX_FILE = 12 * 1024 * 1024
MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
        ".psd": "image/vnd.adobe.photoshop"}
TOOLS = {}


def schema(kind, **keywords):
    return {"type": kind, **keywords}


def choice(*values):
    return schema("string", enum=values)


STRING = schema("string", minLength=1, maxLength=4096)
NUMBER = schema("number", minimum=-65536, maximum=65536)
INDEX = schema("integer", minimum=0)
BOOLEAN = schema("boolean")
POINT = schema("object", properties={"x": NUMBER, "y": NUMBER}, required=["x", "y"], additionalProperties=False)
BOX = schema("object", properties={**POINT["properties"], "width": NUMBER, "height": NUMBER},
             required=["x", "y", "width", "height"], additionalProperties=False)
DATA_URL = schema("string", maxLength=16 * 1024 * 1024 + 64)
IMAGE = schema("object", properties={"path": STRING, "layer_id": STRING, "name": STRING, "data_url": DATA_URL},
               oneOf=[{"required": ["path"]}, {"required": ["layer_id"]}, {"required": ["name", "data_url"]}],
               additionalProperties=False)


def declare(tool_name, description, required=(), *, session=True, **properties):
    if session:
        properties = {"session_id": STRING, "revision": INDEX, **properties}
        required = ("session_id", *required)
    name = f"unicanvas_{tool_name}"
    TOOLS[name] = Tool(name=name, description=description, inputSchema=schema(
        "object", properties=properties, required=list(required), additionalProperties=False))


declare("sessions", "List open UniCanvas editors (standalone or graph node) and their session IDs.", session=False)
declare("inspect", "Get canvas revision, world-coordinate bounds, layers, staging candidates, SAM, and job state. Pass this revision to guard subsequent edits.")
declare("preview", "Return a visual preview and its world-coordinate mapping. staging_id comes from inspect. Region can override bbox, layer, mask, and SAM preview bounds.",
        target=choice("bbox", "composite", "layer", "mask", "sam", "staging", "viewport", "reference"), region=BOX,
        layer_id=STRING, staging_id=STRING, reference_index=INDEX, max_side=schema("integer", minimum=64, maximum=1536))
declare("document", "List, save, create, open, rename, or delete a durable canvas. Open/create will require discard_staging if candidates exist.",
        ("action",), action=choice("list", "save", "create", "open", "rename", "delete"),
        canvas_id=STRING, name=STRING, discard_staging=BOOLEAN, confirm=BOOLEAN)
declare("layer", "Create, select, change, reorder, duplicate, move, rasterize, delete, or flatten canvas layers. dx/dy are world pixels.",
        ("action",),
        action=choice("add", "select", "update", "reorder", "duplicate", "move", "delete", "flatten", "rasterize"),
        layer_id=STRING, layer_type=choice("raster", "mask", "pose"), name=STRING, visible=BOOLEAN, locked=BOOLEAN,
        opacity=schema("number", minimum=0, maximum=1), blend_mode=STRING, target_id=STRING,
        placement=choice("before", "after"), dx=NUMBER, dy=NUMBER, confirm=BOOLEAN)
declare("paint", "Apply one undoable brush stroke, eraser stroke, shape, or lasso. Points are world pixels from preview. A shape uses two corners, a lasso at least three points.",
        ("tool", "points"), tool=choice("brush", "eraser", "shape", "lasso"), layer_id=STRING,
        points=schema("array", items=POINT, minItems=1, maxItems=512), color=schema("string", pattern="^#[0-9a-fA-F]{6}$"),
        size=schema("number", minimum=1, maximum=220), opacity=schema("number", minimum=0, maximum=1),
        hardness=schema("number", minimum=0, maximum=1), shape=choice("square", "circle", "triangle"), subtract=BOOLEAN)
declare("transform", "Edit a draft or apply it. Use a four-corner quad in world pixels (top-left clockwise) for scale, skew, distortion or perspective, and a row-major 4x4 mesh for warp.",
        ("action",), action=choice("update", "apply", "cancel", "flip-h", "flip-v", "rotate-cw", "rotate-ccw", "rotate-180", "reset"),
        layer_id=STRING, quad=schema("array", items=POINT, minItems=4, maxItems=4),
        mesh=schema("array", items=POINT, minItems=16, maxItems=16),
        crop=schema("object", properties={name: schema("number", minimum=0, maximum=8192) for name in ("left", "top", "right", "bottom")},
                    additionalProperties=False),
        rotate=NUMBER, tilt_x=NUMBER, tilt_y=NUMBER, commit=BOOLEAN)
declare("sam", "Set positive/negative points on an image layer, segment, inspect the mask with preview(target=sam), and apply as a generation mask or cut the source layer. SAM uses world coordinates.",
        ("action",), action=choice("points", "segment", "apply", "to_mask", "clear", "invert", "undo_point", "redo_point"),
        layer_id=STRING, model=choice("sam3", "sam2_large"), points=schema("array", maxItems=128, items=schema(
            "object", properties={**POINT["properties"], "label": schema("integer", enum=[0, 1])},
            required=["x", "y", "label"], additionalProperties=False)))
declare("view", "Set generation bounds, fit the viewport, pan in screen pixels, zoom, or edit the panorama camera in degrees.",
        ("action",), action=choice("bbox", "fit", "pan", "zoom", "camera", "reset_camera", "snap"),
        bbox=BOX, x=NUMBER, y=NUMBER, scale=schema("number", exclusiveMinimum=0),
        yaw=NUMBER, pitch=NUMBER, roll=NUMBER, fov=NUMBER, snap=BOOLEAN)
declare("history", "Undo or redo one native UniCanvas edit.", ("action",), action=choice("undo", "redo"))
declare("import", "Import an image or PSD. Provide a path on the ComfyUI host, or name and data_url. Set panorama=true for a base equirectangular image.",
        path=STRING, name=STRING, data_url=DATA_URL, panorama=BOOLEAN)
declare("export", "Save a layer or composite PNG in ComfyUI output, or export PSD through browser downloads.",
        ("format",), format=choice("png", "psd"), layer_id=STRING)
declare("enhance_layer", "Remove a layer background, match its colors to the layers below, or auto-name it with UniCanvas.",
        ("action", "layer_id"), action=choice("remove_bg", "color_match", "auto_name"), layer_id=STRING,
        prompt=STRING, method=STRING, strength=schema("number", minimum=0, maximum=10))
declare("pose", "Open the live pose editor, generate a pose from a text prompt with PoseScript, inspect the rig, set a joint rotation or character reference, or manage pose history and edits.",
        ("action",), action=choice("open", "inspect", "prompt", "joint", "character", "undo", "redo", "save", "cancel"),
        layer_id=STRING, joint=STRING, rotation=schema("array", items=NUMBER, minItems=3, maxItems=3),
        reference=IMAGE, prompt=schema("string", minLength=1, maxLength=2000))
declare("generation", "Start the native Generate operation, report progress, stop it, or select/accept/discard a staged result. Accept clears the other candidates. Set use_uploaded_references on start to use Edit uploads in place of linked VNCSS Config reference inputs for this run.",
        ("action",), action=choice("start", "status", "stop", "select", "accept", "discard", "visibility"),
        staging_id=STRING, job_id=STRING, use_uploaded_references=BOOLEAN)
declare("models", "Get installed models, loaders, samplers and model capabilities, registered presets and their settings, dependency availability, or download progress. Installation uses registered assets only.",
        ("action",), session=False, action=choice("assets", "presets", "dependencies", "status", "install_preset", "install_dependencies",
                                                "qwen_turbo_status", "install_qwen_turbo"),
        generation_mode=STRING, preset_id=STRING, model_loader=STRING, model_name=STRING, clip_name=STRING,
        vae_name=STRING, kind=choice("assets", "turbo"), download_keys=schema("array", items=STRING, maxItems=50))
declare("settings", "Read or update the editor's model and generation settings. Read returns writable keys and defaults for the active family. Select a preset by preset_id, or set generation_mode, model_loader and asset names for a custom model.",
        ("action",), action=choice("get", "update", "select_preset", "turbo", "refresh_models", "enhance_prompt"),
        preset_id=STRING, settings=schema("object", maxProperties=60))
declare("edit_references", "Manage ordered references for the active Edit model. Supply image paths on the ComfyUI host, name and data_url, or raster layer IDs. set replaces the list. Slot indices start at 0.",
        ("action",), action=choice("get", "set", "append", "clear", "remove", "move"),
        images=schema("array", items=IMAGE, maxItems=4), index=INDEX, to_index=INDEX, use_layers_as_reference=BOOLEAN)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def http(base, token, path, payload=None, *, internal=False):
    base = base.rstrip("/")
    url = urlsplit(base)
    if internal:
        ip_address(url.hostname)
    if (url.scheme not in (("http", "https") if internal else ("http",))
            or (not internal and url.hostname not in ("localhost", "127.0.0.1", "::1"))
            or url.path or url.query or url.fragment or url.username or url.password):
        raise ValueError("The ComfyUI address must be a loopback HTTP origin.")
    body = None if payload is None else json.dumps(payload, allow_nan=False).encode()
    request = Request(base + ROOT + path, body, {"Authorization": f"Bearer {token}",
                                                  "Content-Type": "application/json"})
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=95) as response:
            return json.load(response)
    except HTTPError as error:
        message = error.read(4096).decode(errors="replace")
        if error.code == 404 and path.startswith("/mcp/"):
            message = "Check the ComfyUI address and whether this version includes the UniCanvas MCP bridge."
        raise ValueError(f"ComfyUI HTTP {error.code}: {message}") from error


def local_image(path, *, allow_psd=False):
    source = Path(path).expanduser()
    mime = MIME.get(source.suffix.lower())
    if not mime or (not allow_psd and mime == MIME[".psd"]):
        raise ValueError("Use a local PNG, JPEG or WebP image" + (", or a PSD file." if allow_psd else "."))
    if not source.is_file() or source.stat().st_size > MAX_FILE:
        raise ValueError("The source must be a regular local file up to 12 MiB.")
    with source.open("rb") as stream:
        data = stream.read(MAX_FILE + 1)
    if not data or len(data) > MAX_FILE:
        raise ValueError("The source must be non-empty and at most 12 MiB.")
    signatures = {"image/png": b"\x89PNG\r\n\x1a\n", "image/jpeg": b"\xff\xd8\xff",
                  "image/webp": b"RIFF", MIME[".psd"]: b"8BPS"}
    if not data.startswith(signatures[mime]) or (mime == "image/webp" and data[8:12] != b"WEBP"):
        raise ValueError("The source file does not match its image format.")
    return {"name": source.name, "data_url": f"data:{mime};base64," + base64.b64encode(data).decode()}


def resolve_image(image, *, allow_psd=False):
    if "path" in image:
        return local_image(image["path"], allow_psd=allow_psd)
    if image.get("data_url") and image.get("name"):
        return {"name": Path(image["name"]).name, "data_url": image["data_url"]}
    if not allow_psd and image.get("layer_id"):
        return {"layer_id": image["layer_id"]}
    raise ValueError("Supply an image path or a name with its data URL.")


def models(args, request):
    request("/mcp/sessions")  # Authenticate the opted-in bridge before using model routes.
    action = args["action"]
    if action == "qwen_turbo_status":
        return request("/qwen21_turbo")
    if action == "install_qwen_turbo":
        return request("/qwen21_turbo", {})
    for key in ("assets", "presets", "status"):
        if action == key:
            return request({"assets": "/assets", "presets": "/presets", "status": "/presets/status"}[key])
    dependency_keys = ("generation_mode", "preset_id", "model_loader", "model_name", "clip_name", "vae_name")
    selection = {key: args[key] for key in dependency_keys if key in args}
    if action == "dependencies":
        if "generation_mode" not in selection:
            raise ValueError("generation_mode is required for a dependency check.")
        return request("/dependencies?" + urlencode(selection))
    if action == "install_dependencies":
        if "generation_mode" not in selection:
            raise ValueError("generation_mode is required for dependency installation.")
        return request("/dependencies/download", {**selection, "download_keys": args.get("download_keys", [])})
    if "preset_id" not in selection:
        raise ValueError("preset_id is required for preset installation.")
    return request("/presets/download", {"preset_id": selection["preset_id"], "kind": args.get("kind", "assets")})


def read_token(settings_path):
    try:
        with settings_path.open(encoding="utf-8") as file:
            settings = json.load(file)
    except FileNotFoundError:
        settings = None
    except (OSError, ValueError) as exc:
        raise ValueError("Could not read the local UniCanvas MCP settings.") from exc
    if not isinstance(settings, dict) or settings.get("enabled") is not True:
        raise ValueError("Enable the MCP server in ComfyUI Settings → VNCCS → UniCanvas.")
    token = settings.get("token")
    if not isinstance(token, str) or not token:
        raise ValueError("Reopen the MCP server settings in ComfyUI.")
    return token


def execute(name, args, base, token, *, http_client=False):
    def request(path, payload=None):
        return http(base, token, path, payload, internal=http_client)

    if name == "sessions":
        return request("/mcp/sessions")
    if name == "models":
        return models(args, request)
    session = args.pop("session_id")
    if name == "import":
        source = {key: args.pop(key) for key in ("path", "name", "data_url") if key in args}
        args["image"] = resolve_image(source, allow_psd=True)
    elif name == "edit_references" and "images" in args:
        args["images"] = [resolve_image(image) for image in args["images"]]
    elif name == "pose" and "reference" in args:
        args["reference"] = resolve_image(args["reference"])
    value = request("/mcp/command", {"session_id": session, "tool": name, "arguments": args})
    if "error" in value:
        raise ValueError(value["error"])
    return value["result"]


async def call_tool(name, arguments, execute_tool):
    try:
        tool = TOOLS.get(name)
        if tool is None:
            raise ValueError(f"Unknown UniCanvas tool {name}.")
        error = next(Draft202012Validator(tool.inputSchema).iter_errors(arguments), None)
        if error:
            raise ValueError(f"Invalid {'.'.join(map(str, error.path)) or 'arguments'}: {error.message[:500]}")
        result = await asyncio.to_thread(execute_tool, name.removeprefix("unicanvas_"), dict(arguments))
        image = result.pop("image", None)
        content = [TextContent(type="text", text=json.dumps(result, ensure_ascii=False))]
        if image:
            mime, encoded = image.split(";base64,", 1)
            content.append(ImageContent(type="image", mimeType=mime.removeprefix("data:"), data=encoded))
        return CallToolResult(content=content, structuredContent=result)
    except Exception as error:
        return CallToolResult(content=[TextContent(type="text", text=str(error))], isError=True)


def build_server(execute_tool):
    server = Server("unicanvas", instructions=(
        "List sessions, inspect an editor and preview its content before editing. "
        "Use the editor's world pixel coordinates and pass its latest revision for writes. "
        "Edit-model reference uploads have their own tool. Generation returns staged results until accepted."
    ))

    @server.list_tools()
    async def list_tools():
        return list(TOOLS.values())

    @server.call_tool(validate_input=False)
    async def invoke(name, arguments):
        return await call_tool(name, arguments, execute_tool)

    return server


async def main(base, settings_path):
    server = build_server(lambda name, args: execute(name, args, base, read_token(settings_path)))

    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="Local ComfyUI HTTP address")
    parser.add_argument("--settings", required=True, type=Path, help="Private UniCanvas MCP settings file")
    options = parser.parse_args()
    asyncio.run(main(options.url, options.settings))

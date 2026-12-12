"""Stdio server launched with ComfyUI's Python using its generated client configuration."""

import argparse
import asyncio
import base64
import json
import sys
from pathlib import Path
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


ENDPOINT = "/vnccs/unicanvas/mcp"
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


def declare(tool_name, description, required=(), *, session=True, conditions=None, **properties):
    if session:
        properties = {"session_id": STRING, "revision": INDEX, **properties}
        required = ("session_id", *required)
    name = f"unicanvas_{tool_name}"
    TOOLS[name] = Tool(name=name, description=description, inputSchema=schema(
        "object", properties=properties, required=list(required), additionalProperties=False,
        **({"allOf": conditions} if conditions else {})))


declare("sessions", "List open UniCanvas editors and VNCCS Flow nodes (mode flow) with session IDs.", session=False)
declare("flow", "Control a VNCCS Flow session. Inspect for revision, progress, refs and plans. Preview by stage, "
        "parent index (detail) and layer index. Analyze creates a local plan. Generate one body or detail parent "
        "with an explicit ordered plan including background last, or its reviewed local plan. Body requires a "
        "head guide. Mutations require revision. Poll inspect until idle. Export downloads the PSD in the editor.",
        ("action",), action=choice("inspect", "preview", "analyze", "generate", "stop", "export"),
        stage=choice("full", "head", "body", "detail", "result"), parent=INDEX, index=INDEX,
        model=choice("standard", "turbo", "turbo_v2"), max_side=schema("integer", minimum=64, maximum=2048),
        layers=schema("array", minItems=2, maxItems=16, items=schema("object", additionalProperties=False,
            required=["name", "description", "role"], properties={
                "name": schema("string", minLength=1, maxLength=160),
                "description": schema("string", minLength=1, maxLength=1024),
                "role": choice("part", "head", "discard", "background"),
                "split": schema("string", minLength=1, maxLength=100)})))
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
declare("decompose_layers", "Decompose a raster layer with Ming Image. Before start, use preview(target=layer) and pass its revision. Ask the user for the layer count when absent. Analyze the image yourself and send exactly that many named English descriptions, front to back. For each manually specified layer preserve the user's instruction and add only visible details about that content. Use job_id for status or stop. On success the layers are added automatically, and status returns their IDs. When selection_required is returned, ask the user to choose a variant for each listed role and pass those choices to start. If the selected weights are missing, install that pair via models(install_decompose).",
        ("action",), conditions=[
            {"if": {"properties": {"action": {"const": "start"}}}, "then": {"required": ["revision", "layer_id", "layer_count", "layers"]}},
            {"if": {"properties": {"action": {"enum": ["status", "stop"]}}}, "then": {"required": ["job_id"]}},
        ], action=choice("start", "status", "stop"), layer_id=STRING, job_id=STRING,
        layer_count=schema("integer", minimum=1, maximum=16), model=choice("int8_convrot", "bf16"),
        encoder=choice("w4a8", "int8_convrot", "bf16"), layers=schema("array", minItems=1, maxItems=16,
            items=schema("object", properties={"name": schema("string", minLength=1, maxLength=160),
                                              "description": schema("string", minLength=1, maxLength=1024)},
                         required=["name", "description"], additionalProperties=False)))
declare("models", "Get installed models, loaders, samplers and model capabilities, registered presets and their settings, dependency availability, or download progress. Installation uses registered assets only.",
        ("action",), session=False, conditions=[
            {"if": {"properties": {"action": {"const": "install_decompose"}}}, "then": {"required": ["model", "encoder"]}},
        ], action=choice("assets", "presets", "dependencies", "status", "install_preset", "install_dependencies",
                                                "qwen_turbo_status", "install_qwen_turbo", "decompose_assets", "install_decompose"),
        generation_mode=STRING, preset_id=STRING, model_loader=STRING, model_name=STRING, clip_name=STRING,
        model=choice("int8_convrot", "bf16"), encoder=choice("w4a8", "int8_convrot", "bf16"),
        vae_name=STRING, kind=choice("assets", "turbo"), download_keys=schema("array", items=STRING, maxItems=50))
declare("settings", "Read or update the editor's model and generation settings. Read returns writable keys and defaults for the active family. Select a preset by preset_id, or set generation_mode, model_loader and asset names for a custom model.",
        ("action",), action=choice("get", "update", "select_preset", "turbo", "refresh_models", "enhance_prompt"),
        preset_id=STRING, settings=schema("object", maxProperties=60))
declare("edit_references", "Manage ordered references for the active Edit model. Supply image paths on the ComfyUI host, name and data_url, or raster layer IDs. set replaces the list. Slot indices start at 0.",
        ("action",), action=choice("get", "set", "append", "clear", "remove", "move"),
        images=schema("array", items=IMAGE, maxItems=4), index=INDEX, to_index=INDEX, use_layers_as_reference=BOOLEAN)


def loopback_endpoint(base):
    url = urlsplit(base.rstrip("/"))
    if (url.scheme != "http" or url.hostname not in ("localhost", "127.0.0.1", "::1")
            or url.path or url.query or url.fragment or url.username or url.password):
        raise ValueError("The ComfyUI address must be a loopback HTTP origin.")
    return url.geturl() + ENDPOINT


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


def editor_arguments(name, args):
    if name == "import":
        source = {key: args.pop(key) for key in ("path", "name", "data_url") if key in args}
        args["image"] = resolve_image(source, allow_psd=True)
    elif name == "edit_references" and "images" in args:
        args["images"] = [resolve_image(image) for image in args["images"]]
    elif name == "pose" and "reference" in args:
        args["reference"] = resolve_image(args["reference"])
    return args


async def call_tool(name, arguments, execute_tool):
    try:
        tool = TOOLS.get(name)
        if tool is None:
            raise ValueError(f"Unknown UniCanvas tool {name}.")
        error = next(Draft202012Validator(tool.inputSchema).iter_errors(arguments), None)
        if error:
            raise ValueError(f"Invalid {'.'.join(map(str, error.path)) or 'arguments'}: {error.message[:500]}")
        result = await execute_tool(name.removeprefix("unicanvas_"), dict(arguments))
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
    endpoint = loopback_endpoint(base)

    async def forward_tool(name, arguments):
        headers = {"Authorization": f"Bearer {read_token(settings_path)}"}
        # Supply the SDK with an isolated client so the local token never goes through an environment proxy.
        async with AsyncClient(headers=headers, trust_env=False, max_redirects=0, timeout=95) as client:
            async with streamable_http_client(endpoint, http_client=client, terminate_on_close=False) as streams:
                async with ClientSession(*streams[:2]) as session:
                    await session.initialize()
                    return await session.call_tool(f"unicanvas_{name}", arguments)

    server = build_server(forward_tool)

    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="Local ComfyUI HTTP address")
    parser.add_argument("--settings", required=True, type=Path, help="Private UniCanvas MCP settings file")
    options = parser.parse_args()
    asyncio.run(main(options.url, options.settings))

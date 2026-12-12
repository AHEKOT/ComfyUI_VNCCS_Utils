"""aiohttp routes that expose the UniCanvas backend to the frontend widget."""

from __future__ import annotations

import asyncio
import logging
import os
import traceback
import threading
import time
from typing import Any

from ..shared.request_body import limit_request_body
from .assets import _get_checkpoint_names, _get_unicanvas_assets
from .color_match import _run_unicanvas_color_match
from .constants import _MAX_UPLOAD_BYTES
from .debug import debug_enabled, debug_event, set_unicanvas_debug
from .decompose import model_action as decompose_model_action, run_decomposition
from .describe_layers import _run_unicanvas_describe_layers
from .draw import DrawCancelled, _run_unicanvas_draw, interrupt_draw
from .enhance import _run_unicanvas_enhance_prompt, load_default_prompts
from .models.qwen_image21 import (
    _QWEN21_TURBO_LORA_DOWNLOAD,
    QWEN21_TURBO_LORA_NAME,
    resolve_qwen21_turbo_lora,
)
from .paths import _get_full_path_agnostic
from .presets import (
    _PRESET_DOWNLOAD_STATUS,
    _enqueue_preset_download,
    _get_unicanvas_presets,
    _get_unicanvas_dependencies,
    _download_unicanvas_dependencies,
    _unicanvas_find_preset_asset,
    _unicanvas_load_preset_registry,
)
from .progress import _get_draw_progress, _get_draw_result, _set_draw_progress, interrupt_types
from .remove_bg import _run_unicanvas_remove_bg
from .save_output import _run_unicanvas_save_output
from .user_prefs import load_model_memory, remember_model_choice
from .segment import _run_unicanvas_segment


_DRAW_LOCK = asyncio.Lock()


def _run_draw_cancellable(payload: dict[str, Any]) -> dict[str, Any]:
    """The draw in its worker thread; a Stop ends it as {"cancelled": true}, never as an exception."""
    try:
        return _run_unicanvas_draw(payload)
    except (DrawCancelled,) + interrupt_types():
        return {"cancelled": True}
_UNICANVAS_LAYER_ROUTES_REGISTERED = False


def _start_preset_download(preset_id: str, kind: str):
    if kind == "turbo":
        key, asset = _unicanvas_find_preset_asset(preset_id, "turbo")
        _enqueue_preset_download(key, asset)
        return {"status": "queued", "queued": [key]}
    registry = _unicanvas_load_preset_registry()
    for preset in registry.get("presets", []):
        if not isinstance(preset, dict) or str(preset.get("id") or "") != preset_id:
            continue
        queued = []
        for index, asset in enumerate(preset.get("assets") or []):
            if isinstance(asset, dict):
                key = f"{preset_id}:asset:{index}"
                _enqueue_preset_download(key, asset)
                queued.append(key)
        return {"status": "queued", "queued": queued}
    raise ValueError(f"Preset '{preset_id}' not found")


def _qwen_turbo_status():
    import folder_paths

    status = dict(_QWEN21_TURBO_LORA_DOWNLOAD)
    installed = bool(_get_full_path_agnostic(folder_paths, "loras", QWEN21_TURBO_LORA_NAME))
    if installed and status.get("status") != "downloading":
        status = {"status": "success", "progress": 1.0, "message": "Installed"}
    return {"lora_name": QWEN21_TURBO_LORA_NAME, **status}


def _start_qwen_turbo_download():
    if _QWEN21_TURBO_LORA_DOWNLOAD.get("status") != "downloading":
        _QWEN21_TURBO_LORA_DOWNLOAD.update({"status": "queued", "progress": 0.0, "message": "Queued"})

        def download():
            try:
                resolve_qwen21_turbo_lora()
            except Exception:
                pass  # The download status carries the failure message.

        threading.Thread(target=download, daemon=True).start()
    return {"queued": True, "lora_name": QWEN21_TURBO_LORA_NAME}


def run_mcp_model_action(args):
    action = args["action"]
    if action in {"decompose_assets", "install_decompose"}:
        return decompose_model_action(args)
    if action == "assets":
        return _get_unicanvas_assets()
    if action == "presets":
        return _get_unicanvas_presets()
    if action == "status":
        return dict(_PRESET_DOWNLOAD_STATUS)
    if action == "qwen_turbo_status":
        return _qwen_turbo_status()
    if action == "install_qwen_turbo":
        return _start_qwen_turbo_download()
    if action in {"dependencies", "install_dependencies"}:
        if "generation_mode" not in args:
            raise ValueError("generation_mode is required for dependency operations.")
        keys = ("generation_mode", "preset_id", "clip_name", "vae_name", "model_loader", "model_name")
        selection = {key: args[key] for key in keys if key in args}
        if action == "dependencies":
            return _get_unicanvas_dependencies(**selection)
        return {"queued": _download_unicanvas_dependencies({**selection, "download_keys": args.get("download_keys", [])})}
    if action == "install_preset" and "preset_id" in args:
        return _start_preset_download(args["preset_id"], args.get("kind", "assets"))
    raise ValueError("preset_id is required for preset installation.")


def _payload_summary(payload: Any) -> dict[str, Any]:
    """Payload shape for debug logs: data URLs become their length, never their content."""
    if not isinstance(payload, dict):
        return {"type": type(payload).__name__}
    summary: dict[str, Any] = {}
    for key, value in payload.items():
        if isinstance(value, str) and value.startswith("data:"):
            summary[key] = f"<data url {len(value)} chars>"
        elif isinstance(value, list):
            summary[key] = f"<list {len(value)}>"
        elif isinstance(value, dict):
            summary[key] = _payload_summary(value)
        else:
            summary[key] = value
    return summary


async def _run_logged(topic: str, worker, payload: dict[str, Any]) -> dict[str, Any]:
    """Runs ``worker(payload)`` off the event loop; in debug mode logs the request and timing."""
    started = time.perf_counter()
    if debug_enabled():
        debug_event(topic, "request", _payload_summary(payload))
    try:
        result = await asyncio.to_thread(worker, payload)
    except Exception as exc:
        if debug_enabled():
            debug_event(topic, "failed", {"seconds": round(time.perf_counter() - started, 3), "error": str(exc) or type(exc).__name__})
        raise
    if debug_enabled():
        debug_event(topic, "done", {"seconds": round(time.perf_counter() - started, 3), "result": _payload_summary(result)})
    return result


def register_unicanvas_routes() -> None:
    try:
        from aiohttp import web
        from server import PromptServer
    except Exception:
        return

    @PromptServer.instance.routes.get("/vnccs/unicanvas/checkpoints")
    async def vnccs_unicanvas_checkpoints(_request):
        try:
            return web.json_response({"checkpoints": _get_checkpoint_names()})
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/loras")
    async def vnccs_unicanvas_loras(_request):
        try:
            import folder_paths

            return web.json_response({"loras": sorted(folder_paths.get_filename_list("loras"))})
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/assets")
    async def vnccs_unicanvas_assets(_request):
        try:
            return web.json_response(_get_unicanvas_assets())
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/presets")
    async def vnccs_unicanvas_presets(_request):
        try:
            return web.json_response(_get_unicanvas_presets())
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/presets/status")
    async def vnccs_unicanvas_presets_status(_request):
        return web.json_response(dict(_PRESET_DOWNLOAD_STATUS))

    @PromptServer.instance.routes.get("/vnccs/unicanvas/dependencies")
    async def vnccs_unicanvas_dependencies(request):
        try:
            return web.json_response(_get_unicanvas_dependencies(
                request.query.get("generation_mode", ""), request.query.get("preset_id", ""),
                request.query.get("clip_name", ""), request.query.get("vae_name", ""),
                request.query.get("model_loader", ""), request.query.get("model_name", "")))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/dependencies/download")
    async def vnccs_unicanvas_dependencies_download(request):
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("Dependency download must be an object")
            queued = _download_unicanvas_dependencies(payload)
            return web.json_response({"queued": queued})
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/presets/download")
    async def vnccs_unicanvas_presets_download(request):
        try:
            payload = await request.json()
            preset_id = str(payload.get("preset_id") or "")
            kind = str(payload.get("kind") or "assets")
            return web.json_response(_start_preset_download(preset_id, kind))
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/draw")
    async def vnccs_unicanvas_draw(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES * 2 + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "UniCanvas draw payload is too large"}, status=413)
        payload: dict[str, Any] = {}
        try:
            body = await request.json()
            if not isinstance(body, dict):
                raise ValueError("UniCanvas draw request must be an object")
            payload = body
            async with _DRAW_LOCK:
                result = await asyncio.to_thread(_run_draw_cancellable, payload)
            return web.json_response(result)
        except Exception as exc:
            import traceback

            traceback.print_exc()
            draw_id = str(payload.get("debug_id") or "unknown")
            _set_draw_progress(draw_id, "error", 1.0, 0, 0, str(exc))
            return web.json_response({"error": str(exc)}, status=400 if isinstance(exc, ValueError) else 500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/decompose/assets")
    async def vnccs_unicanvas_decompose_assets(request):
        try:
            return web.json_response(decompose_model_action({
                "action": "decompose_assets", "tachie": request.query.get("tachie", ""),
            }))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/decompose/install")
    async def vnccs_unicanvas_decompose_install(request):
        request = await limit_request_body(request, 4096)
        if request is None:
            return web.json_response({"error": "Model selection is too large."}, status=413)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("Expected a model selection object.")
            return web.json_response(decompose_model_action({**payload, "action": "install_decompose"}))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/decompose")
    async def vnccs_unicanvas_decompose(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES * 2 + 64 * 1024)
        if request is None:
            return web.json_response({"error": "Decomposition payload is too large."}, status=413)
        draw_id = None
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("Expected a decomposition request object.")
            candidate = payload.get("debug_id")
            if isinstance(candidate, str) and 0 < len(candidate) <= 256:
                draw_id = candidate
            async with _DRAW_LOCK:
                return web.json_response(await asyncio.to_thread(run_decomposition, payload))
        except (DrawCancelled,) + interrupt_types():
            if draw_id:
                _set_draw_progress(draw_id, "cancelled", 1.0, message="Decomposition stopped")
            return web.json_response({"cancelled": True})
        except Exception as exc:
            if draw_id:
                _set_draw_progress(draw_id, "error", 1.0, message=str(exc))
            return web.json_response({"error": str(exc)}, status=400 if isinstance(exc, ValueError) else 500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/interrupt")
    async def vnccs_unicanvas_interrupt(request):
        request = await limit_request_body(request, 64 * 1024)
        if request is None:
            return web.json_response({"error": "Interrupt payload is too large"}, status=413)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("Interrupt request must be an object")
            draw_id = payload.get("draw_id")
            if not isinstance(draw_id, str) or not draw_id or len(draw_id) > 256:
                raise ValueError("draw_id must be a non-empty string of at most 256 characters")
            return web.json_response({"interrupted": interrupt_draw(draw_id)})
        except (ValueError, TypeError) as exc:
            return web.json_response({"error": str(exc)}, status=400)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/segment")
    async def vnccs_unicanvas_segment(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "UniCanvas SAM payload is too large"}, status=413)
        try:
            payload = await request.json()
            result = await _run_logged("segment", _run_unicanvas_segment, payload)
            return web.json_response(result)
        except Exception as exc:
            import traceback

            traceback.print_exc()
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/progress/{draw_id}")
    async def vnccs_unicanvas_progress(request):
        return web.json_response(_get_draw_progress(str(request.match_info.get("draw_id") or "")))

    @PromptServer.instance.routes.get("/vnccs/unicanvas/result/{draw_id}")
    async def vnccs_unicanvas_result(request):
        return web.json_response(_get_draw_result(str(request.match_info.get("draw_id") or "")))

    @PromptServer.instance.routes.get("/vnccs/unicanvas/model_memory")
    async def vnccs_unicanvas_model_memory_get(_request):
        try:
            return web.json_response(await asyncio.to_thread(load_model_memory))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/model_memory")
    async def vnccs_unicanvas_model_memory_set(request):
        request = await limit_request_body(request, 64 * 1024)
        if request is None:
            return web.json_response({"error": "[VNCCS UniCanvas] model memory payload is too large"}, status=413)
        try:
            body = await request.json()
            body = body if isinstance(body, dict) else {}
            return web.json_response(await asyncio.to_thread(remember_model_choice, body.get("key"), body.get("entry")))
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/save_output")
    async def vnccs_unicanvas_save_output(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "[VNCCS UniCanvas] save_output payload is too large"}, status=413)
        payload: dict[str, Any] = {}
        try:
            body = await request.json()
            if isinstance(body, dict):
                payload = dict(body)
        except Exception:
            payload = {}
        # The layer context menu calls this route with ?layer_id=..., the Save to
        # output button sends it as a JSON field; both select the same layer save.
        layer_id = request.query.get("layer_id") or payload.get("layer_id")
        if layer_id:
            payload["layer_id"] = str(layer_id)
        try:
            result = await asyncio.to_thread(_run_unicanvas_save_output, payload)
            return web.json_response(result)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    register_unicanvas_layer_routes()


def register_unicanvas_layer_routes() -> None:
    global _UNICANVAS_LAYER_ROUTES_REGISTERED
    if _UNICANVAS_LAYER_ROUTES_REGISTERED:
        return
    try:
        from aiohttp import web
        from server import PromptServer
    except Exception:
        return

    @PromptServer.instance.routes.post("/vnccs/unicanvas/remove_bg")
    async def vnccs_unicanvas_remove_bg(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "[VNCCS UniCanvas] Remove bg payload is too large."}, status=413)
        try:
            payload = await request.json()
            result = await _run_logged("remove_bg", _run_unicanvas_remove_bg, payload)
            return web.json_response(result)
        except Exception as exc:
            # Remove bg runs a whole generation: keep the traceback in the ComfyUI log and never
            # answer with an empty message (e.g. a bare AssertionError).
            logging.error("[VNCCS UniCanvas] Remove bg failed: %s", traceback.format_exc())
            return web.json_response({"error": str(exc) or type(exc).__name__}, status=500)

    @PromptServer.instance.routes.post("/vnccs/unicanvas/describe_layers")
    async def vnccs_unicanvas_describe_layers(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "[VNCCS UniCanvas] Layer naming payload is too large."}, status=413)
        try:
            payload = await request.json()
            result = await _run_logged("describe_layers", _run_unicanvas_describe_layers, payload)
            return web.json_response(result)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/prompt_enhance_defaults")
    async def vnccs_unicanvas_prompt_enhance_defaults(_request):
        return web.json_response({"entries": await asyncio.to_thread(load_default_prompts)})

    @PromptServer.instance.routes.post("/vnccs/unicanvas/enhance_prompt")
    async def vnccs_unicanvas_enhance_prompt(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "[VNCCS UniCanvas] Prompt enhance payload is too large."}, status=413)
        try:
            payload = await request.json()
            result = await _run_logged("enhance_prompt", _run_unicanvas_enhance_prompt, payload)
            return web.json_response(result)
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except Exception as exc:
            logging.error("[VNCCS UniCanvas] Prompt enhance failed: %s", traceback.format_exc())
            return web.json_response({"error": str(exc) or type(exc).__name__}, status=500)

    @PromptServer.instance.routes.get("/vnccs/unicanvas/debug")
    async def vnccs_unicanvas_debug_status(_request):
        return web.json_response({"enabled": debug_enabled()})

    @PromptServer.instance.routes.post("/vnccs/unicanvas/debug")
    async def vnccs_unicanvas_debug_toggle(request):
        try:
            payload = await request.json()
        except Exception:
            payload = {}
        enabled = set_unicanvas_debug(bool((payload or {}).get("enabled")))
        logging.info("[VNCCS UniCanvas] Debug mode %s.", "on" if enabled else "off")
        return web.json_response({"enabled": enabled})

    @PromptServer.instance.routes.get("/vnccs/unicanvas/qwen21_turbo")
    async def vnccs_unicanvas_qwen21_turbo_status(request):
        return web.json_response(_qwen_turbo_status())

    @PromptServer.instance.routes.post("/vnccs/unicanvas/qwen21_turbo")
    async def vnccs_unicanvas_qwen21_turbo_download(request):
        return web.json_response(_start_qwen_turbo_download())

    @PromptServer.instance.routes.post("/vnccs/unicanvas/color_match")
    async def vnccs_unicanvas_color_match(request):
        request = await limit_request_body(request, _MAX_UPLOAD_BYTES * 2 + 1024 * 1024)
        if request is None:
            return web.json_response({"error": "[VNCCS UniCanvas] Color match payload is too large."}, status=413)
        try:
            payload = await request.json()
            result = await _run_logged("color_match", _run_unicanvas_color_match, payload)
            return web.json_response(result)
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=500)

    _UNICANVAS_LAYER_ROUTES_REGISTERED = True

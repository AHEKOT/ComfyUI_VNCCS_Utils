# VNCCS MCP guide

The VNCCS MCP server connects agents to VNCCS Flow and UniCanvas editors over Streamable HTTP on ComfyUI's existing address and port.

## Enable the server and connect a client

1. Start ComfyUI normally. The Python environment that runs ComfyUI needs the extension's [dependencies](../requirements.txt), including the `mcp` package.
2. In ComfyUI, open **Settings → VNCCS → MCP**. Under **VNCCS MCP server**, check **Enable**. The setting takes effect immediately and persists on the ComfyUI host.
3. Click **Connection config…**, choose **Codex (TOML)** or **MCP JSON**, and click **Copy configuration**. The snippet contains the endpoint and its `Authorization` bearer token. Treat the token as a credential.
4. For Codex, merge the copied `[mcp_servers.vnccs]` entry into `~/.codex/config.toml` and start a new agent session. For a compatible JSON client, merge the copied `vnccs` entry into its `mcpServers` configuration. The client needs Streamable HTTP support and the ability to send the `Authorization` header.
5. Open the VNCCS editor you want to control. Ask the agent to call `vnccs_sessions`. A usable editor appears with a `session_id` and `ready: true`.

The endpoint ends in `/vnccs/mcp`. For an agent on a different machine, use a ComfyUI address reachable from that machine. For example, `http://comfy-host:8188/vnccs/mcp` is suitable when `comfy-host` resolves to the ComfyUI host. Clearing **Enable** closes existing editor connections and disables agent access.

Existing connections to `/vnccs/unicanvas/mcp` continue to use `unicanvas_sessions` and `unicanvas_flow`. Both addresses share the same access setting, token and editor sessions.

## Work with VNCCS Flow

Select a ready session with mode `flow`. Call `vnccs_flow` with its `session_id` and action `inspect`. Use `preview` to view a frame or layer. Pass the latest revision for `analyze`, `generate`, `stop` and `export`. Analysis and decomposition target the saved portrait (`head`), full pose (`body`) or one `detail` parent. Inspect again after a job finishes.

For an existing portrait with a `Head (Source Base)`, use `detail` with the body head guide's index to isolate the face and ears. The portrait's neck is discarded. Repeating `head` keeps the full pose and completed body details.

For a manual upper garment plan, include `Head` with role `discard` first to bring in the full-pose guide. Put moving ornaments and collar above the fabric, then `Neck` with role `part` below it. Finish with the background. This recovers neck pixels that Ming assigned to the guide.

## Work with a UniCanvas canvas

1. Call `vnccs_sessions` and pick the intended editor in `node` or `standalone` mode. Call `unicanvas_inspect` with its `session_id` to read the canvas, layer IDs, generation bounds, and current `revision`.
2. Use `unicanvas_preview` to view the composite, a layer, the active mask, or the generation area. Its `bounds` map the preview back to canvas coordinates. Paint strokes and generation bounds use world pixels.
3. Pass the latest `revision` with writes and use the returned revision for the next write. If the revision changed, inspect the canvas again before retrying. This matters when a person and the agent share the editor.

| Task | Tools |
| --- | --- |
| Manage layers and edit pixels | `unicanvas_layer`, `unicanvas_paint`, `unicanvas_transform`, `unicanvas_history` |
| Prepare a mask or pose | `unicanvas_sam`, `unicanvas_pose`, `unicanvas_preview` |
| Set the generation area or navigate the canvas | `unicanvas_view` |
| Import, export, or adjust an image layer | `unicanvas_import`, `unicanvas_export`, `unicanvas_enhance_layer` |
| List, open, create, rename, save, or delete canvases | `unicanvas_document` |

## Check and configure models

Use `unicanvas_models` to inspect the ComfyUI host. These calls work with the MCP connection alone and do not require an editor session.

| Action | Use |
| --- | --- |
| `assets` | List installed models, text encoders, VAEs, LoRAs, loaders, and model family capabilities. |
| `presets` | List registered preset IDs, default settings, and installation state. |
| `dependencies` | Check available and missing assets for a `generation_mode`. Add the preset ID or custom model selection fields to check a specific setup. |
| `install_preset` | Download a registered preset by `preset_id`. |
| `install_dependencies` | Download registered dependencies for a `generation_mode` using the `download_keys` returned by the dependency check. |
| `status` | Check preset and dependency download progress. |
| `qwen_turbo_status`, `install_qwen_turbo` | Check or install the separate Qwen Turbo dependency. |

In an open editor, call `unicanvas_settings` with `action: "get"` to read the active family, settings, defaults, and `writable` keys. Run `refresh_models` after an installation. Use `select_preset` with a preset ID or `update` with a `settings` object for custom model choices and generation parameters. The available keys depend on the active family and loader. If `config_linked` is true, use the linked **VNCSS Config** for the model settings it owns.

## Pass reference images to an Edit model

Use `unicanvas_edit_references` for model inputs. Select an Edit family first, then call `get` to check `supported`, `limit`, and the current prompt names. `set` replaces the reference list, and `append` adds to it. `remove` and `move` use zero-based slot indices. `clear` empties the list.

Each supplied reference can come from a raster `layer_id`, a `path` on the ComfyUI host, or a `name` with a base64 image `data_url`. Use the data URL form for an image on a different machine. The example uses an existing layer and a server-side image.

```json
{
  "session_id": "SESSION_ID",
  "revision": 12,
  "action": "set",
  "use_layers_as_reference": true,
  "images": [
    { "layer_id": "RASTER_LAYER_ID" },
    { "path": "/path/on/comfyui-host/character.png" }
  ]
}
```

Replace the IDs, revision, and path with values from your editor and host. **Use Layers** allows the working area to serve as a reference. Reference numbering depends on the family, the generation mode, and whether the working area is included. Use the `prompt_name` values returned by `get` after preparing the canvas and references. For a node with linked **VNCSS Config** references, pass `use_uploaded_references: true` to `unicanvas_generation` with `action: "start"` to use the MCP uploads for that run.

## Generate and place a result

1. Use `unicanvas_view` with `action: "bbox"` to set the generation area. For a localized inpaint edit, keep the source layer visible, paint the intended edit on a mask layer, and preview the mask before starting.
2. Set the prompt and any supported parameters with `unicanvas_settings`. Set the inference resolution through `inference_scale` if needed.
3. Call `unicanvas_generation` with `action: "start"` and the current revision. Keep its `job_id` and poll `action: "status"` until `running` is false. The final `stage` and `message` report completion, cancellation, or an error. `action: "stop"` requests cancellation. Canvas edits are blocked while generation runs.
4. Read candidate IDs with `unicanvas_inspect`. Preview a candidate with `unicanvas_preview`, `target: "staging"`, and its `staging_id`.
5. Use `unicanvas_generation` with `action: "accept"` to add the selected candidate as a raster layer. Accepting clears the other candidates. Use `discard` to remove just one candidate. Accepted layers can be saved with `unicanvas_document` or exported with `unicanvas_export`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| **Connection config…** is disabled | Check **Enable** and let the settings finish loading. |
| HTTP 401 or 403 | Check the MCP toggle and recopy the configuration from the same ComfyUI instance. |
| HTTP 404 or 503 on the MCP endpoint | Verify the endpoint and the installed extension version. If the error names the MCP dependency, install the extension requirements in ComfyUI's Python environment. |
| `vnccs_sessions` is empty | Open the editor in the same ComfyUI instance and wait for the editor to load. If a reverse proxy is in use, confirm that it forwards the editor WebSocket at `/vnccs/mcp/editor`. |
| Session is disconnected or `ready: false` | Wait for the editor to return, then list sessions again. Inspect the rebuilt session before sending writes. |
| `Canvas revision changed` or an edit times out | Inspect the editor and preview its state before retrying the write. |

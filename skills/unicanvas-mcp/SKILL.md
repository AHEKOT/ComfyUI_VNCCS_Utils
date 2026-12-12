---
name: unicanvas-mcp
description: >
  Use the live VNCCS UniCanvas editor through its MCP server. Apply when the user
  asks to view, draw, generate, edit, or save something in UniCanvas, or to manage
  its canvases, layers, masks, poses, panoramas, or models. Scope this skill to
  work in UniCanvas.
---

# UniCanvas MCP

Work in the user's intended canvas. A request to draw in UniCanvas calls for a
native editing or generation operation in that canvas.

## Connect to UniCanvas

Use the tools exposed by the connected MCP client. Both addresses reach
the same UniCanvas sessions. Use one connection per task.

| Streamable HTTP path | Session discovery with `{}` | Canvas tools |
| --- | --- | --- |
| `/vnccs/mcp` | `vnccs_sessions` | `unicanvas_*` |
| `/vnccs/unicanvas/mcp` (legacy) | `unicanvas_sessions` | `unicanvas_*` |

Below, `sessions` means the discovery tool for that connection. All other
short names use the `unicanvas_` prefix. For example, `paint` refers to
`unicanvas_paint`. Codex may display it as `mcp__vnccs__unicanvas_paint`
depending on the configured server name. `unicanvas_models` works without
an open editor.

If the tools are missing or access fails, check **Settings → VNCCS → MCP**
in the intended ComfyUI instance. Use **Enable** and **Connection config…**
to set up the client, then reconnect. Keep the bearer token out of chat.

## Choose the tool

| User intent | UniCanvas MCP route |
| --- | --- |
| Show open editors, canvas state, the composition, a layer, a mask, or a reference | `sessions` → `inspect` → relevant `preview` |
| Draw a line, diagram, mark, outline, or shape, or erase part of a layer | `paint` with `brush`, `shape`, or `eraser`. Use `layer(add)` when a separate layer is needed. |
| Mark an area for editing or add to or subtract from a hand-painted mask | Use `layer(add, layer_type=mask)` as needed, then `paint` with `lasso`, `brush`, `shape`, or `eraser`. |
| Select a subject, cut it out, or turn the selection into an edit mask | `sam`. Use `apply` to change raster pixels or `to_mask` to create a generation mask. |
| Move, reorder, show, hide, rename, or change the opacity or blend mode of a layer | `layer`. Use `transform` for rotation, scale, tilt, perspective, warp, or crop. |
| Generate an illustration, edit with a prompt, replace a region, or extend the image | `view(bbox)` as needed → `settings` / `edit_references` → `generation` |
| Remove a background, match colors to the composition, or name a layer from its contents | `enhance_layer`. Use `sam` for interactive segmentation. |
| Decompose an image into separate layers using a model | `decompose_layers` (Ming Image) |
| Pose a character, set joint angles, or generate a pose from text | `pose` (Pose Studio and PoseScript). Use `generation` afterward if the user wants a rendered character image. |
| Zoom, pan, fit the view, set generation bounds, or aim the panorama camera | `view` |
| Load an existing PNG, JPEG, WebP, PSD, or panorama | `import`. For a model or character reference, use `edit_references` or `pose(character)`. |
| Save PNG or PSD, manage canvas documents, or undo or redo an edit | `export`, `document`, or `history` |
| Discover models, presets, and dependencies, or install selected weights | `models`. Use `settings` for the open editor's parameters. |

Use `paint` for manual marks and precise geometry. Use native `generation` when
the request describes an illustration, style, or semantic edit without specifying a
manual technique. Reserve `import` for existing user-provided or explicitly
requested source media. Do not use ImageGen, external generators, Python, SVG,
HTML, local Canvas rendering, or another editor to produce art for re-import.
Do not bypass MCP with browser controls, internal HTTP routes, or workflow
file edits. If a requested operation is unavailable, explain the limitation
and offer a supported UniCanvas operation if it meets the user's intent.
Switch outside UniCanvas only at the user's explicit request.

For an attached or local source image, preserve its original bytes. Pass a
`path` only when it is accessible to the ComfyUI host, or send the original
file as `name` + `data_url`. Read [Source file transfer](references/editor.md#source-file-transfer)
before attaching an image. A failed host path is no reason to resize or
re-encode a source.

“Draw a red circle on a separate layer” calls for `layer(add)` and
`paint(tool=shape, shape=circle)`. “Paint a city at night in watercolor” calls
for `settings(update)` and `generation(start)`. “Replace just the sign” calls
for a mask that covers the full replacement. Before a masked generation,
verify the [mask coverage and opacity](references/editor.md#generation-masks).

## Open, edit, and verify

1. Call `sessions`. Filter `sessions[]` to `ready: true` and `mode` equal to
   `node` or `standalone`. Match the requested canvas by `canvas_id`, `node_id`
   or a read-only `inspect`. Multiple editors can share `foreground: true`.
   Ask only if the target remains ambiguous or the intended editor needs
   opening. Use its full `session_id`. Rediscover it after a disconnection.
2. Call `inspect`. For visual edits, use the relevant `preview` and look at the
   returned image. Place strokes, masks, geometry, and bbox in world pixels using
   preview `bounds`. For an empty canvas, use `preview(target=bbox)` and
   `inspect.bbox`.
3. Make writes sequentially with the latest `revision` and carry the revision
   from each write into the next. Inspect again after switching documents, a
   job finishes, a revision conflict, or a timeout. After a conflict or timeout,
   check whether the edit landed before retrying and recalculate from the
   updated state if needed.
4. Verify the layer, mask, bbox, or composition with native `inspect` and
   `preview` as appropriate. Report whether the result is staged, placed on
   the canvas, saved as a document, or exported as a file.

Apply requested changes directly. Preserve unrelated layers, locks, staging
candidates, and model choices. Treat a job submission or draft as an
intermediate state.

- For paint, geometry, layers, SAM, navigation, documents, and file formats, read
  [Editor operations](references/editor.md).
- Before model selection, downloads, generation, Edit references, poses,
  enhancement, or decomposition, read [Models and AI](references/ai.md).

Use the connected MCP server's actual schema and responses when they differ
from these examples. Claim support only for operations exposed by the server.

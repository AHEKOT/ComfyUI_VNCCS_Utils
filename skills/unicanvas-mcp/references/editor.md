# UniCanvas MCP editor operations

Use [session discovery](../SKILL.md#connect-to-unicanvas) first. Canvas
tools use the `unicanvas_` prefix and the full `session_id`. Replace example
IDs, coordinates and revisions with values from the current editor.

## Navigation and coordinates

- Read `session_id` from the selected entry in `sessions[]`.
  `inspect` returns the canvas bounds, bbox,
  ordered layers and their IDs and types, the active layer, history, transform
  draft, staging, SAM, panorama, and job state. Use `layers[].id` as
  `layer_id` and `staging[].id` as `staging_id`. Pass the latest `revision`
  with writes.
- Preview targets include `bbox` for the generation area, `composite` for the
  visible artwork without masks, `layer` with `layer_id`, `mask` for visible
  generation masks, `sam` for a segmentation result, `staging` with
  `staging_id`, `viewport` for the rendered view, and `reference` with a
  zero-based `reference_index`. Empty `layer` or `composite` previews can
  fail. For a blank or precisely bounded area, pass a world-pixel
  `region: {x,y,width,height}` to `bbox`, `composite`, `layer`, or `mask`.
  The current SAM implementation returns its own crop bounds. Reference
  previews have no world coordinates.
- `layer` shows the pixels in isolation, even for a hidden layer, with
  layer opacity set to 1 and normal blending. To check effective coverage,
  compare `mask` (all visible masks at their current opacities) and `bbox`
  over the same region. Both default to the generation rectangle.
- Convert a point from the returned image using each axis independently.
  `worldX = bounds.x + px * bounds.width / width` and
  `worldY = bounds.y + py * bounds.height / height`. Here `width` and
  `height` are the returned image dimensions. World coordinates can be
  negative. Use a smaller `region` or higher `max_side` (64–1536) when a
  precise edge matters.
- `view(fit | pan | zoom)` changes the viewport. `pan` takes relative screen
  pixel offsets `x/y`. `zoom` takes an absolute `scale`, with `1` equal to
  100%. `view(snap)` takes an explicit `snap: true/false` or toggles when it is
  omitted. `view(bbox)` takes a world rectangle of at least 8×8 and is blocked
  during panorama mode or active staging. `view(camera)` takes panorama
  `yaw/pitch/roll/fov` in degrees. `reset_camera` resets an existing
  panorama camera.

Example for `unicanvas_view` using a nested world rectangle

```json
{"session_id":"SESSION_ID","revision":12,"action":"bbox","bbox":{"x":-64,"y":32,"width":768,"height":512}}
```

## Layers, painting, and selection

- `layer(add)` creates a `raster`, `mask`, or `pose` layer. Pass an explicit
  `layer_id` for targeted operations. Use `select` if the layer should be
  active. An overlay on its own raster layer is appropriate when the user
  leaves layer placement open.
- `layer(update)` changes `name`, `visible`, `locked`, `opacity` (0–1),
  and `blend_mode`. Normal is `source-over`. Common blend modes include
  `multiply`, `screen`, and `overlay`. `reorder` takes a `target_id`
  of the same layer type and `placement: before | after`. `duplicate`
  returns the copy's ID. `move` takes relative `dx/dy` in world pixels.
  `rasterize` converts a live pose layer to raster. `flatten` merges
  layers in the canvas. Use `export` directly to get a PNG. Deleting the
  panorama base with `layer(delete, confirm=true)` removes the entire
  current panorama.
- `paint` records one undo step per call. Supply `points` as an array of
  `{"x":120,"y":80}` objects in world pixels. `brush` and `eraser` take one
  point for a dab or up to 512 ordered points for one continuous stroke.
  Set `size` (1–220), raster `color` in `#RRGGBB`, and `opacity` and
  `hardness` (0–1) when the result depends on them. Send separate strokes
  in separate calls with the latest revision.
- `paint(tool=shape)` fills a `square`, `circle`, or `triangle` from two
  opposite corners. Squares and circles preserve a 1:1 aspect ratio.
  On raster layers, build outlines, arbitrary rectangles, or hand lettering
  from brush strokes. The MCP has no editable text or vector layer or arbitrary
  raster selection tool. `paint(tool=lasso)` fills a closed polygon on
  a mask layer. Pass at least three points and an explicit unlocked mask
  ID. Use `subtract:true` to subtract a shape or lasso area, or
  `eraser` to erase with a stroke. Verify masks with `preview(mask)`.
- `sam(points)` replaces the prompt points on the chosen unlocked raster.
  Supply up to 128 points inside the layer, each with `x`, `y`, and
  `label`. Use `label: 1` for foreground to keep
  and `label: 0` for areas to exclude. At least one positive point is
  required. `sam(segment)` uses the current SAM model or an explicitly
  chosen `sam3` / `sam2_large`. Check `preview(sam)`, refine the points,
  and segment again if needed. `invert` reverses the mask.
  `undo_point` / `redo_point` edit the prompt history and `clear` resets
  the current SAM state. For `to_mask`, pass the destination mask's
  `layer_id`. Omitting it targets the first unlocked mask. The selection
  is painted over existing mask pixels and SAM is cleared. Use a fresh
  mask for an isolated selection. `apply` changes the source raster's
  alpha to keep the selection. To retain an untouched original, segment a
  duplicate.

## Generation masks

1. Plan the mask against `preview(target=bbox)` and the requested result.
   For an insertion or replacement, cover the **full intended footprint**
   of the new object, including its extremities and any area needed for
   the requested blend with the scene. Leave enough room around the
   expected outline inside the edit area. For example, a seated figure
   needs room for the head, arms, knees, and feet in the final pose.
   For a new object or pose, use a **filled rectangle** with room for
   variations in pose, scale, and placement. Call
   `paint(tool=lasso, opacity=1)` with exactly four world-coordinate corners
   in order around the rectangle. For a lying figure, leave space inside
   the same rectangle for the head, feet, and raised hand with its full
   gesture. Reuse an existing mask only if its preview shows a filled
   rectangle that fits the requested placement. Keep any differently
   shaped mask hidden during this edit and create the rectangle on a
   separate mask layer. Use a closely traced mask when editing an existing
   object whose contour must be preserved.
   Cover both the old and new footprints if the edit must remove the old
   object as well. Use `view(bbox)` in world coordinates to enclose the
   entire mask. Judge object size by how much of the full image the mask
   covers. Expand the generation bbox within the image to the target area
   (width × height). Use three times the area of the mask's tight bounding
   box for medium and large objects and four times that area for very
   small objects. If the target does not fit within the image, use the
   largest bbox that stays inside the image, contains the entire mask,
   and stays within the target area.
   Protect unrelated content outside the edit area.
2. Make the mask **fully opaque inside the area to regenerate**. Use a
   visible, unlocked mask layer with `opacity: 1`. Pass `opacity: 1`
   explicitly on **every** `paint` call that paints or erases a generation
   mask, including `lasso`, `shape`, `brush`, and `eraser`. UniCanvas can
   inherit paint opacity from the previous tool. Prefer a filled lasso or
   shape for a contiguous area. Use `subtract:true` or a full-opacity eraser
   for cutouts. Ordinary antialiasing at the outline is fine. Keep the
   interior solid and the excluded area clear. If an earlier translucent
   stroke left weak coverage, repaint it at full opacity. Changing the
   layer opacity alone does not restore alpha in previously painted pixels.
3. Before generating, use `preview(target=mask)` over the same bbox and
   compare it with `preview(target=bbox)` using the returned bounds. Check
   for incomplete coverage, cropped edges, holes, translucent areas, and
   other visible masks that expand the edit. Correct coverage or opacity
   and preview again if needed. Use the actual mask geometry to give the
   object room instead of relying on `grow_mask_by` to fix an undersized mask.
   For SAM masks, preview the final generation mask after `sam(to_mask)`
   and fill or repair the intended interior if needed.
   After generating, follow the [fit check and retry rule](ai.md#check-fit-before-accepting-a-masked-result).

## Transform and history

- `transform(update)` changes a draft for one layer. For scale, skew,
  distortion, or perspective, pass a `quad` of four world points in clockwise
  order from the upper left (TL, TR, BR, BL). For warp, pass a `mesh` of
  16 world points as four rows from top to bottom, each ordered left to
  right. `crop` uses inward `left/top/right/bottom` margins on the
  source layer and must leave at least one pixel on each axis.
  `rotate`, `tilt_x`, and `tilt_y` use degrees.
- `flip-h`, `flip-v`, `rotate-cw`, `rotate-ccw`, `rotate-180`, and
  `reset` change the draft. Commit with `apply` or `commit:true`.
  Use `cancel` to abandon it. Leave the draft open when the user asks to
  try or preview a transform. Commit it when the user asks to make the
  edit. Preserve an unrelated draft. `inspect.transform` shows draft
  geometry and `preview(viewport)` shows the rendered view.
- `history(undo | redo)` applies one native step. Use SAM point history
  or pose history if the request refers to those edits. Verify the
  intended target before undoing while another person is editing.

## Source file transfer

Apply this to `import`, `edit_references`, and `pose(character)`.

- Pass source fields at the top level for `import`, inside `images[]`
  for Edit uploads, and inside `reference` for a character. Use PNG,
  JPEG or WebP. PSD (`image/vnd.adobe.photoshop`) is for `import` only.
  Allow up to 12 MiB per file and 20 MiB per MCP request including
  Base64 and JSON. For several large references, use separate `append`
  calls within the model's slot and total reference limits.
- Use `path` only for a file known to be accessible on the ComfyUI host.
  A file accessible to Codex or the user's browser can be on a different
  machine. With a remote ComfyUI connection, a client-local attachment is
  a `name` + `data_url` input.
- For `data_url`, read the original file once, encode its bytes as Base64,
  and send the original filename and matching MIME type in the same MCP
  call. A PNG remains a PNG. Preserve dimensions, alpha, and image bytes.
  Do not run conversion or resizing commands, create temporary JPEGs, or
  rebuild the payload through a series of shell tool outputs. Base64 is
  transport encoding. Any downstream reference sizing is handled by UniCanvas.
- The host-path error mentioning `12 MiB` can also mean the host cannot
  find or access that path. Check the path's location and the original file
  size before deciding which applies. After a host-path failure, use the
  original client file via `data_url` if available. If the client cannot
  transmit the original or the server rejects it due to a confirmed limit,
  explain the blocker and ask the user to use the matching native file
  picker or provide a compatible file. Resize, crop, recompress, or change
  format only at the user's explicit request.

## Files and documents

- `import` accepts an existing `path` on the ComfyUI host or
  `name` + base64 `data_url` for PNG, JPEG, WebP, or PSD, up to 12 MiB
  of image data. Use `panorama:true` for a base equirectangular image.
  Check the returned `layers`. PSD import loads supported raster layers,
  expands groups, and can skip unsupported masks, adjustment layers,
  clipping, and effects.
- `export(format=png, layer_id=…)` exports one layer. Omitting
  `layer_id` exports the bbox composite or panorama. Use the returned
  path in ComfyUI's output directory. `export(format=psd)` triggers
  a browser download of rasterized image layers. Generation masks and
  editable pose rigs are outside that export format. The MCP reports
  `destination: "browser_download"` without a local filesystem path.
- `document(list)` returns the catalog and active canvas. `save` saves
  the current document. `create` creates a separate canvas and preserves
  the previous one. Use a `canvas_id` from the catalog for `open`,
  `rename`, or `delete`. A rename needs `name`. A requested deletion
  uses `confirm:true`. For `create` or `open`, use
  `discard_staging:true` only if the user has agreed to lose existing
  candidates. Staging is temporary and excluded from saved documents.
  Inspect again after opening or creating to get the new IDs, bounds,
  and revision.

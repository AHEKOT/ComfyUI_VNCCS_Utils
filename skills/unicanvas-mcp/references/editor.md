# UniCanvas MCP editor operations

Tool names below are suffixes of `unicanvas_*`. Canvas calls need the full
`session_id`. Pass the latest `revision` with writes. `sessions` and `models`
can run without an editor session.

## Navigation and coordinates

- `sessions()` returns `mode`, `node_id`, `canvas_id`, `ready`,
  `foreground`, and `session_id`. `inspect` returns the canvas bounds, bbox,
  ordered layers and their IDs and types, the active layer, history, transform
  draft, staging, SAM, panorama, and job state. Use the ID for the specific
  editor, canvas, layer, or candidate the call expects.
- Preview targets include `bbox` for the generation area, `composite` for the
  visible artwork without masks, `layer` with `layer_id`, `mask` for visible
  generation masks, `sam` for a segmentation result, `staging` with
  `staging_id`, `viewport` for the rendered view, and `reference` with a
  zero-based `reference_index`. Empty `layer` or `composite` previews can
  fail. For a blank or precisely bounded area, pass a world-pixel
  `region: {x,y,width,height}` to `bbox`, `composite`, `layer`, or `mask`.
  The current SAM implementation returns its own crop bounds. Reference
  previews have no world coordinates.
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
- `paint` records one undo step per call. `brush` and `eraser` take one
  point for a dab or up to 512 ordered points for one continuous stroke.
  Set `size` (1–220), raster `color` in `#RRGGBB`, and `opacity` and
  `hardness` (0–1) when the result depends on them. Send separate strokes
  in separate calls with the latest revision.
- `paint(tool=shape)` fills a `square`, `circle`, or `triangle` from two
  opposite corners. Squares and circles preserve a 1:1 aspect ratio.
  Build outlines, arbitrary rectangles, or hand lettering from brush
  strokes. The MCP has no editable text or vector layer or arbitrary
  raster selection tool. `paint(tool=lasso)` fills a closed polygon on
  a mask layer. Pass at least three points and an explicit unlocked mask
  ID. Use `subtract:true` to subtract a shape or lasso area, or
  `eraser` to erase with a stroke. Verify masks with `preview(mask)`.
- `sam(points)` replaces the prompt points on the chosen unlocked raster.
  Points must be inside the layer. Use `label: 1` for foreground to keep
  and `label: 0` for areas to exclude. At least one positive point is
  required. `sam(segment)` uses the current SAM model or an explicitly
  chosen `sam3` / `sam2_large`. Check `preview(sam)`, refine the points,
  and segment again if needed. `invert` reverses the mask.
  `undo_point` / `redo_point` edit the prompt history and `clear` resets
  the current SAM state. `to_mask` writes to the chosen unlocked mask
  layer and preserves the raster. `apply` changes the source raster's
  alpha to keep the selection. To retain an untouched original, segment a
  duplicate.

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

## Files and documents

- `import` accepts an existing `path` on the ComfyUI host or
  `name` + base64 `data_url` for PNG, JPEG, WebP, or PSD, up to 12 MiB
  of image data. Use a data URL for a client-local file on a separate
  machine. Use `panorama:true` for a base equirectangular image.
  Check the returned `layers`. PSD import loads supported raster layers,
  expands groups, and can skip unsupported masks, adjustment layers,
  clipping, and effects.
- `export(format=png, layer_id=…)` exports one layer. Omitting
  `layer_id` exports the bbox composite or panorama. Use the returned
  path in ComfyUI's output directory. `export(format=psd)` triggers
  a browser download of rasterized image layers. Generation masks and
  editable pose rigs are outside that export format. The MCP reports
  the browser download destination without a local filesystem path.
- `document(list)` returns the catalog and active canvas. `save` saves
  the current document. `create` creates a separate canvas and preserves
  the previous one. Use a `canvas_id` from the catalog for `open`,
  `rename`, or `delete`. A rename needs `name`. A requested deletion
  uses `confirm:true`. For `create` or `open`, use
  `discard_staging:true` only if the user has agreed to lose existing
  candidates. Staging is temporary and excluded from saved documents.
  Inspect again after opening or creating to get the new IDs, bounds,
  and revision.

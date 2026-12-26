# UniCanvas MCP models, generation, and AI operations

Tool names below are suffixes of `unicanvas_*`. Follow a native job through
completion, cancellation, or a confirmed error.

## Select and install models

- If the user names no model, use the explicitly selected installed model
  in the current editor. Read `settings(get)` and check that the selection
  is installed and supports the requested operation. If the selected model
  is missing, offer to install that selection. If there is no explicit
  selection or the selected model is incompatible, ask which model to use.
- If the user names a model, switch to that exact selection. Use
  `settings(select_preset)` for a registered preset or `settings(update)`
  with the correct family, loader, and installed assets for a custom
  model. If a linked VNCSS Config owns the selection, report where the
  user needs to set it. If the requested model is missing, offer to
  install it. When the user accepts or has already requested installation,
  queue the download, report that it has been queued, and return. Resume
  the generation request on a later turn once the model is available.
- `models(assets)` reports available model assets, text encoders, VAEs,
  LoRAs, loaders, samplers, schedulers, and `model_modules[].capabilities`.
  Check `tasks[].available`, inputs, outputs, `requires_source_image`,
  pose support, and the model's `prompt_guide` and negative prompt support.
  Check installation separately. For example, MiniMax H3 can advertise
  `reference_to_video` with `available:false`. Its available tasks return
  images in that case.
- `models(presets)` provides actual `preset_id` values, settings, and
  installation state. Use `models(dependencies, generation_mode=…)` with
  `preset_id` or custom selection details (`model_loader`, `model_name`,
  `clip_name`, `vae_name`). Use `install_preset(preset_id)` or
  `install_dependencies` with the same selection and exact returned
  `download_keys` for authorized downloads. `install_preset` accepts
  `kind: assets | turbo` and defaults to `assets`. `status` reports
  progress by key. For the separate Qwen Turbo LoRA use
  `qwen_turbo_status` / `install_qwen_turbo`. For Ming Image use
  `decompose_assets` / `install_decompose`. Report download size when
  available. Finish the install request once the server confirms the
  download was queued. Check `status` when the user asks for progress
  or returns to use the model. When the download has completed, call
  `settings(refresh_models)`, verify availability, and apply the requested
  model selection before generating.
- `settings(get)` returns `family`, `preset_id`, `edit_model`,
  `config_linked`, and `settings/defaults/writable`. `select_preset`
  requires a real preset ID. `turbo` toggles Turbo on
  the active preset if supported. Use `update` with `generation_mode`
  (model family), `model_loader`, and installed assets for a custom
  selection. Changing family or loader can apply its defaults, so read back
  the settings before making additional changes.
- If `config_linked:true`, use the reported `config` and `writable` and
  respect model settings owned by the linked VNCSS Config. Preserve links
  and workflow files. Native Generate may use the ComfyUI queue for a
  linked config as part of its normal execution.

## Image generation settings

- Keep the current model or preset's generation settings as configured.
  Ask before changing defaults unless the user already requested the
  change or an Inference Scale rule below applies. Setting the prompt,
  bbox, mask, or references to fulfill the requested image does not
  authorize changing steps, sampler, CFG, seed, LoRAs, or other defaults.
- **Inference Scale.** Interpret requested values in the units shown by
  the active editor. The standalone slider uses megapixels (MP,
  `1.0`–`4.0`). MCP stores `settings.inference_scale` as a linear factor.
  For a standalone value in MP, send its square root to
  `settings(update)` and convert the readback to MP by squaring and
  rounding to one decimal. For **2.5 MP**, send `1.5811388300841898`.
  Follow the editor's legacy conversion for `1.3 MP` (`sqrt(1344/1024)`).
  In the graph node the numeric scale input already uses the MCP factor.
- The default is `1.0` in the editor's units for most models. Preserve
  the configured value when the user leaves it open. For **Qwen Image
  2.1** (`qwen_image21`, including Turbo), the default target is
  **2.5 MP in standalone** and **2.5 in the graph node's scale field**.
  Before the first attempt, raise a lower value to the default target
  and tell the user. Apply an explicit user-specified target in the
  editor's units, including when the current value is higher. Check
  the value returned by `settings(update)` or `settings(get)` before
  starting `generation`. Report the effective value in the editor's
  units. If normalization produces a different value, correct the
  setting or report the mismatch before proceeding. If a linked config
  owns the scale, use its reported settings and report any required
  adjustment that MCP cannot make.
- **Out of memory (OOM).** If generation fails with a confirmed OOM,
  you may retry at a value exactly `0.5` lower in the editor's units.
  In standalone, subtract `0.5 MP` from the failed attempt's effective
  MP value, then convert to the MCP factor. Keep the same model, bbox,
  prompt, references, and other parameters. Use the reduced value for
  this retry sequence, including Qwen Image 2.1. Report the reduction
  and final value in the editor's units. Stop this recovery path if
  the next half-step is outside the supported range or the failure
  is unrelated to memory.
- `settings(update, settings={…})` patches supported fields. Common
  keys include `positive`, `negative` when used by the model, `steps`,
  `cfg`, `denoise` (0–1), `seed` with `seed_mode: fixed` for
  repeatability, `batch_size`, `sampler_name`, `scheduler`,
  `inference_scale`, `grow_mask_by`, and
  `lora_stack: [{name, strength}]` using installed LoRAs. Bbox controls
  output placement and dimensions. `inference_scale` controls inference
  resolution. `enhance_prompt` replaces the positive prompt when available.
  Use it when the user authorizes prompt rewriting.

## Prepare the generation area and references

- For **text-to-image**, put the bbox over an empty area and choose a
  compatible selected model. For **image-to-image**, cover the visible source
  pixels with the bbox. For **inpainting**, prepare a visible, fully
  opaque [generation mask](editor.md#generation-masks) with native paint
  or SAM `to_mask`. Include the new object's entire intended footprint
  and give it room within the generation bbox. Verify opacity and
  coverage with `preview(target=mask)` before calling `generation(start)`.
  Describe what should appear inside the mask and preserve unrelated
  masks and layers. For **outpainting**, put both part of the source
  and the transparent extension area inside the bbox. UniCanvas derives
  the draw mode from the bbox contents and pose. The actual mask
  distinguishes a local edit inside a fully covered bbox from a full
  image edit. For panoramas, use the camera to frame the generation.
  Keep unrelated layers in place. For an object that does not need close
  integration with the scene, consider [generating it on its own layer](#generate-a-separate-object).
- Use `edit_references(get)` for Edit-model inputs. Check `supported`,
  `limit`, `use_layers_as_reference`, and `slots`. `set` replaces
  the list. `append` adds to it. `remove(index)` removes a slot,
  `move(index,to_index)` reorders it, and `clear` empties it. Each
  additional input can be an existing raster `layer_id`, a file accessible
  by `path` on the ComfyUI host, or the original client-local file as
  `name` + `data_url`. Follow [Source file transfer](editor.md#source-file-transfer).
  Use an existing `layer_id` when the supplied reference is already a layer.
  Use `edit_references` directly for a file supplied only as a reference.
- When **Use Layers as Reference** is enabled
  (`use_layers_as_reference:true`), the current canvas content in the
  generation area is already supplied as the first reference in the
  standard Edit path. Add only extra images. UniCanvas handles
  model-specific ordering. Qwen Image 2.1 masked inpaint places the
  built-in canvas input after the uploads, and an empty canvas supplies
  no image reference. The zero-based indices in `edit_references`
  address the extra uploads. Re-read `get` after setting the bbox,
  mask, and upload order. Use the returned `slots[].prompt_name` for
  extra images in the prompt.
  Check the reported `limit`, which can depend on Use Layers. Use
  `preview(target=reference, reference_index=…)` to inspect an uploaded
  slot. With linked VNCSS Config references, pass
  `use_uploaded_references:true` to `generation(start)` when the user
  wants the MCP reference list used for that run.

### Review references between Edit passes

- Before every new Edit generation, call `edit_references(get)` and check
  each slot against the current request and the visible canvas in the bbox.
  Preview any slot whose contents are uncertain. Keep references that still
  serve a purpose, such as a separate character sheet or style reference.
- When an accepted result supersedes a sketch or earlier version, remove its
  obsolete reference slot with `edit_references(remove, index=…)`. Do this
  when verifying the accepted result, or during preparation if the stale
  slot is first noticed before the next run. For example, after accepting a
  generated Christmas tree made from a schematic tree, remove the schematic
  tree from the extra uploads. With **Use Layers** enabled, the new visible
  tree in the working image is already part of the built-in canvas reference
  (reference 1 in the standard Edit path). Leave the new tree out of the extra
  uploads unless the user explicitly wants it as a separate reference.
- Remove only positively identified, superseded slots. Keep an earlier
  version when the user wants it for this edit. Use targeted `remove` calls and
  keep unrelated references and canvas layers intact. After removals, read
  `edit_references(get)` again and use the current `slots[].prompt_name` in the
  prompt. Slot indices and prompt labels can shift, especially for Qwen
  Image 2.1 masked inpaint, which orders the built-in canvas after uploads.

## Start a job and deliver the result

1. Resolve a blocking draft only if the user's request authorizes doing
   so. For an Edit model, finish the reference review before starting.
   Call `generation(start)` with the latest revision and keep its
   `job_id`. If submission is ambiguous, inspect status before attempting
   another start.
2. Call `generation(status, job_id)` until `running:false` and check
   `stage` and `message` for the outcome. On a stop request, call
   `stop` for that job and wait for the lock to clear. Preparation
   already locks document edits. Navigation, preview, and status remain
   available. Available parameter changes apply to the next run.
3. Call `inspect` and preview new candidate IDs with
   `preview(target=staging, staging_id=…)`. `select` sets the active
   candidate. `visibility` toggles it. `discard` removes one. `accept`
   places the specified candidate as a layer and clears all others.
   Keep the candidates staged when the user asks to see options or
   retains the choice. Accept a verified candidate when the user wants
   the finished result placed, delegates the choice, and has no
   unrelated candidates that would be lost. For a masked result, apply the
   fit check below before acceptance. Verify the result on the canvas.
   Use `document(save)` or `export` when needed.

### Check fit before accepting a masked result

1. After each masked generation, compare `preview(target=staging)` with
   the mask and the requested composition. The intended object should fit
   completely. Check for output past the boundary, a silhouette that
   collides with the boundary, and parts already clipped in staging. An
   inpaint result with zero pixels outside the mask can still have a
   clipped head, foot, or other part.
2. If no candidate fits, leave the failed candidates unaccepted. Check the
   mask's size and placement against the whole expected object. If the
   available space looks adequate, start another generation using the
   same mask. If the mask is too small, enlarge it before retrying.
3. After **two or three consecutive generations** with no fitting candidate
   on the same mask, enlarge it before the next attempt even if its
   previous dimensions looked adequate. Expand the actual painted mask
   where the object needs room and verify it again at full opacity. Use a
   larger filled rectangle when the final contour is unknown. Expand the
   bbox as needed so it contains the enlarged mask. If staging blocks that
   change, discard only the failed candidates from this edit and preserve
   unrelated candidates. If the mask cannot be enlarged within the requested
   edit area, report the conflict before expanding into other content.

### Generate a separate object

Use this route when the object can be placed as an independent foreground
layer. A close match to scene lighting, contact shadows, or occlusion may
call for inpainting in the scene instead.

1. Record the destination on the original image in world coordinates.
   Use `view(bbox)` to place the generation area over empty canvas space
   with room for the full silhouette. Verify the area with `preview(target=bbox)`.
2. Use native `generation` with a compatible model. If it supports
   transparent output, ask for an isolated object on a transparent
   background. Otherwise, use a plain background that separates cleanly
   from the object. Preview the candidate and accept a complete object as
   its own raster layer.
3. If the accepted layer still has a background, use SAM on **that layer**
   only. Place foreground and, if needed, background points with `sam(points)`.
   Run `sam(segment)`, check `preview(target=sam)`, then use `sam(apply)` to
   keep the object and remove its background. Verify its transparency.
4. Use `layer(move)` with the accepted `layer_id` and a world-pixel
   `dx/dy` to place the cutout over the original image. Check the composite
   at the destination and keep the object on its separate layer.

## AI operations on layers

- `enhance_layer(remove_bg, layer_id)` targets an unlocked raster.
  Background removal uses `settings.remove_bg_model`. Supported methods
  include `birefnet`, `rembg`, `edit` (Qwen Edit 2.1), and `sam3`.
  The `prompt` parameter supplements the Edit removal instruction.
  The `sam3` method opens interactive segmentation. Use `sam(points)`,
  `segment`, `preview(target=sam)`, and `apply` to complete it.
  Verify transparency. Use native generation for a request to add or
  replace the background.
- `enhance_layer(color_match)` matches to visible layers below, with
  other visible layers as a fallback. Pass `method` as `local_lab`
  (default), `mkl`, `hm`, `reinhard`, `mvgd`, `hm-mvgd-hm`,
  `hm-mkl-hm`, or `reinhard_lab_gpu`. `strength` is 0–10.
  `auto_name` derives a raster layer name from its contents.
  Use `layer(update, name=…)` for an exact requested name.
- **Ming Image.** Preview a nonempty source raster with
  `preview(target=layer, layer_id=…)`. Choose a layer other than the
  panorama base. Ask for the count if the user has neither specified a
  number nor enumerated the layers. `models(decompose_assets)` reports
  `max_layers` (up to 16 in the current schema) and `missing_nodes`.
  Report missing nodes as a dependency. Prepare exactly `layer_count`
  English `{name, description}` objects ordered front to back.
  Preserve user-specified instructions and add only visible details.
  Send `decompose_layers(start, layer_id, layer_count, layers, revision)`
  using the source preview's revision.
- If `selection_required` names roles, ask the user to choose a variant
  for each one and show installed state and sizes from the catalog.
  Pass the selected `model` and `encoder`. If the selected pair needs
  downloads, use `models(install_decompose, model, encoder)` once
  authorized. The server selects the VAE. Report the queued download
  and return without waiting for it. When the user returns to decompose
  the image, verify the assets, refresh the preview, and start the job.
  Use `decompose_layers(status | stop, job_id)` for follow-through.
  On success the layers are placed automatically and `status` returns
  `layer_ids`.

## Pose Studio and PoseScript

For a person in a particular pose, inspect the user's reference and match the
visible action, contact points, silhouette and camera. A character reference
supplies appearance during generation. Set the mannequin separately. A single
image leaves depth ambiguous. Review the hand and limb positions from an angle.

- Choose a `pose` layer or create one with `layer(add, layer_type=pose)`.
  `pose(open, layer_id)` opens the live editor. `pose(inspect)` reports
  actual joint names and angles. Use `pose(prompt, prompt=…)` to make a
  pose from text through PoseScript. Use
  `pose(joint, joint=…, rotation=[x,y,z])` for exact joint angles in
  degrees, with a joint name from inspection.
- `pose(character, reference=…)` accepts `{layer_id}` for an existing
  raster or a PNG/JPEG/WebP from a host `path` or `name` + `data_url`.
  For a local attachment, follow [Source file transfer](editor.md#source-file-transfer).
  Omitting `reference` clears the character binding. Use
  `pose(undo | redo)` for pose history, `save` to commit, and
  `cancel` to close and discard the edit. Keep the live pose layer
  when the user needs an editable rig.
- Rendering the character from a pose requires a character reference and
  a compatible UniCanvas model. Check the live capabilities. Current
  compatible families include Flux Klein and Qwen Edit 2.1. To target
  one of several pose layers, make it active, visible, and intersecting
  the bbox. Then use native `generation` and review staging. A request
  to set the pose is satisfied by the pose edit itself. The MCP has no
  commands for the animation timeline or pose-library publishing.

### Review one pose on the canvas

1. Use `pose(list)` to find pose layers. Work on one open layer and the active
   mannequin. Use `pose(context, geometry=true)` after binding the reference.
   Read the primary PNG, `pose_revision`, `rotations`, `joints`, `tips`, `hands`,
   `bounds` and `feedback`. Model positions use cm before character transforms.
   +X points to the character's left, +Y up and +Z forward. Pixel coordinates
   start at the top left of the primary PNG. Its `bounds` are the generation
   bbox in world pixels. The native layer's `pose_rect` can differ. For a PNG
   point (u,v), use `bounds.x + u * bounds.width / image_size[0]` and the
   corresponding Y formula to place it on the canvas.
   Compare the composite to the `scene` image without the active pose layer.
   Decide how much room the person needs from the requested shot, the floor,
   nearby figures, furniture and perspective. For a seated person align the
   hips to the seat and check where the feet land. Preserve the user's bbox.
2. Use `pose(inspect, picks=[[x,y]])` for surface anchors. For a closer look
   pass `view` with relative `yaw`, `pitch`, a zoom multiplier and a `focus`
   point. Keep that view when picking. Reuse the exact returned `anchor` with
   `triangle` and `weights`. Other points are `{"bone":"hand_r"}`,
   `{"tip":"index_03_r"}` or a fixed `{"cm":[x,y,z]}`. Send pairs of points in
   `measure`, pairs of different bone names in `clearance`. Negative skin gaps
   indicate possible overlap. Null means no nearby sample was found.
3. Pass the current canvas `revision` and copy `pose_revision` into
   `edit.revision`. Use `solve` for a temporary candidate. The primary PNG
   comes first, then images in `review_views` order. The comparison shows the
   original on the left. `views` accepts `angle`, `left_hand`, `right_hand`,
   `profile` and `back`. Each trial starts at the current live pose.
4. Inspect `feedback.goals`, `fingers`, `contacts`, `locks`, `comfort`, `screen`,
   `search` and `frame`. Show the images as an unsaved preview. If a goal is
   missed, adjust the target or allowed joints and solve again. For a preview
   request stop here. To commit the reviewed result, use `prepare` with the
   same session, layer, canvas revision and `solution_id`. Omit edits and
   constraints. This closes the editor. Only the latest successful solution
   for the unchanged session is available for up to 15 minutes. Verify with
   `status(include_preview=true)` and a canvas preview. Save the canvas document
   separately when requested.
5. For an immediate correction inside the editor use `edit` with an edit
   object. Set `require_contact:true` to keep a missed contact from applying.
   `reset` restores the active rig to rest. A direct `prepare` with one edit
   runs the solve and commits only if successful. Check `preview_only`.

Example of moving a wrist while keeping one foot fixed

```json
{
  "action": "solve",
  "session_id": "current-session",
  "layer_id": "current-layer",
  "revision": 12,
  "edit": {
    "revision": "current-pose-revision",
    "goals": [{
      "point": {"bone": "hand_r"},
      "delta_cm": [0, 2, -1],
      "joints": ["upperarm_r", "lowerarm_r", "hand_r"]
    }]
  },
  "locks": {"chains": ["foot_l"]},
  "views": ["angle", "right_hand"]
}
```

### Controls for matching a reference

- `edit.local` sets individual XYZ rotations in degrees. `shift_cm` moves the
  pelvis and `roll_deg` turns the forearm on side `l` or `r`. Set `goals`
  with an attached `point` and movable ancestors in `joints`. Use `to` for
  another point, `delta_cm` for an offset, or omit both to pin the starting
  position. `pole_cm` steers an elbow or knee. A movable wrist allows
  `direction` from wrist to fingertip. Default tolerance is 0.25 cm.
- A complete `rotations` map resets omitted joints, relaxing the arms and
  fingers. For a full PoseScript proposal use `prompt` on `solve`. The
  RenDot form `items:[{id, edit}]` also accepts `rotations` or `pose` in
  place of the edit. Use the layer ID for the item ID.
- A full shoulder, elbow and wrist chain enables local hand search. For a
  specific intent use `hands` with `hand`, `palm_normal` or `finger_direction`.
  Limit `rotation_freedom_deg` and `elbow_freedom_deg` as needed. Use
  `thumb_above_pinky`, `tilt_deg`, `elbow_box_px`, `avoid_mouth` or minimum
  screen gaps only when the shot requires them. Lock unaffected `bones`,
  `chains` or attached `points`.
- Use `fingers` with `tip`, `curl` and `spread` from 0 to 1. Set `against`
  to a bone name to stop at the surface. A goal between a fingertip or skin
  anchor and a different picked triangle accepts `gap_cm` for clothing.
  Check `contacts` with `from`, `against`, optional `whole_hand`, `parts`,
  `gap_cm`, `tolerance_cm` and `min_area_cm2`. Skin distances and patch areas
  are sampled estimates. Check the actual images.
- A new layer's first solve estimates free space from transparency and local
  detail. Check the result against the scene. Use `frame.region` with
  `x,y,width,height` in world pixels for the space the body should occupy.
  For close-ups allow the full body to extend beyond the bbox. Check the
  visible crop in the primary PNG. Avoid assuming a fixed body height or
  aspect ratio. On an existing layer omit `frame` to keep placement, or
  use `auto_frame:true` to recalculate. Use `auto_frame:false` to keep a
  manually placed new mannequin. Optional margins are fractions of the bbox
  and offsets are world pixels. A distant placement may move the pose layer
  to keep the camera facing the subject.
- For a requested facial expression, page through `emotions` using `next_offset`.
  Supply an exact `preset` or a custom `emotion` on `solve` or `prepare`.
  For a face-only request send `edit` with just its revision. Inspect `draft`.
  The expression is added to the generation prompt. The preview shows the rig.

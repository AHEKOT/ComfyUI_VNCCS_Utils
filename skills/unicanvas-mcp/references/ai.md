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
- **Inference Scale** (`settings.inference_scale`) defaults to `1.0`
  for most models. Preserve the editor's configured scale for those
  models. For **Qwen Image 2.1** (`qwen_image21`, including Turbo),
  the default is `2.5`. Before the first attempt for an image, if the
  current scale is below `2.5`, set it to `2.5` and tell the user.
  Keep values at or above `2.5` as configured. If a linked config owns
  the scale, use its reported settings and tell the user if the required
  adjustment cannot be made through MCP.
- **Out of memory (OOM).** If generation fails with a confirmed OOM,
  you may retry at an Inference Scale that is exactly `0.5` lower than
  the failed attempt. Use one decrement per retry and stay within the
  supported range. Keep the same model, bbox, prompt, references, and
  other parameters. Use the reduced scale for this retry sequence,
  including Qwen Image 2.1. Report the reduction and final scale.
  Stop this recovery path if a half-step would be outside the supported
  range or the failure is unrelated to memory.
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
  pixels with the bbox. For **inpainting**, create a visible mask over
  the intended region with native paint or SAM `to_mask`. Check it with
  `preview(mask)` and describe what should appear there. Check other
  visible masks for unwanted coverage within the bbox and preserve
  their existing pixels. For **outpainting**, put both part of the source
  and the transparent extension area inside the bbox. UniCanvas derives
  the draw mode from the bbox contents and pose. The actual mask
  distinguishes a local edit inside a fully covered bbox from a full
  image edit. For panoramas, use the camera to frame the generation.
  Keep unrelated layers in place.
- Use `edit_references(get)` for Edit-model inputs. Check `supported`,
  `limit`, `use_layers_as_reference`, and `slots`. `set` replaces
  the list. `append` adds to it. `remove(index)` removes a slot,
  `move(index,to_index)` reorders it, and `clear` empties it. Each
  additional input can be an existing raster `layer_id`, a path on the
  host, or `name` + `data_url`.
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

## Start a job and deliver the result

1. Resolve a blocking draft only if the user's request authorizes doing
   so. Call `generation(start)` with the latest revision and keep its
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
   unrelated candidates that would be lost. Verify the result on the
   canvas. Use `document(save)` or `export` when needed.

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

- Choose a `pose` layer or create one with `layer(add, layer_type=pose)`.
  `pose(open, layer_id)` opens the live editor. `pose(inspect)` reports
  actual joint names and angles. Use `pose(prompt, prompt=…)` to make a
  pose from text through PoseScript. Use
  `pose(joint, joint=…, rotation=[x,y,z])` for exact joint angles in
  degrees, with a joint name from inspection.
- `pose(character, reference=…)` accepts `{layer_id}` for an existing
  raster or a PNG/JPEG/WebP from a host `path` or `name` + `data_url`.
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

# VNCCS Flow MCP reference

## Connect and inspect

Use the names exposed by the connected client. Its server prefix can vary.
Both addresses reach the same editors. Use one connection per task.

| Streamable HTTP path | Discovery with `{}` | All Flow actions |
| --- | --- | --- |
| `/vnccs/mcp` | `vnccs_sessions` | `vnccs_flow` |
| `/vnccs/unicanvas/mcp` (legacy) | `unicanvas_sessions` | `unicanvas_flow` |

If tools are unavailable, check **Settings → VNCCS → MCP → Enable** and
**Connection config…** on the intended ComfyUI instance. Reconnect the client.
Keep bearer tokens out of chat. If no matching session is listed, check that
the node is open on that instance. Rediscover the session after a reload.
Filter `sessions[]` by `mode: "flow"` and `ready: true`. Several nodes on
the same page can report `foreground: true`.

Every Flow call takes `session_id` and `action`. Substitute current values
in the examples.

```json
{"session_id":"SESSION_ID","action":"inspect"}
```

- `revision` guards writes against concurrent changes.
- `refs` identifies cached outputs. Check `full`, `portrait`, `head`,
  `body` and `detail_N` as needed. Treat cache IDs as opaque. `layers`
  contains actual output arrays with `name`, `role` and `rect`.
- `models` stores the stage choices. An empty string explicitly selects
  Standard. An absent Body choice inherits Head. An absent Details choice
  inherits Body, then Head. The final fallback is Standard. Use `standard`
  in the `model` argument and plan keys. Current selections alone cannot
  prove which model produced earlier pixels.
- Look up Head or Body drafts at `plans[stage][model]["0"]` and individual
  detail drafts at `plans.detail[model][String(parent)]`. Recheck the
  matching profile and parent after analysis.

## Preview

| `stage` | Other arguments | Returned image |
| --- | --- | --- |
| `full` | None | Full pose before separation |
| `head` | `index` | One output from `layers.head` |
| `body` | `index` | One output from `layers.body`, including the guide |
| `detail` | `parent`, `index` | One child from `layers.detail_N` where N is the parent index |
| `result` | None | Composite with current visibility when `complete: true` |

```json
{"session_id":"SESSION_ID","action":"preview","stage":"detail","parent":2,"index":0,"max_side":1536}
```

All indices start at zero. Always take `parent` from the **current**
`layers.body` array. Plan positions can differ because discarded slots
disappear, guide slots merge and bilateral slots can produce two outputs.
Look at the MCP image content. `max_side` accepts 64–2048, default 1024.
Returned `width` and `height` describe the original image. Compare `rect`
values only within the same coordinate space. Thumbnail scales vary.

Flow MCP cannot preview the raw portrait. For a manual Head plan use the
same portrait supplied in chat or its existing layers. If neither is
available, offer local analysis of the saved portrait or request the
matching image for manual review. The full pose cannot verify portrait
details. Creating a character, drawing poses, changing visibility, moving
layers, inpainting and restoring cached outputs by ID are unavailable here.

## Submit one job

`analyze` and `generate` accept `head` with a saved portrait, `body` with
a completed Head and full pose, or `detail` with a completed Body. Provide
one `parent` for `detail`. Passing `model` selects and saves the profile for
that stage. There is no separate model switch action. Valid profiles are
`standard`, `turbo` and `turbo_v2`. Respect the user's selection and
download constraints. Generation may automatically download missing weights.
Flow MCP exposes no separate LoRA, encoder, sampler, seed, steps or CFG controls.

Example analysis when the upper garment is at Body index 2

```json
{"session_id":"SESSION_ID","action":"analyze","stage":"detail","parent":2,"model":"turbo_v2","revision":21}
```

After reviewing the saved plan, use the latest revision

```json
{"session_id":"SESSION_ID","action":"generate","stage":"detail","parent":2,"model":"turbo_v2","revision":23}
```

For manual plans and corrections, see [example calls](examples.md).
`generate` with `layers` also stores the supplied plan. A failed generation
can leave an updated draft alongside old pixels.

| Successful operation | Effect |
| --- | --- |
| `analyze` | Replaces the draft for one profile and input. Keeps pixels. |
| `generate(head)` | Replaces portrait layers and resets the face-base detail. Preserves Body and its other details. |
| `generate(body)` | Replaces Body, clears all details and their drafts. Read fresh parent indices. |
| `generate(detail)` | Replaces one parent's details. The model selection applies to the Details stage. |

Generation resets hidden layer selections. Account for any requested visibility
before rerunning a stage.

## Monitor and recover

1. Obtain the latest `revision` from `inspect` before a write. If `running`
   is true, wait for the current job unless cancellation was requested.
   A start response only confirms submission.
2. Poll `inspect` with pauses, backing off during long loads. A slow first
   model load alone is no reason to stop. After a request timeout, disconnect
   or revision conflict, inspect again before retrying. Avoid duplicate jobs.
3. When idle, check the `error` flag and `status` text. Verify the new draft
   or the updated result and layer list. Investigate each `Skipped empty layers`
   warning. If every detail is empty, Flow can retain the input. Recheck
   indices and inspect the actual images.
4. Before stopping, check that the active operation is the intended one.
   `stop` targets the current session job without a `job_id`. Verify idle state.

```json
{"session_id":"SESSION_ID","action":"stop","revision":24}
```

When authorized and the composition is complete, call `export` once and
wait for completion through `inspect`. The editor initiates a browser
download of `VNCCS-Flow.psd`. Hidden layers remain hidden in the PSD.
The server returns no local path or proof of a completed disk write.
Check for an existing download before repeating an interrupted export.

```json
{"session_id":"SESSION_ID","action":"export","revision":30}
```

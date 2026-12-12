---
name: vnccs-flow-mcp
description: >
  Work in the live VNCCS Flow node through MCP to plan, run, inspect or repair
  character decomposition with Ming or Tachie, align portrait layers with the
  body, and export layered PSDs for Live2D. Use for VNCCS Flow Head, Body,
  Details and Result tasks. Canvas editing belongs to the UniCanvas skill.
---

# VNCCS Flow MCP

Work on the character already in the intended node. For a full pass, deliver
a grouped PSD with independently movable parts that preserve the character's
silhouette, features and overlaps when assembled. Rigging happens downstream.

## Start from the current state

1. Read the [MCP reference](references/mcp.md). Call `vnccs_sessions` with
   `{}` and select a ready `flow` session. Call `vnccs_flow` with
   `action: "inspect"` and its full `session_id`. Resolve ambiguity using
   the node ID, character name and preview before asking the user.
2. Check the active job, `refs`, `models`, `plans` and actual `layers`.
   View `preview(full)` and the relevant available layers. Record the current
   indices, result references and affected plans to distinguish old output
   from new output. References alone provide no rollback.
3. For diagnosis, use read-only calls. For repairs, find the earliest faulty
   output and retry the narrowest affected scope. Preserve successful work.
   **Replacing Body clears every Details result and plan.** If that loss
   exceeds the user's authorization, explain it and obtain approval first.
4. Before planning, read the [layer guide](references/layers.md). Adapt the
   [example calls](references/examples.md) to the actual anatomy, clothing,
   pose, occlusion and model. Use the connected server's schema if it differs.

## Choose how to plan

- **Agent-authored plan.** When asked to choose and describe the layers
  yourself, study the available images and write English captions. Supply
  `layers` directly to `generate`. Skip local `analyze`.
- **Local planner.** Run `analyze` for the intended stage, model and parent.
  Wait for completion and inspect the saved draft. Check coverage, order
  and wording against the image. Omit `layers` to generate from that exact
  reviewed draft, or send the entire corrected array. Preserve user edits.
  Reanalysis overwrites the draft for that input and profile.
- **Review and authorization.** For a plan-only request, show the draft in
  chat or perform the requested local analysis. MCP has no action to save
  a manual draft without generating. Show the ordered groups, exclusions
  and editable captions before generation. Wait for approval unless the
  user already authorized execution, including an autonomous end-to-end run.
- **Planner comparison.** Retain the successful manual plan before running
  local analysis. Compare the new draft against the same source. Distinguish
  assignment errors from poor pixel separation. Keep successful pixels
  intact when only evaluating a draft.

## Full pass

| Stage | Check before moving on |
| --- | --- |
| Head | Decompose the saved portrait. Check eyes, brows, mouth, hair and `Head (Source Base)`. Reuse a good existing Head. |
| Body | Decompose the full pose. Check the head guide, complete arms, upper garment, separate lower garment, legs with feet and other visible groups. Resolve cross-group leakage before Details. |
| Details | Use actual `layers.body` indices. Refine the portrait base and ears through the guide index when applicable. Process every `part` individually, preserving indivisible parts losslessly. Inspect each result. |
| Result | Compare `preview(result)` with the full pose and isolated layers. Inspect the chin, neck, collar, limb joints, hem, feet and hair transitions. Export when requested. |

After each write poll `inspect` until `running: false`. Check `error`,
`status`, the relevant `refs` and actual output. **Visually inspect the
layers.** `complete: true` only checks for details on non-guide parents.
Ears can still be fused to the face, and an empty detail pass can return
the original parent.

## Recover and report

Trace the first visible defect from source through plan, isolated output
and assembly. Change one likely cause per attempt. Retry only the affected
stage or parent within the authorized scope. If an attempt fails, reconsider
boundaries, depth and visibility. Stop when no new evidence supports another
attempt or the user's budget is reached. Explain the specific remaining issue.

Report stages actually run, known model choices, reused outputs, images
inspected, unresolved defects and PSD status. Distinguish observation from
inference. A single successful character does not establish reliability
across other designs.

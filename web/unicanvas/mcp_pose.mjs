/** UniCanvas adapter for RenDot-style mannequin inspection, temporary solves and reviewed commits. */
import { poseAtPanoramaCamera } from "./pose_state.mjs";
import { PoseSurface, RAD, restore, snapshot } from "./mcp_pose_surface.mjs";
import { fullPose, PoseEdit, rememberLocks } from "./mcp_pose_edit.mjs";
import { HandSearch } from "./mcp_pose_search.mjs";
import { sceneSample } from "./mcp_pose_placement.mjs";
import { PoseView, review } from "./mcp_pose_view.mjs";

const revisions = new WeakMap(), solutions = new WeakMap(), prepared = new WeakMap();
const token = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
const angles = b => [b.rotation.x / RAD, b.rotation.y / RAD, b.rotation.z / RAD];
const rotations = bones => Object.fromEntries(bones.map(b => [b.name, angles(b)]));

// Built-in RenDot / VNCCS Emotion Studio safe names, natural prompts and tags.
// An installed Emotion Studio can supply additional presets, including older tag-only entries.
async function emotionCatalog() {
  const defaults = await fetch(new URL("./pose_emotions.json", import.meta.url));
  if (!defaults.ok) throw new Error("Could not load the pose expression catalog.");
  const catalog = new Map(Object.entries(await defaults.json()));
  const response = await fetch("/vnccs/get_emotions", { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (response?.ok && response.headers.get("content-type")?.includes("application/json")) {
    for (const category of Object.values(await response.json())) {
      if (!Array.isArray(category)) continue;
      for (const entry of category) {
        const preset = entry?.safe_name;
        if (typeof preset !== "string" || !preset.trim()) continue;
        const natural = typeof entry.natural_prompt === "string" ? entry.natural_prompt.trim() : "";
        const tags = typeof entry.description === "string" ? entry.description.trim() : "";
        if (natural || tags) catalog.set(preset, [natural || catalog.get(preset)?.[0]
          || "The character expresses " + preset.replaceAll("-", " ") + ".", tags]);
      }
    }
  }
  return new Map([...catalog].map(([name, [text, tags]]) => [name, tags ? text + "\n\nEmotion Tags: " + tags : text]));
}

export async function poseEmotions(offset = 0) {
  const catalog = await emotionCatalog();
  const items = [...catalog].slice(offset, offset + 40).map(([preset, description]) => ({ preset, description }));
  return { items, total: catalog.size, next_offset: offset + items.length < catalog.size ? offset + items.length : null };
}

export function poseList(w, offset = 0) {
  const layers = w.layers.filter(l => l.type === "pose");
  const items = layers.slice(offset, offset + 40).map(l => ({ id: l.id, layer_id: l.id, name: l.name,
    visible: l.visible, locked: l.locked, character: l.pose.character?.source ?? null, bounds: l.pose.rect,
    open: w.poseEditor?.layer === l && w.poseEditor.visible }));
  return { items, total: layers.length, next_offset: offset + items.length < layers.length ? offset + items.length : null,
    bones: w.poseEditor?.studio?.viewer?.boneList?.map(b => b.name) || [], version: String(w.canvasId ?? w.node.id) };
}

// The camera adopted by Save differs between standalone and embedded editors.
function framing(editor) {
  return editor.host.standalone ? editor.snapshotViewerCamera() : editor.layer.pose.viewport;
}

function poseRevision(editor) {
  const { studio, layer } = editor, v = studio.viewer;
  const mesh = v.skinnedMesh;
  mesh.updateMatrix();
  const key = JSON.stringify([studio.activeCharacterId, studio.activeTab, studio.meshParams, studio.exportParams,
    mesh.matrix.elements, mesh.geometry.attributes.position.version, mesh.geometry.index.version,
    editor.host.bbox, layer.pose.rect, layer.pose.viewport, framing(editor), layer.pose.studio?.characters, layer.pose.expression,
    v.boneList.map(b => [...b.position.toArray(), ...b.quaternion.toArray()])]);
  const prior = revisions.get(studio);
  if (prior?.mesh === mesh && prior.key === key && prior.character === layer.pose.character
      && prior.session === editor.host.poseEditSession) return prior.id;
  const id = token();
  revisions.set(studio, { id, key, mesh, character: layer.pose.character, session: editor.host.poseEditSession });
  return id;
}

export function poseInfo(editor, layer) {
  const studio = editor?.layer === layer ? editor.studio : null;
  return { layer_id: layer.id, open: Boolean(studio && editor.visible),
    character: layer.pose?.character?.source ?? null,
    ...(studio?.viewer?.skinnedMesh?.skeleton && { pose_revision: poseRevision(editor) }),
    joints: (studio?.viewer?.boneList || []).map(b => ({ name: b.name, rotation: angles(b) })) };
}

export function poseStatus(w, layer, include) {
  const last = prepared.get(layer);
  if (!last) return { state: "idle", layer_id: layer.id };
  if (last.key !== w.poseEditKey(layer.pose)) throw new Error("The saved pose changed. Inspect the layer again.");
  return { ...last.result, ...(include && { image: last.image }) };
}

function commit(editor, candidate, close) {
  const { host, layer, studio } = editor, v = studio.viewer;
  const { viewport, state, feedback, image } = candidate;
  if (!studio.isAnimationMode()) v.recordState();
  if (candidate.expression) layer.pose.expression = candidate.expression;
  restore(v.skinnedMesh.skeleton.bones, state);
  v.skinnedMesh.updateMatrixWorld(true);
  v.skeleton.update();
  v.updateIKEffectorPositions("all");
  v.updatePoleTargetPositions();
  studio.hideHandControlPopover();
  studio.updateRotationSliders();
  if (close) {
    layer.pose.rect.x = candidate.rect.x;
    layer.pose.rect.y = candidate.rect.y;
    layer.pose.viewport = viewport;
    editor.applyViewerCamera(viewport);
    editor.refreshWall();
  }
  v.requestRender();
  studio.commitViewerPoseToCurrentEditor({ syncOptions: { skipCapture: true, skipCaptureUpload: true } });
  solutions.delete(studio);
  if (close) host.finishPoseEdit(true);
  else editor.commit();
  const result = { layer_id: layer.id, id: layer.id, pose_revision: poseRevision(editor),
    bounds: { ...host.bbox }, pose_rect: { ...layer.pose.rect },
    preview_only: false, state: close ? "ready" : "editing", open: !close, feedback, draft: layer.pose.expression || {} };
  if (close) prepared.set(layer, { key: host.poseEditKey(layer.pose), result, image });
  return { ...result, image };
}

function verifyEditor(editor) {
  const { host, layer, studio } = editor;
  if (!editor.initialized || !editor.visible || !studio.viewer.isCaptureReady() || host.poseEditSession?.layerId !== layer.id
      || !poseAtPanoramaCamera(layer, host.panorama) || studio._poseDataRestorePending || studio._poseDataRestoreError
      || studio._morphSolveInFlight || studio._pendingMorphSolve || studio._morphLoadTasks?.size || studio._morphWorkerFailed
      || studio._switchingCharacter || studio._animationCacheRestorePending || studio._isSyncing || studio.animationState?.playing) {
    throw new Error("Open the pose layer and wait for Pose Studio to be ready.");
  }
}

export async function poseRequest(editor, args, assertCurrent) {
  verifyEditor(editor);
  const { host, studio, layer } = editor, v = studio.viewer;
  const { action, solution_id, items } = args;
  const item = items?.[0] ?? args;
  if (items && (items.length !== 1 || item.id !== layer.id || args.edit || args.rotations || args.prompt || args.preset || args.emotion)) {
    throw new Error("Supply one item for the selected pose layer.");
  }
  const before = poseRevision(editor);
  const ensure = () => {
    assertCurrent();
    verifyEditor(editor);
    if (editor.layer !== layer || editor.studio !== studio || poseRevision(editor) !== before) {
      throw new Error("Pose or camera changed. Inspect again.");
    }
  };
  if (solution_id) {
    if (!["prepare", "save"].includes(action) || Object.keys(args).some(k =>
      !["session_id", "action", "layer_id", "id", "version", "revision", "solution_id", "include_preview"].includes(k))) {
      throw new Error("A reviewed solution already includes the pose, camera and constraints.");
    }
    const candidate = solutions.get(studio);
    if (!candidate || candidate.id !== solution_id || candidate.expires < Date.now() || candidate.before !== before
        || candidate.revision !== host._mcpRevision) throw new Error("Missing, expired or changed solution. Solve again.");
    ensure();
    return commit(editor, candidate, true);
  }
  const optimize = ["solve", "prepare"].includes(action);
  const placement = args.frame ?? (optimize && host.poseEditSession.isNew ? {} : undefined);
  const write = ["edit", "prepare", "reset"].includes(action);
  const prompt = items ? item.pose : args.prompt;
  const edit = item.edit;
  if ((item.preset || item.emotion) && (!optimize || (item.preset && item.emotion))) {
    throw new Error("Choose one preset or custom emotion on solve or prepare.");
  }
  if (edit && edit.revision !== before) throw new Error("Stale pose_revision. Read pose context again.");
  if (action === "context" && (items || edit || item.rotations || prompt)) throw new Error("Context cannot edit a pose.");
  if (args.view && (write || optimize)) throw new Error("Use view for inspection only. Use views for solve.");
  if (!optimize && (args.frame || args.hands)) throw new Error("Use solve for framing or a hand search.");
  const modes = [edit, item.rotations, prompt].filter(Boolean).length;
  if (modes > 1 || ((optimize || action === "edit") && !modes) || (action === "reset" && modes)) {
    throw new Error("Choose exactly one of edit, rotations or pose.");
  }
  if (edit && !Object.keys(edit.local || {}).length && !Object.keys(edit.roll_deg || {}).length && !edit.shift_cm
      && !edit.goals?.length && !edit.fingers?.length && !placement && !args.hands?.length && !item.preset && !item.emotion) {
    throw new Error("Provide a pose change.");
  }
  if (item.rotations && !Object.keys(item.rotations).length) throw new Error("Provide at least one rotation.");
  if (action === "solve") solutions.delete(studio);
  const base = { id: layer.id, layer_id: layer.id, open: true, pose_revision: before, bounds: { ...host.bbox }, pose_rect: { ...layer.pose.rect },
    character: layer.pose.character?.source ?? null, character_layer_id: layer.pose.character?.layerId ?? null,
    character_id: studio.activeCharacterId, draft: layer.pose.expression || {}, version: String(host.canvasId ?? host.node.id) };
  if (action === "context" && !args.geometry && !args.include_preview) return { ...base, rotations: rotations(v.boneList) };
  let generated, expression;
  if (item.preset || item.emotion) {
    const emotion = item.preset ? (await emotionCatalog()).get(item.preset) : item.emotion.trim();
    ensure();
    if (!emotion) throw new Error("Choose a preset from emotions or a nonempty expression.");
    expression = base.draft = { preset: item.preset || "", emotion };
  }
  if (prompt) {
    if (!optimize || !prompt.trim()) throw new Error("Supply a PoseScript prompt on solve or prepare.");
    generated = await studio.generatePoseFromPrompt(prompt.trim(), {
      signal: AbortSignal.timeout(85000), assertTarget: ensure, previewOnly: true,
    });
    ensure();
  }
  const rig = new PoseSurface(v);
  try {
    const original = snapshot(rig.bones);
    const checkLocks = rememberLocks(rig, args.locks);
    if (item.rotations || action === "reset") fullPose(rig, item.rotations || {}, action !== "reset");
    if (generated) {
      fullPose(rig, generated.bones, false);
      rig.bone("Root").position.fromArray(generated.bonePositions.Root);
      rig.refresh();
    }
    const patch = new PoseEdit(rig, edit || {}, v.THREE);
    const makeView = () => new PoseView(rig, layer.pose.rect, framing(editor), args.view, base.bounds);
    const scene = placement && placement.auto_frame !== false && !placement.region ? sceneSample(editor) : null;
    const view = makeView();
    const search = new HandSearch(patch, view, args);
    if (optimize && search.hands.size) {
      // Screen-space constraints should be evaluated in the intended shot.
      if (placement) {
        search.view = makeView();
        search.view.arrange(placement, scene);
      }
      search.run();
      search.view = view;
    }
    const frame = view.arrange(placement, scene);
    const feedback = search.feedback(checkLocks(), frame, !!placement);
    const data = view.describe(args, feedback);
    const views = args.views ?? (optimize ? ["angle", "left_hand", "right_hand"] : []);
    const images = review(editor, view, original, views, optimize && args.compare !== false, action === "context");
    ensure();
    const result = { ...base, ...data, ...images, pose_rect: view.rect, rotations: rotations(rig.bones),
      state: "preview", preview_only: true };
    if (action === "inspect" && !args.geometry) {
      result.joints = rig.bones.map(b => ({ name: b.name, rotation: result.rotations[b.name], ...data.joints[b.name] }));
    }
    if (!write && !optimize) return result;
    if (!feedback.met && (optimize || edit?.require_contact || feedback.locks.moved.length || feedback.comfort.blocked.length)) return result;
    const candidate = { state: snapshot(rig.bones), viewport: view.viewport(), rect: { ...view.rect },
      expression, feedback, image: result.image, before, revision: host._mcpRevision };
    if (write) return { ...result, ...commit(editor, candidate, action === "prepare") };
    candidate.id = token();
    candidate.expires = Date.now() + 900000;
    solutions.set(studio, candidate);
    return { ...result, solution_id: candidate.id };
  } finally {
    rig.mesh.skeleton.dispose();
  }
}

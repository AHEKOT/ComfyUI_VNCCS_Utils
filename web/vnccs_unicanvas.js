/**
 * VNCCS UniCanvas - in-node infinite canvas for SDXL img2img/inpaint.
 */

import { UniCanvasPoseEditor } from "./unicanvas/pose.mjs?v=20261226.1";
import { POSE_ICON, isImageLayer, serializePose, poseGenerationLayer, poseCharacterIssue, mergePoseCache } from "./unicanvas/pose_state.mjs?v=1796980200000";
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { PanoramaOrbitControl, snapAxisAngles } from "./unicanvas/panorama_orbit.mjs?v=1796980200000";
import { DEFAULT_PANORAMA_CAMERA, PANORAMA_MAX_VIEW, PanoramaDocument, normalizePanorama, isPanoramaCandidate, trimPanoramaHistory } from "./unicanvas/panorama.mjs?v=1796980200000";
import { installCustomSelects } from "./shared/custom_select.mjs?v=20261104-scaled-menu";
import { installUniCanvasInputTools } from "./unicanvas/input_tools.mjs?v=1796980200000";
import { canvasRequest, installCanvasDocuments } from "./unicanvas/documents.mjs?v=1796980200000";
import { installUniCanvasLayerTools, compositeBlendModeToPsd } from "./unicanvas/layer_tools.mjs?v=1796980200000";
import { attachUniCanvasMcp } from "./unicanvas/mcp_editor.mjs?v=20261226.1";
import { uniCanvasMcpSetting } from "./unicanvas/mcp_settings.mjs?v=20261226.1";
import { MODEL_MEMORY_ASSET_FIELDS, sharedModelMemory } from "./unicanvas/model_memory.mjs?v=1796980200000";
import { installInferenceScaleEdit, inferenceScaleMegapixels, inferenceScaleFromMegapixels, INFERENCE_SCALE_MP_MIN, INFERENCE_SCALE_MP_MAX, INFERENCE_SCALE_MP_STEP } from "./unicanvas/scale_edit.mjs?v=1796980200000";
import { buildRemoveBgSettings } from "./unicanvas/remove_bg.mjs?v=1796980200000";
import { AUTO_NAME_MODEL_SETTING, AUTO_NAME_MODELS, AUTO_NAME_SETTING, maybeAutoNameLayer, resolveAutoNameModel } from "./unicanvas/naming.mjs?v=1796980200000";
import { pickRenderLodScale } from "./unicanvas/render_lod.mjs?v=1796980200000";
import { loadConfigReferences, resolveConfigDrawSettings } from "./unicanvas/config_bridge.mjs?v=1796980200000";
import {
  EMPTY_CROP,
  TRANSFORM_MODE_LABELS,
  applyHomography,
  cloneQuad,
  cropQuadFromHandle,
  distortQuadCorner,
  dragMeshSurface,
  flipMesh,
  flipQuad,
  frameHandlePoints,
  hitTransform,
  homographyBetweenQuads,
  homographyFromUnitSquare,
  isCornerHandle,
  meshCornersToQuad,
  meshFromQuad,
  moveMeshPoint,
  normalizeTransformMode,
  perspectiveQuadCorner,
  quadCenter,
  rectToQuad,
  rotateQuad,
  rotateQuad3d,
  sampleTransformGrid,
  scaleQuadFromHandle,
  skewQuadCorner,
  skewQuadEdge,
  snapAngle,
  transformDraftBounds,
  translateQuad,
} from "./unicanvas/transform.mjs?v=1796980200000";
import {
  forceUniCanvasPresetModelSettings,
  getUniCanvasPresetModelName,
} from "./unicanvas/presets.mjs?v=1796980200000";
import {
  buildUniCanvasBboxCompositeCanvas,
  installUniCanvasWidgetModes,
  readUniCanvasStandaloneSetting,
  showUniCanvasToast,
  syncUniCanvasStandaloneSidebarTab,
  teardownUniCanvasWidgetModes,
  UNICANVAS_STANDALONE_SETTING_ID,
} from "./unicanvas/modes.mjs?v=1796980200000";
import { UNICANVAS_QWEN21_MODULE } from "./unicanvas/qwen21.mjs?v=1796980200000";
import { installUniCanvasHelpTooltips } from "./unicanvas/help.mjs?v=1796980200000";
import { MODEL_DEPENDENCIES_CSS, checkModelDependencies, disposeModelDependencies } from "./unicanvas/model_dependencies.mjs?v=1796980200000";

// ---------------------------------------------------------------------------
// Staleness gate: keep the tab's extension code in sync with the files on disk
// ---------------------------------------------------------------------------

// ComfyUI tabs live for hours and neither hash navigation nor heuristic HTTP
// caching picks up changed extension files, so a tab can run code that no
// longer matches web/ on disk. Keep the version below and local import queries
// (including the standalone theme in modes.mjs) in sync when updating frontend files.
// This probe fetches the served entry with cache: "no-store", compares
// versions, and reloads the page once when they differ (a sessionStorage guard
// prevents reload loops; matching versions clear it again).
const VNCCS_UNICANVAS_VERSION = "1796980200000";
(() => {
  if (typeof window === "undefined" || typeof sessionStorage === "undefined") return;
  const guardKey = "vnccs-unicanvas-version-reload";
  const checkStaleness = async () => {
    try {
      const res = await fetch(import.meta.url, { cache: "no-store" });
      if (!res.ok) return;
      const served = (await res.text()).match(/VNCCS_UNICANVAS_VERSION = "([^"]+)"/);
      const servedVersion = served ? served[1] : null;
      if (!servedVersion || servedVersion === VNCCS_UNICANVAS_VERSION) {
        sessionStorage.removeItem(guardKey);
        return;
      }
      const lastReload = Number(sessionStorage.getItem(guardKey) || 0);
      if (Date.now() - lastReload < 20000) {
        console.warn("[VNCCS UniCanvas] extension files changed on disk; if the UI still misbehaves, hard-reload with Ctrl+Shift+R");
        return;
      }
      sessionStorage.setItem(guardKey, String(Date.now()));
      location.reload();
    } catch (_err) { /* the probe is best effort */ }
  };
  checkStaleness();
  setInterval(checkStaleness, 90000);
})();

// Self-contained safety net for the history keys: while the fullscreen portal
// or the standalone shell is open, Ctrl+Z / Ctrl+Y must never fall through to
// ComfyUI's graph undo (which reverts the workflow and collapses fullscreen).
// unicanvas/modes.mjs owns the full keyboard contract; this shield only
// exists so that even a stale cached modes module cannot leak the keys, and it
// is deliberately dependency-free (no imports, hardcoded markers).
(() => {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = String(event.key || "").toLowerCase();
    if (key !== "z" && key !== "y") return;
    const target = event.target;
    if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
    const fullscreenOpen = Boolean(document.querySelector(".vnccs-uc2-fullscreen-portal"));
    const standaloneOpen = document.body.classList.contains("vnccs-unicanvas-standalone-mode")
      && Boolean(target?.closest?.(".vnccs-uc2-standalone-shell"));
    if (!fullscreenOpen && !standaloneOpen) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  }, true);
})();
import { PROMPT_GUIDE_CSS, indexModelDescriptors, promptGuideText, referenceConventionHint, referenceSlotName, renderPromptGuide, resolvePromptGuide } from "./unicanvas/prompt_guide.mjs?v=1796980200000";
import { PROMPT_ENHANCE_CSS, bindEnhanceSettingsReader, buildPromptEnhanceSettings, installPromptEnhance, promptEnhancePayload, promptEnhanceSettingDefs, runEnhance, stripEnhanceSettings, syncPromptEnhance } from "./unicanvas/prompt_enhance.mjs?v=1796980200000";

const VNCCS_DONATE_BANNER_URL = new URL("./shared/assets/VNCCS_Donate_Button.png", import.meta.url).href;

const STYLES = `
.vnccs-unicanvas [hidden] { display:none !important; }
.vnccs-uc-panorama-controls { position:relative; flex:0 0 auto; padding:0 !important; overflow:hidden; }
.vnccs-uc-panorama-reset { position:absolute; top:6px; left:6px; height:24px; padding:0 9px; font-size:11px; opacity:.85; }
.vnccs-uc-panorama-reset:hover { opacity:1; }
.vnccs-uc-panorama-orbit { display:block; width:100%; height:144px; touch-action:none; cursor:grab; outline:none; }
.vnccs-uc-panorama-orbit:focus-visible { box-shadow:inset 0 0 0 2px var(--uc-accent); border-radius:12px; }
.vnccs-unicanvas {
  --uc-bg:#0a0a0f; --uc-panel:rgba(20,16,30,.82); --uc-surface:rgba(30,28,44,.9);
  --uc-hover:rgba(44,40,62,.95); --uc-border:rgba(255,255,255,.08);
  --uc-accent:#ff8fa3; --uc-accent-2:#b8a9e8; --uc-text:#e8e8f0; --uc-muted:#9898a8;
  --uc-danger:#ff4757; --uc-good:#00d68f; --uc-font:'Sora',-apple-system,BlinkMacSystemFont,sans-serif;
  --vnccs-uc-ui-scale:1;
  width:100%; height:100%; display:grid; grid-template-columns:auto minmax(0,1fr) auto;
  grid-template-rows:auto 34px minmax(0,1fr); background:var(--uc-bg); color:var(--uc-text);
  font:11px var(--uc-font); overflow:hidden; border-radius:12px; pointer-events:auto; position:relative; box-sizing:border-box;
}
.vnccs-uc-stage-wrap { grid-column:2; grid-row:3; position:relative; min-width:0; min-height:0; overflow:hidden; border-radius:8px; }
.vnccs-uc-stage { width:100%; height:100%; display:block; background:#07070c; cursor:crosshair; }
.vnccs-uc-preview-stage { position:absolute; inset:0; width:100%; height:100%; display:block; pointer-events:none; z-index:4; }
.vnccs-uc-hud { position:absolute; left:10px; top:10px; zoom:var(--vnccs-uc-ui-scale); display:flex; gap:6px; align-items:center; pointer-events:none; }
.vnccs-uc-chip { background:rgba(10,10,15,.72); border:1px solid var(--uc-border); border-radius:8px; padding:5px 8px; color:var(--uc-muted); }
.vnccs-uc-bbox-size { pointer-events:auto; }
.vnccs-uc-bbox-size:has(input:enabled) { cursor:text; }
.vnccs-uc-bbox-axis { position:relative; }
.vnccs-uc-bbox-axis > input { position:absolute; inset:0; width:100%; height:100%; margin:0; padding:0; border:0; background:transparent; color:inherit; font:inherit; opacity:0; pointer-events:auto; }
.vnccs-uc-bbox-axis > input:disabled { pointer-events:none; }
.vnccs-uc-bbox-axis:focus-within > span { visibility:hidden; }
.vnccs-uc-bbox-axis > input:focus { opacity:1; outline:1px solid var(--uc-accent); outline-offset:1px; }
.vnccs-uc-generation-progress { grid-column:2; grid-row:2; position:relative; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:10px; align-items:center; padding:7px 12px 9px; background:rgba(10,10,15,.9); border-bottom:1px solid rgba(255,143,163,.24); box-sizing:border-box; pointer-events:none; min-width:0; visibility:hidden; opacity:0; transition:opacity .16s ease; }
.vnccs-uc-generation-progress.visible { visibility:visible; opacity:1; }
.vnccs-uc-progress-label { color:var(--uc-text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:700; }
.vnccs-uc-progress-percent { color:var(--uc-muted); font-variant-numeric:tabular-nums; min-width:42px; text-align:right; }
.vnccs-uc-progress-track { position:absolute; left:0; right:0; bottom:0; height:4px; background:rgba(255,255,255,.12); overflow:hidden; }
.vnccs-uc-progress-fill { height:100%; width:100%; background:linear-gradient(90deg,var(--uc-accent),var(--uc-accent-2)); transform:scaleX(0); transform-origin:left; transition:transform .2s ease-out; }
@media (prefers-reduced-motion:reduce) { .vnccs-uc-generation-progress, .vnccs-uc-progress-fill { transition:none; } }
.vnccs-uc-left { width:320px; zoom:var(--vnccs-uc-ui-scale); display:flex; flex-direction:column; gap:8px; padding:8px; background:rgba(6,5,12,.72); min-height:0; max-height:100%; box-sizing:border-box; overflow:hidden; }
.vnccs-uc-side { width:286px; zoom:var(--vnccs-uc-ui-scale); display:flex; flex-direction:column; gap:8px; padding:8px; background:rgba(6,5,12,.72); min-height:0; box-sizing:border-box; overflow:auto; }
.vnccs-uc-left { grid-column:1; grid-row:1 / span 3; border-right:1px solid var(--uc-border); }
.vnccs-uc-side { grid-column:3; grid-row:1 / span 3; border-left:1px solid var(--uc-border); overflow:hidden; }
.vnccs-uc-section { background:var(--uc-panel); border:1px solid rgba(255,143,163,.2); border-radius:12px; overflow:hidden; box-shadow:0 4px 16px rgba(0,0,0,.35); }
.vnccs-uc-parameters-section { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; }
.vnccs-uc-parameters-section > .vnccs-uc-stack { flex:1 1 auto; min-height:0; overflow-y:auto; overflow-x:hidden; overscroll-behavior:contain; padding-bottom:14px; }
.vnccs-uc-side-control { background:var(--uc-panel); border:1px solid rgba(255,143,163,.2); border-radius:12px; padding:8px; box-shadow:0 4px 16px rgba(0,0,0,.35); }
.vnccs-uc-draw-control { background:var(--uc-panel); border:1px solid rgba(255,143,163,.2); border-radius:12px; padding:8px; box-shadow:0 4px 16px rgba(0,0,0,.35); display:grid; grid-template-columns:minmax(0,1fr) 46px; gap:7px; align-items:stretch; }
.vnccs-uc-draw-control .vnccs-uc-btn { width:100%; height:34px; font-weight:800; }
.vnccs-uc-draw-control.generating { grid-template-columns:minmax(0,1fr) 74px 46px; }
.vnccs-uc-draw-control .vnccs-uc-btn.stop { border:1px solid rgba(255,107,107,.7); background:rgba(255,107,107,.14); color:#ff9a9a; display:flex; align-items:center; justify-content:center; gap:5px; }
.vnccs-uc-draw-control .vnccs-uc-btn.stop:hover:not(:disabled) { background:rgba(255,107,107,.28); color:#fff; }
.vnccs-uc-draw-control .vnccs-uc-btn.stop svg { width:11px; height:11px; fill:currentColor; }
.vnccs-uc-draw-control .vnccs-uc-batch-input { width:46px; height:34px; box-sizing:border-box; text-align:center; font-weight:800; align-self:stretch; }
.vnccs-uc-donate-link { flex:0 0 auto; display:block; width:100%; padding:0 4px 4px; box-sizing:border-box; z-index:3; background:rgba(6,5,12,.92); box-shadow:0 -8px 18px rgba(6,5,12,.82); }
.vnccs-uc-donate-link img { display:block; width:100%; height:auto; border-radius:10px; }
.vnccs-uc-denoise-control { display:grid; grid-template-columns:auto minmax(0,1fr) 58px; gap:7px; align-items:center; min-height:34px; color:var(--uc-muted); font-weight:700; }
.vnccs-uc-denoise-control .vnccs-uc-range { width:100%; }
/* Wide enough for "0.65" without clipping the last digit. */
.vnccs-uc-denoise-control .vnccs-uc-input { width:58px; height:34px; box-sizing:border-box; padding:0 4px; text-align:center; font-weight:800; }
.vnccs-uc-layers-section { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; overflow-y:auto; overflow-x:hidden; }
.vnccs-uc-section-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 9px; color:var(--uc-accent); font-weight:700; border-bottom:1px solid var(--uc-border); }
.vnccs-uc-section-title { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vnccs-uc-section-actions { flex:0 0 auto; display:flex; gap:4px; align-items:center; }
.vnccs-uc-section-actions .vnccs-uc-icon { width:24px; height:24px; border-radius:7px; }
.vnccs-uc-section-actions .vnccs-uc-icon svg { width:14px; height:14px; }
.vnccs-uc-layers { flex:1 1 auto; min-height:0; overflow-y:auto; overflow-x:hidden; overscroll-behavior:contain; padding:6px; display:flex; flex-direction:column; gap:5px; }
.vnccs-uc-layer-group { display:flex; flex-direction:column; gap:5px; }
.vnccs-uc-layer-group + .vnccs-uc-layer-group { margin-top:8px; padding-top:8px; border-top:1px solid rgba(255,143,163,.24); }
.vnccs-uc-layer-group-head { display:flex; align-items:center; justify-content:space-between; padding:2px 3px 4px; color:var(--uc-muted); font-weight:800; font-size:10px; letter-spacing:0; text-transform:uppercase; }
.vnccs-uc-layer-group-head.mask { color:#ffd45c; }
.vnccs-uc-layer-group-head .vnccs-uc-icon { width:24px; height:24px; }
.vnccs-uc-layer-group-empty { padding:7px 8px; border:1px dashed rgba(255,255,255,.10); border-radius:8px; color:var(--uc-muted); background:rgba(255,255,255,.025); }
.vnccs-uc-layer-subhead { padding:8px; border-bottom:1px solid var(--uc-border); display:grid; grid-template-columns:92px minmax(0,1fr); gap:8px; align-items:center; }
.vnccs-uc-layer-subhead .vnccs-uc-select { width:100%; }
.vnccs-uc-layer-opacity { display:grid; grid-template-columns:auto minmax(0,1fr) 38px; gap:7px; min-width:0; align-items:center; color:var(--uc-muted); font-weight:700; }
.vnccs-uc-layer-opacity .vnccs-uc-range { width:100%; }
.vnccs-uc-layer-opacity-value { color:var(--uc-muted); text-align:right; font-variant-numeric:tabular-nums; }
.vnccs-uc-layers-top-actions { padding:6px; border-bottom:1px solid var(--uc-border); display:flex; flex-direction:column; gap:6px; }
.vnccs-uc-layers-top-actions .vnccs-uc-btn { width:100%; }
.vnccs-uc-pose-editing .vnccs-uc-side > :not(.vnccs-uc-pose-side) { display:none !important; }
.vnccs-uc-layer[data-layer-type="pose"] { grid-template-columns:34px minmax(0,1fr) 28px 28px 28px; }
.vnccs-uc-layer { display:grid; grid-template-columns:34px minmax(0,1fr) 28px 28px; gap:6px; align-items:center; padding:6px; border:1px solid var(--uc-border); border-radius:8px; background:rgba(255,255,255,.035); cursor:pointer; }
.vnccs-uc-layer.active { border-color:rgba(255,143,163,.55); background:rgba(255,143,163,.12); }
.vnccs-uc-layer.locked { border-color:rgba(255,193,7,.42); background:rgba(255,193,7,.08); }
.vnccs-uc-layer.active.locked { border-color:rgba(255,193,7,.62); background:linear-gradient(90deg,rgba(255,193,7,.13),rgba(255,143,163,.10)); }
.vnccs-uc-layer.dragging { opacity:.46; }
.vnccs-uc-layer.drop-before { box-shadow:0 -2px 0 var(--uc-accent); }
.vnccs-uc-layer.drop-after { box-shadow:0 2px 0 var(--uc-accent); }
.vnccs-uc-thumb { width:34px; height:34px; border:1px solid var(--uc-border); border-radius:8px; background:rgba(255,255,255,.04); object-fit:cover; display:block; }
.vnccs-uc-layer-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vnccs-uc-layer.hidden-layer .vnccs-uc-layer-name::before { content:""; display:inline-block; width:7px; height:7px; margin-right:5px; border-radius:50%; background:var(--uc-danger); vertical-align:middle; }
.vnccs-uc-layer-type { color:var(--uc-muted); font-size:10px; }
.vnccs-uc-bottom { grid-column:2; grid-row:1; position:relative; zoom:var(--vnccs-uc-ui-scale); display:flex; gap:8px; align-items:center; padding:8px; border-bottom:1px solid var(--uc-border); background:rgba(6,5,12,.75); box-sizing:border-box; min-width:0; }
/* Keep the manager centered, with creation immediately to its right. */
.vnccs-uc-bottom .vnccs-uc-canvas-actions { position:absolute; left:50%; transform:translateX(-50%); display:flex; align-items:center; }
.vnccs-uc-bottom .vnccs-uc-new-canvas { position:absolute; left:calc(100% + 6px); }
.vnccs-uc-tools { position:absolute; z-index:6; left:16px; top:50%; zoom:var(--vnccs-uc-ui-scale); transform:translateY(-50%); display:flex; flex-direction:column; align-items:stretch; gap:9px; padding:12px; border:1px solid var(--uc-border); border-radius:18px; background:rgba(10,10,15,.84); box-shadow:0 10px 28px rgba(0,0,0,.42); pointer-events:auto; max-height:calc((100% - 16px) / var(--vnccs-uc-ui-scale)); overflow-y:auto; overflow-x:hidden; }
/* Tool settings are a docked sidebar section above Layers (no stage overlay anymore):
   the section head carries the tool title, the body scrolls if a transform session
   grows tall, and Layers keeps flex:1 so it shrinks while the dock is shown. */
.vnccs-uc-tool-settings-section { flex:0 1 auto; min-height:0; display:flex; flex-direction:column; }
.vnccs-uc-tool-settings { display:none; flex-direction:column; gap:10px; padding:10px 12px; min-height:0; overflow-y:auto; overscroll-behavior:contain; }
.vnccs-uc-tool-settings.visible { display:flex; }
.vnccs-uc-tool-setting { display:grid; grid-template-columns:72px minmax(0,1fr); align-items:center; gap:10px; color:var(--uc-muted); font-weight:700; }
.vnccs-uc-tool-setting-label { color:var(--uc-muted); font-size:12px; line-height:1; white-space:nowrap; }
.vnccs-uc-tool-setting:has(.vnccs-uc-tool-setting-value) { grid-template-columns:72px minmax(0,1fr) 38px; }
.vnccs-uc-tool-setting-value { color:var(--uc-text); font-variant-numeric:tabular-nums; text-align:right; }
.vnccs-uc-transform-actions { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:6px; }
.vnccs-uc-transform-actions .vnccs-uc-btn { padding:0 4px; min-width:0; }
.vnccs-uc-transform-hint { color:var(--uc-muted); font-size:10px; line-height:1.4; }
.vnccs-uc-tool-settings .vnccs-uc-range { width:100%; accent-color:var(--uc-accent); }
.vnccs-uc-tool-settings .vnccs-uc-input[type="color"] { width:42px; height:28px; padding:0; border-radius:7px; }
.vnccs-uc-settings { display:flex; align-items:center; gap:6px; min-width:0; }
.vnccs-uc-settings { overflow:auto; flex:1 1 auto; }
.vnccs-uc-settings-spacer { flex:1 1 auto; min-width:16px; }
.vnccs-uc-sam-panel { display:none; flex:0 0 auto; flex-direction:column; align-items:stretch; gap:8px; min-width:0; width:max-content; max-width:calc(100% - 24px); }
.vnccs-uc-sam-panel.visible { display:flex; }
.vnccs-uc-sam-actions { display:flex; flex-wrap:wrap; align-items:center; gap:7px; }
.vnccs-uc-sam-actions > button, .vnccs-uc-sam-actions > select { height:28px; }
.vnccs-uc-sam-points { min-width:78px; color:var(--uc-muted); font-variant-numeric:tabular-nums; white-space:nowrap; }
.vnccs-uc-sam-dot { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:4px; vertical-align:-1px; background:var(--uc-good); }
.vnccs-uc-sam-dot.bg { background:var(--uc-danger); }
.vnccs-uc-sam-status { white-space:normal; overflow-wrap:anywhere; color:var(--uc-text); line-height:1.4; }
.vnccs-uc-sam-status.error { color:var(--uc-danger); font-weight:600; }
.vnccs-uc-sam-mode { min-width:42px; }
.vnccs-uc-btn, .vnccs-uc-icon { border:1px solid var(--uc-border); background:var(--uc-surface); color:var(--uc-text); border-radius:8px; height:28px; padding:0 9px; cursor:pointer; font:inherit; white-space:nowrap; }
.vnccs-uc-icon { width:30px; padding:0; display:grid; place-items:center; }
.vnccs-uc-icon svg { width:16px; height:16px; display:block; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; }
.vnccs-uc-icon svg .fill { fill:currentColor; stroke:none; }
.vnccs-uc-icon.danger { color:var(--uc-danger); border-color:rgba(255,71,87,.38); }
.vnccs-uc-layer .vnccs-uc-icon { width:28px; height:28px; border-radius:7px; }
.vnccs-uc-layer .vnccs-uc-icon.locked { color:#ffd45c; border-color:rgba(255,212,92,.55); background:rgba(255,212,92,.14); }
.vnccs-uc-tools .vnccs-uc-icon { width:66px; height:66px; border-radius:12px; font-size:18px; font-weight:800; }
.vnccs-uc-tools svg { width:36px; height:36px; display:block; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.vnccs-uc-tools svg .fill { fill:currentColor; stroke:none; }
.vnccs-uc-btn:hover, .vnccs-uc-icon:hover { background:var(--uc-hover); border-color:rgba(255,255,255,.16); }
.vnccs-uc-btn:disabled, .vnccs-uc-icon:disabled, .vnccs-unicanvas :is(button, input, select, textarea)[inert] { opacity:.38; cursor:not-allowed; }
.vnccs-uc-btn:disabled:hover, .vnccs-uc-icon:disabled:hover { background:var(--uc-surface); border-color:var(--uc-border); }
.vnccs-uc-btn.primary { background:linear-gradient(135deg,var(--uc-accent),var(--uc-accent-2)); color:#120b13; font-weight:800; border:0; }
.vnccs-uc-btn.primary:disabled,
.vnccs-uc-btn.primary:disabled:hover {
  opacity:.72; color:#120b13; background:linear-gradient(135deg,var(--uc-accent),var(--uc-accent-2)); border:0;
}
.vnccs-uc-btn.danger { color:#ffdce1; border-color:rgba(255,71,87,.35); }
.vnccs-uc-icon.active { border-color:rgba(255,143,163,.7); background:rgba(255,143,163,.18); color:#ffdce5; }
.vnccs-uc-btn.active { border-color:rgba(255,143,163,.7); background:rgba(255,143,163,.18); color:#ffdce5; }
.vnccs-uc-tool.active { border-color:rgba(255,143,163,.7); background:rgba(255,143,163,.18); color:#ffdce5; }
.vnccs-uc-input, .vnccs-uc-select, .vnccs-uc-textarea { background:rgba(255,255,255,.045); border:1px solid var(--uc-border); color:var(--uc-text); border-radius:8px; height:28px; padding:0 8px; font:inherit; min-width:0; color-scheme:dark; }
.vnccs-uc-select option { background:#171320; color:#e8e8f0; font-size:14px; line-height:1.35; }
.vnccs-uc-select option:checked,
.vnccs-uc-select option:hover { background:#3a2a3d; color:#ffdce5; }
.vnccs-uc-textarea { min-height:54px; height:54px; padding:7px 8px; resize:none; width:100%; box-sizing:border-box; overflow:hidden; line-height:1.28; }
.vnccs-uc-field { display:flex; flex-direction:column; gap:4px; min-width:62px; color:var(--uc-muted); }
.vnccs-uc-field.inline { flex-direction:row; align-items:center; }
.vnccs-uc-range { width:82px; accent-color:var(--uc-accent); }
.vnccs-uc-mode-loader-row, .vnccs-uc-qwen21-cache { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:6px; }
.vnccs-uc-generation-grid { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:10px 8px; padding-top:2px; }
.vnccs-uc-generation-grid .wide { grid-column:1 / -1; }
.vnccs-uc-stack { display:flex; flex-direction:column; gap:6px; padding:8px; }
.vnccs-uc-model-tabs { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
.vnccs-uc-config-banner { display:flex; flex-direction:column; gap:3px; padding:8px 10px; border:1px solid rgba(255,212,92,.45); border-left:3px solid #ffd45c; border-radius:8px; background:rgba(255,212,92,.08); color:#f4e7c0; font-size:11px; line-height:1.35; }
.vnccs-uc-config-banner[hidden] { display:none; }
.vnccs-uc-config-banner strong { color:#ffd45c; font-size:11px; letter-spacing:.02em; }
.vnccs-unicanvas.vnccs-uc-config-linked [data-config-override] { opacity:.38; filter:grayscale(1); pointer-events:none; user-select:none; }
.vnccs-uc-model-tab { height:30px; border:1px solid var(--uc-border); border-radius:8px; background:var(--uc-surface); color:var(--uc-muted); font:inherit; font-weight:800; text-transform:uppercase; cursor:pointer; }
.vnccs-uc-model-tab.active { border-color:rgba(255,143,163,.72); background:rgba(255,143,163,.18); color:#ffdce5; box-shadow:0 0 0 1px rgba(255,143,163,.12) inset; }
.vnccs-uc-model-panel { display:flex; flex-direction:column; gap:6px; }
/* While a linked config supplies the model assets, the Mode list is the only family picker left, so
   its panel stays open in Presets mode collapsed to the Mode field (Loader + asset pickers stay in
   the Custom tab). Without a linked config the class is never applied. */
.vnccs-uc-model-panel.vnccs-uc-mode-only > :not(.vnccs-uc-infer-scale, .vnccs-uc-qwen21-cache) { display:none; }
/* Linked config: model, family, turbo, LoRAs and references all come from it, so their controls are gone.
   Left: prompts, denoise, inference scale, steps, sampler, scheduler, CFG and seed. */
.vnccs-uc-config-linked .vnccs-uc-model-tabs,
.vnccs-uc-config-linked .vnccs-uc-turbo-section,
.vnccs-uc-config-linked .vnccs-uc-lora-stack,
.vnccs-uc-config-linked .vnccs-uc-refs-btn,
.vnccs-uc-config-linked [data-family-field],
.vnccs-uc-config-linked [data-mode-control] { display:none !important; }
.vnccs-uc-model-card-list { display:flex; flex-direction:column; gap:7px; }
.vnccs-uc-model-picker { display:flex; flex-direction:column; gap:8px; }
.vnccs-uc-model-picker-menu { display:none; flex-direction:column; gap:8px; padding:6px; max-height:260px; overflow-y:auto; overscroll-behavior:contain; border:1px solid rgba(255,143,163,.28); border-radius:10px; background:rgba(12,10,20,.96); box-shadow:0 8px 22px rgba(0,0,0,.45); }
.vnccs-uc-model-picker.open .vnccs-uc-model-picker-menu { display:flex; }
.vnccs-uc-model-picker-group { display:flex; flex-direction:column; gap:3px; }
.vnccs-uc-model-picker-group-title { padding:2px 6px 0; color:var(--uc-muted); font-size:10px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; }
.vnccs-uc-model-card.row { display:grid; grid-template-columns:12px minmax(0,1fr) auto; grid-template-areas:"dot name status" "dot model status"; align-items:center; column-gap:8px; row-gap:0; padding:6px 8px; border-color:transparent; background:transparent; }
.vnccs-uc-model-card.row .vnccs-uc-model-card-top { display:contents; }
.vnccs-uc-model-card.row .vnccs-uc-model-card-badge { grid-area:dot; }
.vnccs-uc-model-card.row .vnccs-uc-model-card-name { grid-area:name; font-size:12px; }
.vnccs-uc-model-card.row .vnccs-uc-model-card-model { grid-area:model; color:var(--uc-muted); font-size:10px; font-weight:600; }
.vnccs-uc-model-card.row .vnccs-uc-model-card-status { grid-area:status; font-size:9px; }
.vnccs-uc-model-card.row:hover { background:rgba(255,143,163,.1); border-color:rgba(255,143,163,.25); }
.vnccs-uc-model-card.row.selected { background:rgba(255,143,163,.16); border-color:rgba(255,143,163,.5); box-shadow:none; }
.vnccs-uc-model-card { display:flex; flex-direction:column; gap:5px; padding:10px 11px 8px; border:1px solid rgba(0,214,143,.25); border-radius:10px; background:rgba(0,214,143,.05); cursor:pointer; min-width:0; }
.vnccs-uc-model-card.head { min-height:0; position:relative; gap:4px; padding:8px 10px; }
.vnccs-uc-model-card-chevron { fill:none; stroke:currentColor; stroke-width:2.6; stroke-linecap:round; stroke-linejoin:round; flex:0 0 auto; width:16px; height:16px; margin-left:2px; padding:3px; box-sizing:border-box; border-radius:5px; background:rgba(255,143,163,.16); color:var(--uc-accent); transition:transform .15s ease; }
.vnccs-uc-model-picker.open .vnccs-uc-model-card-chevron { transform:rotate(180deg); }
.vnccs-uc-model-card.head:hover .vnccs-uc-model-card-chevron { background:rgba(255,143,163,.3); }
.vnccs-uc-model-card.turbo { min-height:0; height:34px; padding:0 8px; justify-content:center; border-color:rgba(255,143,163,.76); background:rgba(255,143,163,.14); }
.vnccs-uc-model-card:hover { border-color:rgba(0,214,143,.44); background:rgba(0,214,143,.08); }
.vnccs-uc-model-card.turbo:hover { border-color:rgba(255,143,163,.82); background:rgba(255,143,163,.17); }
.vnccs-uc-model-card.selected { border-color:rgba(255,143,163,.76); background:rgba(255,143,163,.14); box-shadow:0 0 0 1px rgba(255,143,163,.14) inset; }
.vnccs-uc-model-card.missing { border-color:rgba(255,143,163,.32); background:rgba(255,143,163,.055); }
.vnccs-uc-model-card.turbo.missing { border-color:rgba(255,143,163,.52); background:rgba(255,143,163,.08); }
.vnccs-uc-model-card.progress { border-color:rgba(184,169,232,.46); background:rgba(184,169,232,.08); }
.vnccs-uc-model-card-top { display:flex; align-items:center; gap:7px; min-width:0; }
.vnccs-uc-model-card-badge { width:12px; height:12px; border-radius:50%; flex:0 0 auto; background:var(--uc-danger); }
.vnccs-uc-model-card-badge.ok { background:var(--uc-good); }
.vnccs-uc-model-card-badge.progress { background:var(--uc-accent-2); }
.vnccs-uc-model-card-name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--uc-text); font-size:13px; font-weight:800; line-height:1.2; }
.vnccs-uc-model-card-status { flex:0 0 auto; color:var(--uc-danger); font-size:10px; font-weight:800; text-transform:uppercase; }
.vnccs-uc-model-card-status.ok { color:var(--uc-good); }
.vnccs-uc-model-card-status.progress { color:var(--uc-accent-2); }
.vnccs-uc-model-card-model { color:#ffdce5; font-size:11px; font-weight:800; line-height:1.25; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vnccs-uc-model-card-desc { color:var(--uc-muted); font-size:11px; line-height:1.35; }
.vnccs-uc-model-card-actions { display:flex; align-items:center; gap:7px; }
.vnccs-uc-model-card-download { width:100%; height:27px; border:1px solid rgba(255,143,163,.36); border-radius:8px; background:rgba(255,143,163,.1); color:#ffdce5; font:inherit; font-size:10px; font-weight:800; text-transform:uppercase; cursor:pointer; }
.vnccs-uc-model-card-download:disabled { opacity:.55; cursor:not-allowed; }
.vnccs-uc-turbo-section { display:flex; flex-direction:column; gap:6px; padding-top:2px; }
.vnccs-uc-h3-panel { display:flex; flex-direction:column; gap:6px; padding:8px; border:1px solid rgba(184,169,232,.28); border-radius:8px; background:rgba(184,169,232,.06); }
.vnccs-uc-h3-hint { color:var(--uc-muted); font-size:10px; line-height:1.35; }
.vnccs-uc-edit-steps-row { display:flex; align-items:flex-end; gap:6px; }
.vnccs-uc-edit-steps-row .vnccs-uc-field { flex:1 1 auto; }
.vnccs-uc-refs-btn { position:relative; flex:0 0 auto; }
.vnccs-uc-refs-row { display:none; }
.vnccs-uc-refs-badge { position:absolute; top:-4px; right:-4px; min-width:14px; height:14px; padding:0 3px; border-radius:999px; background:var(--uc-accent); color:#14101e; font-size:9px; font-weight:900; line-height:14px; text-align:center; }
/* Edit model reference images popover (same surface as the settings popover). */
.vnccs-uc-refs-popover {
  position:absolute; z-index:30; width:300px; max-width:calc(100% - 8px); overflow-y:auto; overscroll-behavior:contain;
  padding:12px; border-radius:10px; background:rgba(20,16,30,.96); border:1px solid rgba(255,255,255,.18);
  box-shadow:0 12px 32px rgba(0,0,0,.55); color:var(--uc-text); font-family:sans-serif; font-size:12px;
  display:grid; gap:10px; align-content:start; box-sizing:border-box;
}
.vnccs-uc-refs-head { display:flex; align-items:center; gap:8px; }
.vnccs-uc-refs-title { flex:1 1 auto; min-width:0; font-size:13px; font-weight:700; }
.vnccs-uc-refs-count { color:var(--uc-muted); font-variant-numeric:tabular-nums; }
.vnccs-uc-refs-head .vnccs-uc-icon { width:26px; height:26px; padding:0; }
.vnccs-uc-refs-hint { color:var(--uc-muted); line-height:1.45; }
.vnccs-uc-refs-grid { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:8px; }
.vnccs-uc-refs-cell, .vnccs-uc-refs-add { position:relative; aspect-ratio:1; border-radius:8px; overflow:hidden; box-sizing:border-box; }
.vnccs-uc-refs-cell { border:1px solid var(--uc-border); background:repeating-conic-gradient(rgba(255,255,255,.06) 0 25%, transparent 0 50%) 0 0 / 12px 12px; }
.vnccs-uc-refs-cell img { display:block; width:100%; height:100%; object-fit:contain; }
.vnccs-uc-refs-label { position:absolute; left:4px; bottom:4px; padding:1px 5px; border-radius:999px; background:rgba(10,10,15,.8); font-size:9px; font-weight:800; letter-spacing:.04em; color:var(--uc-accent); }
.vnccs-uc-refs-cell .vnccs-uc-icon { position:absolute; top:4px; right:4px; width:20px; height:20px; padding:0; border-radius:50%; background:rgba(10,10,15,.8); line-height:1; opacity:0; transition:opacity .12s; }
.vnccs-uc-refs-cell:hover .vnccs-uc-icon, .vnccs-uc-refs-cell .vnccs-uc-icon:focus-visible { opacity:1; }
.vnccs-uc-refs-add { display:grid; place-items:center; align-content:center; gap:2px; border:1px dashed rgba(255,255,255,.22); background:transparent; color:var(--uc-muted); font:inherit; cursor:pointer; }
.vnccs-uc-refs-add:hover, .vnccs-uc-refs-add:focus-visible { border-color:var(--uc-accent); color:var(--uc-accent); background:rgba(255,143,163,.06); }
.vnccs-uc-refs-add b { font-size:22px; font-weight:400; line-height:1; }
@media (hover:none) { .vnccs-uc-refs-cell .vnccs-uc-icon { opacity:1; } }
.vnccs-uc-turbo-title { color:var(--uc-accent); font-size:10px; font-weight:900; letter-spacing:.08em; text-transform:uppercase; }
.vnccs-uc-toggle { position:relative; flex:0 0 auto; width:42px; height:22px; border:1px solid rgba(255,143,163,.5); border-radius:999px; background:rgba(255,143,163,.16); }
.vnccs-uc-toggle::after { content:""; position:absolute; top:3px; left:3px; width:14px; height:14px; border-radius:50%; background:var(--uc-muted); transition:left .14s ease, background .14s ease; }
.vnccs-uc-toggle.active::after { left:23px; background:var(--uc-accent); }
.vnccs-uc-lora-stack { display:flex; flex-direction:column; gap:7px; padding-top:4px; }
.vnccs-uc-lora-stack-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.vnccs-uc-lora-stack-head .vnccs-uc-icon, .vnccs-uc-lora-item .vnccs-uc-icon { width:24px; height:24px; border-radius:7px; }
.vnccs-uc-lora-stack-head .vnccs-uc-icon svg, .vnccs-uc-lora-item .vnccs-uc-icon svg { width:14px; height:14px; }
.vnccs-uc-lora-stack-head .vnccs-uc-icon:disabled { opacity:.4; cursor:not-allowed; }
/* Three rows stay in view; more scroll inside the list instead of growing the sidebar. */
.vnccs-uc-lora-rows { display:flex; flex-direction:column; gap:7px; max-height:186px; overflow-y:auto; overflow-x:hidden; overscroll-behavior:contain; padding-right:2px; }
.vnccs-uc-lora-stack-title { color:var(--uc-accent); font-size:10px; font-weight:900; letter-spacing:.08em; text-transform:uppercase; }
.vnccs-uc-lora-item { flex:0 0 auto; align-items:center; display:grid; grid-template-columns:minmax(0,2fr) minmax(64px,1fr); gap:7px; padding:8px; border:1px solid rgba(255,255,255,.07); border-radius:8px; background:rgba(255,255,255,.025); }
.vnccs-uc-lora-item.empty { opacity:.62; }
.vnccs-uc-lora-item.removable { grid-template-columns:minmax(0,2fr) minmax(64px,1fr) 24px; }
.vnccs-uc-lora-item .vnccs-uc-select,
.vnccs-uc-lora-item .vnccs-uc-input { width:100%; box-sizing:border-box; }
.vnccs-uc-seed-row { display:grid; grid-template-columns:minmax(0,1fr) 42px; gap:6px; align-items:stretch; }
.vnccs-uc-seed-row .vnccs-uc-input { width:100%; box-sizing:border-box; }
.vnccs-uc-seed-dice { height:28px; border-radius:8px; }
.vnccs-uc-seed-dice svg { width:17px; height:17px; }
.vnccs-uc-seed-dice.active { border-color:rgba(255,143,163,.7); background:rgba(255,143,163,.18); color:#ffdce5; box-shadow:0 0 0 1px rgba(255,143,163,.14) inset; }
.vnccs-uc-draw-footer { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:8px; align-items:center; padding-top:2px; }
.vnccs-uc-layers-footer { padding:6px; border-top:1px solid var(--uc-border); display:flex; flex-direction:column; gap:6px; }
.vnccs-uc-layers-footer .vnccs-uc-btn { width:100%; }
/* PSD export/import share one grouped 50/50 row under the Flatten button. */
.vnccs-uc-psd-row { display:grid; grid-template-columns:auto minmax(0,1fr) minmax(0,1fr); gap:6px; align-items:center; }
.vnccs-uc-psd-label { color:var(--uc-muted); font-size:10px; font-weight:900; letter-spacing:.08em; text-transform:uppercase; }
.vnccs-uc-psd-row .vnccs-uc-btn { display:inline-flex; align-items:center; justify-content:center; gap:5px; padding:0 6px; min-width:0; }
.vnccs-uc-psd-row .vnccs-uc-btn svg { width:14px; height:14px; flex:0 0 auto; fill:none; stroke:currentColor; stroke-width:2.2; stroke-linecap:round; stroke-linejoin:round; }
.vnccs-uc-file { display:none; }
.vnccs-uc-row { display:flex; gap:6px; align-items:center; }
.vnccs-uc-staging-popover {
  position:absolute; zoom:var(--vnccs-uc-ui-scale); display:none; gap:8px; align-items:center; justify-content:center; z-index:5;
  padding:10px; background:rgba(10,10,15,.9); border:1px solid rgba(255,255,255,.16);
  border-radius:12px; box-shadow:0 10px 28px rgba(0,0,0,.42); pointer-events:auto;
}
.vnccs-uc-staging-popover.visible { display:flex; }
.vnccs-uc-staging-popover .vnccs-uc-icon { width:44px; height:44px; border-radius:10px; }
.vnccs-uc-staging-popover .vnccs-uc-icon svg { width:22px; height:22px; }
.vnccs-uc-staging-count { min-width:48px; text-align:center; color:var(--uc-text); font-weight:800; font-size:14px; }
.vnccs-uc-transform-label { min-width:92px; }
.vnccs-uc-modal-overlay {
  position:absolute; inset:0; z-index:20; display:grid; place-items:center;
  background:rgba(4,4,8,.58); pointer-events:auto;
}
.vnccs-uc-modal {
  width:min(560px, calc(100% - 72px)); background:var(--uc-panel); color:var(--uc-text);
  border:1px solid rgba(255,143,163,.34); border-radius:12px; box-shadow:0 18px 48px rgba(0,0,0,.55);
  padding:22px; display:flex; flex-direction:column; gap:16px; font-size:16px; line-height:1.45;
}
.vnccs-uc-modal-title { color:var(--uc-accent); font-weight:800; font-size:18px; }
.vnccs-uc-modal-message { color:var(--uc-text); line-height:1.5; }
.vnccs-uc-copy-preview { box-sizing:border-box; min-height:0; max-height:calc(100% - 24px); overflow:auto; }
.vnccs-uc-copy-image { display:block; min-height:0; width:100%; max-height:min(45vh, 280px); object-fit:contain; }
.vnccs-uc-modal-actions { display:flex; justify-content:flex-end; gap:8px; }
.vnccs-uc-modal-actions .vnccs-uc-btn { height:34px; padding:0 14px; font-size:14px; }
.vnccs-uc-decompose-overlay { grid-template: minmax(0,1fr) / minmax(0,1fr); }
.vnccs-uc-decompose { box-sizing:border-box; width:min(540px, calc(100% - 24px)); height:min(540px, calc(100% - 24px)); min-height:0; padding:14px; gap:10px; font-size:13px; }
.vnccs-uc-decompose > header, .vnccs-uc-decompose > footer { flex:none; }
.vnccs-uc-decompose-steps { display:flex; flex-wrap:wrap; gap:4px 16px; margin:8px 0 0; padding:0; list-style:none; border-bottom:1px solid var(--uc-border); color:var(--uc-muted); }
.vnccs-uc-decompose-steps li { padding-bottom:5px; border-bottom:2px solid transparent; }
.vnccs-uc-decompose-steps [aria-current="step"] { border-color:var(--uc-accent); color:var(--uc-text); font-weight:700; }
.vnccs-uc-decompose [data-panel] { flex:1; min-height:0; }
.vnccs-uc-decompose-models { display:grid; align-content:start; gap:10px; overflow:auto; padding:2px; }
.vnccs-uc-decompose fieldset { border:0; padding:0; margin:0; min-width:0; }
.vnccs-uc-decompose legend { padding:0; margin-bottom:4px; font-weight:700; }
.vnccs-uc-decompose [data-variants] { display:grid; gap:4px; }
.vnccs-uc-decompose [data-variants] label { display:grid; grid-template-columns:auto minmax(0,1fr) auto minmax(64px,auto); align-items:center; gap:8px; min-height:30px; padding:4px 7px; border:1px solid var(--uc-border); border-radius:var(--uc-radius, 6px); cursor:pointer; }
.vnccs-uc-decompose [data-variants] label:hover { background:var(--uc-hover); }
.vnccs-uc-decompose [data-variants] label:has(:checked) { background:var(--uc-selected, var(--uc-surface)); border-color:var(--uc-accent); }
.vnccs-uc-decompose [data-variants] input { margin:0; accent-color:var(--uc-accent); }
.vnccs-uc-decompose [data-variants] span { color:var(--uc-muted); font-size:11px; text-align:right; font-variant-numeric:tabular-nums; }
.vnccs-uc-decompose [data-variants] [data-installed="true"] { color:var(--uc-good); }
.vnccs-uc-decompose-file-summary, .vnccs-uc-decompose-current [data-selected-models], .vnccs-uc-decompose-status { color:var(--uc-muted); font-size:12px; overflow-wrap:anywhere; }
.vnccs-uc-decompose-layers { display:flex; flex-direction:column; gap:10px; }
.vnccs-uc-decompose-current { display:flex; flex:none; align-items:center; justify-content:space-between; gap:8px; }
.vnccs-uc-decompose-current > div { display:grid; }
.vnccs-uc-decompose-count { display:grid; grid-template-columns:auto minmax(0,1fr) 26px; align-items:center; gap:8px; font-weight:700; }
.vnccs-uc-decompose-count .vnccs-uc-tool-setting-value { text-align:center; background:var(--uc-surface); border-radius:var(--uc-radius, 6px); }
.vnccs-uc-decompose-count .vnccs-uc-range { appearance:none; -webkit-appearance:none; min-width:0; width:100%; height:26px; margin:0; background:transparent; }
.vnccs-uc-decompose-count .vnccs-uc-range::-webkit-slider-runnable-track { height:4px; border-radius:4px; background:linear-gradient(to right,var(--uc-accent) var(--uc-decompose-fill,0%),var(--uc-border) var(--uc-decompose-fill,0%)); }
.vnccs-uc-decompose-count .vnccs-uc-range::-moz-range-track { height:4px; border-radius:4px; background:var(--uc-border); }
.vnccs-uc-decompose-count .vnccs-uc-range::-moz-range-progress { height:4px; border-radius:4px; background:var(--uc-accent); }
.vnccs-uc-decompose-count .vnccs-uc-range::-webkit-slider-thumb { -webkit-appearance:none; width:14px; height:14px; margin-top:-5px; border:0; border-radius:50%; background:var(--uc-accent); }
.vnccs-uc-decompose-count .vnccs-uc-range::-moz-range-thumb { width:14px; height:14px; border:0; border-radius:50%; background:var(--uc-accent); }
.vnccs-unicanvas .vnccs-uc-decompose .vnccs-uc-decompose-count .vnccs-uc-range:focus-visible { outline:none; }
.vnccs-uc-decompose-count .vnccs-uc-range:focus-visible::-webkit-slider-thumb { box-shadow:0 0 0 2px var(--uc-panel),0 0 0 3px var(--uc-accent); }
.vnccs-uc-decompose-count .vnccs-uc-range:focus-visible::-moz-range-thumb { box-shadow:0 0 0 2px var(--uc-panel),0 0 0 3px var(--uc-accent); }
.vnccs-uc-decompose-details { display:flex; flex:0 1 auto; flex-direction:column; min-height:0; }
.vnccs-uc-decompose-details > summary { flex:none; }
.vnccs-uc-decompose-details::details-content { display:flex; flex:1; flex-direction:column; min-height:0; }
.vnccs-uc-decompose-instructions { flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain; align-content:start; scrollbar-gutter:stable; }
.vnccs-uc-decompose-instructions label { display:grid; grid-template-columns:60px minmax(0,1fr); align-items:center; gap:8px; }
.vnccs-uc-decompose-instructions input { box-sizing:border-box; width:100%; }
.vnccs-uc-decompose > footer { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding-top:8px; border-top:1px solid var(--uc-border); }
.vnccs-uc-decompose .vnccs-uc-modal-actions { margin-left:auto; flex-wrap:wrap; }
@supports not selector(details::details-content) {
  .vnccs-uc-decompose-layers { overflow-y:auto; }
  .vnccs-uc-decompose-details { flex:none; }
}
@media (forced-colors:active) {
  .vnccs-uc-decompose-count .vnccs-uc-range { appearance:auto; }
  .vnccs-unicanvas .vnccs-uc-decompose .vnccs-uc-decompose-count .vnccs-uc-range:focus-visible { outline:2px solid Highlight; }
}
.vnccs-uc-gear svg { width:21px; height:21px; }
.vnccs-uc-zoom-reset[hidden] { display:none; }
/* Accordion sections: a header bar with a chevron (closed = pointing right), a body only when open. */
.vnccs-uc-settings-section { border:1px solid rgba(255,255,255,.1); border-radius:8px; background:rgba(255,255,255,.03); overflow:hidden; }
.vnccs-uc-settings-section > summary { display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer; padding:8px 10px; font-weight:700; color:var(--uc-accent, #ff8fa3); list-style:none; user-select:none; }
.vnccs-uc-settings-section > summary::-webkit-details-marker { display:none; }
.vnccs-uc-settings-section > summary::after { content:""; flex:0 0 auto; width:7px; height:7px; border-right:2px solid currentColor; border-bottom:2px solid currentColor; transform:rotate(-45deg); transition:transform .15s ease; opacity:.8; }
.vnccs-uc-settings-section[open] > summary::after { transform:rotate(45deg); }
.vnccs-uc-settings-section > summary:hover { background:rgba(255,143,163,.08); }
.vnccs-uc-settings-section[open] > summary { border-bottom:1px solid rgba(255,255,255,.08); }
.vnccs-uc-settings-section-body { display:grid; gap:9px; padding:10px; color:var(--uc-muted, #b8b3c8); font-size:12px; }
.vnccs-uc-settings-popover {
  position:absolute; z-index:30; width:440px;
  max-height:min(560px, 72vh); overflow-y:auto; overscroll-behavior:contain; padding:12px; border-radius:10px;
  background:rgba(20,16,30,.96); border:1px solid rgba(255,255,255,.18);
  box-shadow:0 12px 32px rgba(0,0,0,.55); color:#e8e8f0; font-family:sans-serif; font-size:13px; display:grid; gap:8px; align-content:start;
  box-sizing:border-box;
}
/* Help "?" buttons. The tooltip text is rendered by the shared body-level layer
   (see unicanvas/help.mjs): a pseudo-element tooltip would be clipped by the
   sidebars' scroll containers, so the icons only carry data-tip. */
.vnccs-uc-field-head .vnccs-uc-help { display:inline-flex; align-items:center; justify-content:center; width:14px; height:14px; flex:0 0 auto; border-radius:50%; border:1px solid var(--uc-border); color:var(--uc-muted); font-size:10px; line-height:1; cursor:help; }
.vnccs-uc-field-head { display:flex; align-items:center; gap:5px; min-width:0; }
/* Inference scale: Denoise-style slider row with a live W×H size preview (duplicates the HUD chip). */
.vnccs-uc-infer-scale { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:7px; align-items:center; min-height:34px; color:var(--uc-muted); font-weight:700; }
.vnccs-uc-infer-scale .vnccs-uc-range { width:100%; accent-color:var(--uc-accent); }
.vnccs-uc-infer-size { color:var(--uc-muted); text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; cursor:text; border-bottom:1px dotted rgba(255,255,255,.28); }
.vnccs-uc-infer-size[hidden] { display:none; }
.vnccs-uc-infer-scale-edit { width:64px; height:26px; box-sizing:border-box; padding:0 6px; text-align:center; font-weight:800; }
/* No text selection inside the widget; inputs/prompts, dialogs, help text, layer menu, toasts and
   the status/debug line stay selectable (the star-plus-exceptions form is deliberate: user-select
   inheritance from a root rule is unreliable across browsers, and backticks are illegal inside a
   template-literal stylesheet). */
.vnccs-unicanvas, .vnccs-unicanvas * { user-select:none; -webkit-user-select:none; }
.vnccs-unicanvas input, .vnccs-unicanvas textarea,
.vnccs-unicanvas .vnccs-uc-modal, .vnccs-unicanvas .vnccs-uc-prompt-guide-body,
.vnccs-unicanvas .vnccs-uc-help, .vnccs-unicanvas .vnccs-uc-layer-menu,
.vnccs-unicanvas .vnccs-uc2-toast,
.vnccs-unicanvas .vnccs-uc-progress-label { user-select:text; -webkit-user-select:text; }
/* Build identity shown in the settings popover for bug reports. */
.vnccs-unicanvas .vnccs-uc-build-info { margin-top: 8px; font-size: 11px; line-height: 1.4; color: var(--uc-muted); user-select: text; -webkit-user-select: text; }
`;

if (!document.getElementById("vnccs-unicanvas-styles")) {
  const style = document.createElement("style");
  style.id = "vnccs-unicanvas-styles";
  style.textContent = STYLES + PROMPT_GUIDE_CSS + PROMPT_ENHANCE_CSS + MODEL_DEPENDENCIES_CSS;
  document.head.appendChild(style);
}

function enableUniCanvasGraphNavigationForwarding(root) {
  if (!root || root._vnccsUniCanvasGraphNavigationForwarding) return;
  root._vnccsUniCanvasGraphNavigationForwarding = true;

  const graphCanvas = () => app.canvasEl || app.canvas?.canvas || document.querySelector("canvas.litegraph");
  let panning = false;

  const markForwarded = (event) => {
    Object.defineProperty(event, "_vnccsUniCanvasForwardedGraphInput", { value: true });
    return event;
  };

  const cloneMouseEvent = (type, source, buttons = source.buttons) => markForwarded(new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    view: window,
    detail: source.detail,
    screenX: source.screenX,
    screenY: source.screenY,
    clientX: source.clientX,
    clientY: source.clientY,
    ctrlKey: source.ctrlKey,
    altKey: source.altKey,
    shiftKey: source.shiftKey,
    metaKey: source.metaKey,
    button: source.button,
    buttons,
  }));

  const clonePointerEvent = (type, source, buttons = source.buttons) => {
    const EventCtor = window.PointerEvent || window.MouseEvent;
    return markForwarded(new EventCtor(type, {
      bubbles: true,
      cancelable: true,
      view: window,
      detail: source.detail,
      screenX: source.screenX,
      screenY: source.screenY,
      clientX: source.clientX,
      clientY: source.clientY,
      ctrlKey: source.ctrlKey,
      altKey: source.altKey,
      shiftKey: source.shiftKey,
      metaKey: source.metaKey,
      button: 1,
      buttons,
      pointerId: source.pointerId || 1,
      pointerType: source.pointerType || "mouse",
      isPrimary: source.isPrimary !== false,
    }));
  };

  const cloneWheelEvent = (source) => markForwarded(new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    view: window,
    detail: source.detail,
    screenX: source.screenX,
    screenY: source.screenY,
    clientX: source.clientX,
    clientY: source.clientY,
    ctrlKey: source.ctrlKey,
    altKey: source.altKey,
    shiftKey: source.shiftKey,
    metaKey: source.metaKey,
    deltaX: source.deltaX,
    deltaY: source.deltaY,
    deltaZ: source.deltaZ,
    deltaMode: source.deltaMode,
  }));

  const forwardMouse = (type, event, buttons) => {
    const canvasEl = graphCanvas();
    if (!canvasEl) return false;
    const pointerType = type === "mousedown" ? "pointerdown" : type === "mousemove" ? "pointermove" : "pointerup";
    canvasEl.dispatchEvent(clonePointerEvent(pointerType, event, buttons));
    canvasEl.dispatchEvent(cloneMouseEvent(type, event, buttons));
    return true;
  };

  const forwardWheel = (event) => {
    const canvasEl = graphCanvas();
    if (!canvasEl) return false;
    canvasEl.dispatchEvent(cloneWheelEvent(event));
    return true;
  };

  const hasOwnWheelHandler = (target) => {
    for (let el = target; el && el !== root; el = el.parentElement) {
      if (typeof el.onwheel === "function") return true;
    }
    return false;
  };

  const hasScrollableAncestor = (target) => {
    for (let el = target; el && el !== root; el = el.parentElement) {
      if (!(el instanceof HTMLElement)) continue;
      const style = getComputedStyle(el);
      const scrollY = /(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
      const scrollX = /(auto|scroll|overlay)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
      if (scrollY || scrollX) return true;
    }
    return false;
  };

  const hasInteractiveTarget = (target) => {
    if (!(target instanceof Element)) return true;
    return Boolean(target.closest([
      "button",
      "input",
      "textarea",
      "select",
      "label",
      "a",
      "canvas",
      "[contenteditable='true']",
      "[role='button']",
      ".vnccs-uc-tools",
      ".vnccs-uc-tool-settings",
      ".vnccs-custom-select-menu",
      ".vnccs-uc-staging-popover",
      ".vnccs-uc-modal-overlay",
      ".vnccs-uc-layers",
      ".vnccs-uc-layer",
    ].join(",")));
  };

  const canForwardFrom = (target) => {
    if (root._vnccsUniCanvasGraphNavigationSuspended) return false;
    if (hasInteractiveTarget(target)) return false;
    if (hasOwnWheelHandler(target)) return false;
    if (hasScrollableAncestor(target)) return false;
    return true;
  };

  const finishPan = (event) => {
    if (event._vnccsUniCanvasForwardedGraphInput) return;
    if (!panning) return;
    panning = false;
    event.preventDefault();
    event.stopPropagation();
    forwardMouse("mouseup", event, 0);
    window.removeEventListener("mousemove", movePan, true);
    window.removeEventListener("mouseup", finishPan, true);
  };

  const movePan = (event) => {
    if (event._vnccsUniCanvasForwardedGraphInput) return;
    if (!panning) return;
    event.preventDefault();
    event.stopPropagation();
    forwardMouse("mousemove", event, event.buttons || 4);
  };

  root.addEventListener("mousedown", (event) => {
    if (event._vnccsUniCanvasForwardedGraphInput) return;
    if (event.button !== 1) return;
    if (!canForwardFrom(event.target)) return;
    if (!forwardMouse("mousedown", event, 4)) return;
    panning = true;
    event.preventDefault();
    event.stopPropagation();
    window.addEventListener("mousemove", movePan, true);
    window.addEventListener("mouseup", finishPan, true);
  }, true);

  root.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    if (!canForwardFrom(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  root.addEventListener("wheel", (event) => {
    if (event._vnccsUniCanvasForwardedGraphInput) return;
    if (!canForwardFrom(event.target)) return;
    if (!forwardWheel(event)) return;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, passive: false });
}

const uid = () => `uc_${Math.random().toString(36).slice(2, 10)}`;
const MASK_OVERLAY_COLOR = "rgba(255, 143, 163, 0.48)";
const STAGE_MIN_SCALE = 0.1;
const STAGE_MAX_SCALE = 20;
const STAGE_FIT_PADDING_PX = 48;
const STAGE_SCALE_FACTOR = 0.999;
const STAGE_SNAP_POINTS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5];
const STAGE_SNAP_TOLERANCE = 0.02;
const ZOOM_DRAG_PIXELS_PER_DOUBLING = 240;
const STATE_UPLOAD_DEBOUNCE_MS = 1200;
const HISTORY_LIMIT = 20;
const MOVE_SNAP_GRID_SIZE = 64;
const RENDER_LOD_MIN_CANVAS_SIDE = 1024;
const RENDER_LOD_OVERSAMPLE = 2.25;

const UNICANVAS_LAYOUT_BASE_WIDTH = 320 / 0.2035;
const UNICANVAS_LAYOUT_BASE_HEIGHT = 34 / 0.0311;
const LORA_STACK_MAX = 10;
const NUMERIC_SETTINGS = new Set(["inference_scale", "seed", "steps", "cfg", "denoise", "batch_size", "anima_lllite_strength", "fun_controlnet_strength", "minimax_h3_steps", "krea2_likeness"]);
// The Seed dice starts active: every fresh canvas draws a new seed per run.
const DEFAULT_SEED_MODE = "randomize";
const UNICANVAS_MODEL_MODULES = {
  sdxl: {
    key: "sdxl",
    aliases: ["illustrious"],
    label: "SDXL",
    base: "sdxl",
    isEditModel: false,
    detect: ["sdxl", "illustrious", "pony", "xl"],
    defaults: {
      generation_mode: "sdxl",
      sampler_name: "euler",
      scheduler: "normal",
      steps: 24,
      cfg: 7,
    },
  },
  anima: {
    key: "anima",
    aliases: [],
    label: "Anima",
    base: "anima",
    isEditModel: false,
    detect: ["anima"],
    defaults: {
      generation_mode: "anima",
      diffusion_model_name: "",
      clip_name: "qwen_3_06b_base.safetensors",
      vae_name: "qwen_image_vae.safetensors",
      clip_type: "stable_diffusion",
      sampler_name: "euler",
      scheduler: "simple",
      steps: 30,
      cfg: 4.5,
      turbo_enabled: false,
      dmd_lora_name: "anima\\anima-turbo-lora-v0.1.safetensors",
      dmd_lora_strength: 1,
      anima_lllite_inpaint: true,
      anima_lllite_name: "anima-lllite-inpainting-v2.safetensors",
      anima_lllite_strength: 1,
    },
  },
  flux_klein: {
    key: "flux_klein",
    aliases: ["flux-klein", "klein"],
    label: "Flux Klein",
    base: "flux_klein",
    isEditModel: true,
    detect: ["klein", "flux-2", "flux2"],
    defaults: {
      generation_mode: "flux_klein",
      model_loader: "diffusion_model",
      diffusion_model_name: "flux-2-klein-9b-fp8.safetensors",
      clip_name: "qwen_3_8b_fp8mixed.safetensors",
      vae_name: "flux2-vae.safetensors",
      clip_type: "flux2",
      sampler_name: "euler",
      scheduler: "simple",
      steps: 4,
      cfg: 1,
    },
  },
  z_image: {
    key: "z_image",
    aliases: ["z-image", "zimage", "z_image_turbo"],
    label: "Z-image",
    base: "z_image",
    isEditModel: false,
    detect: ["z_image", "z-image", "zimage", "z_image_turbo"],
    defaults: {
      generation_mode: "z_image",
      model_loader: "diffusion_model",
      diffusion_model_name: "z_image_turbo_bf16.safetensors",
      clip_name: "qwen_3_4b.safetensors",
      vae_name: "ae.safetensors",
      clip_type: "lumina2",
      sampler_name: "res_multistep",
      scheduler: "simple",
      steps: 8,
      cfg: 1,
      aura_flow_shift: 3,
      fun_controlnet_patch_name: "Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors",
      fun_controlnet_strength: 1,
      fun_controlnet_inpaint: true,
    },
  },
  krea2_edit: {
    key: "krea2_edit",
    aliases: ["krea2-edit", "krea2_identity_edit"],
    label: "Krea2 Edit",
    base: "krea2_edit",
    isEditModel: true,
    detect: ["krea2", "krea-2", "krea_2"],
    defaults: {
      generation_mode: "krea2_edit",
      model_loader: "diffusion_model",
      diffusion_model_name: "krea2_turbo_fp8_scaled.safetensors",
      clip_name: "qwen3vl_4b_fp8_scaled.safetensors",
      vae_name: "qwen_image_vae.safetensors",
      clip_type: "krea2",
      krea2_edit_lora_name: "Krea2/krea2_identity_edit_v1_2.safetensors",
      krea2_likeness: 4,
      sampler_name: "euler",
      scheduler: "simple",
      steps: 10,
      cfg: 1,
      denoise: 1,
    },
  },
  minimax_h3: {
    key: "minimax_h3",
    aliases: ["minimaxh3", "minimax-h3", "h3"],
    label: "MiniMax H3",
    base: "minimax_h3",
    isEditModel: true,
    detect: ["minimax_h3", "minimax-h3", "minimaxh3", "h3"],
    defaults: {
      generation_mode: "minimax_h3",
      clip_type: "minimax",
      sampler_name: "res_multistep",
      scheduler: "simple",
      steps: 20,
      minimax_h3_lora_name: "",
      minimax_h3_lora_strength: 0,
      cfg: 1,
      denoise: 1,
    },
  },
  ...UNICANVAS_QWEN21_MODULE,
};
const UNICANVAS_MODEL_LOADERS = {
  checkpoint: {
    key: "checkpoint",
    label: "Checkpoint",
    forcedMode: "sdxl",
    defaults: { model_loader: "checkpoint" },
    fields: [
      { setting: "ckpt_name", label: "Checkpoint", asset: "checkpoints" },
    ],
    validate(settings) {
      return settings.ckpt_name ? null : "Select a checkpoint first";
    },
  },
  diffusion_model: {
    key: "diffusion_model",
    aliases: ["unet", "diffusion"],
    label: "Diffusion Model",
    defaults: { model_loader: "diffusion_model" },
    fields: [
      { setting: "diffusion_model_name", label: "Diffusion Model", asset: "diffusion_models" },
      { setting: "clip_name", label: "CLIP", asset: "text_encoders" },
      { setting: "vae_name", label: "VAE", asset: "vae_models" },
    ],
    validate(settings) {
      return settings.diffusion_model_name && settings.clip_name && settings.vae_name
        ? null
        : "Select diffusion model, CLIP and VAE first";
    },
  },
  gguf: {
    key: "gguf",
    label: "GGUF",
    defaults: { model_loader: "gguf" },
    fields: [
      { setting: "gguf_model_name", label: "GGUF Model", asset: "gguf_models" },
      // Architecture hint for GGUF files without metadata (ComfyUI-GGUF's list; "auto" guesses).
      { setting: "gguf_arch", label: "Architecture", asset: "gguf_architectures" },
      { setting: "clip_name", label: "CLIP", asset: "text_encoders" },
      { setting: "vae_name", label: "VAE", asset: "vae_models" },
    ],
    validate(settings) {
      return settings.gguf_model_name && settings.clip_name && settings.vae_name
        ? null
        : "Select GGUF model, CLIP and VAE first";
    },
  },
};
const UNICANVAS_MODEL_ALIASES = Object.fromEntries(
  Object.values(UNICANVAS_MODEL_MODULES).flatMap((module) => [[module.key, module.key], ...(module.aliases || []).map((alias) => [alias, module.key])])
);
const UNICANVAS_LOADER_ALIASES = Object.fromEntries(
  Object.values(UNICANVAS_MODEL_LOADERS).flatMap((loader) => [[loader.key, loader.key], ...(loader.aliases || []).map((alias) => [alias, loader.key])])
);

function uniCanvasModelDetectMatches(name, pattern) {
  const source = String(name || "").toLowerCase();
  const token = String(pattern || "").toLowerCase();
  if (!source || !token) return false;
  if (/^[a-z0-9]+$/.test(token)) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[\\s_./\\\\-])${escaped}($|[\\s_./\\\\-])`, "i").test(source);
  }
  return source.includes(token);
}

function getUniCanvasModelModule(mode) {
  const key = UNICANVAS_MODEL_ALIASES[String(mode || "sdxl").toLowerCase()] || "sdxl";
  return UNICANVAS_MODEL_MODULES[key] || UNICANVAS_MODEL_MODULES.sdxl;
}

function getUniCanvasModelLoader(loaderType) {
  const key = UNICANVAS_LOADER_ALIASES[String(loaderType || "checkpoint").toLowerCase()] || "checkpoint";
  return UNICANVAS_MODEL_LOADERS[key] || UNICANVAS_MODEL_LOADERS.checkpoint;
}

const QWEN21_CACHE_OPTIONS = {
  qwen21_cache_device: { auto: "Auto", gpu: "GPU", cpu: "CPU", off: "Off" },
  qwen21_cache_dtype: { default: "Default", int8: "INT8", int4: "INT4" },
};

function makeDefaultUniCanvasSettings() {
  return {
    ...UNICANVAS_MODEL_MODULES.sdxl.defaults,
    model_selection_mode: "presets",
    generation_mode: "illustrious",
    minimax_h3_steps: 20,
    remove_bg_model: "birefnet",
    // Performance (settings popover): ComfyUI EasyCache on, tiled VAE for low memory off.
    step_cache: true,
    vae_chunking: false,
    // Inpaint keeps the full bbox; non-edit models can opt into crop and stitch.
    inpaint_crop_to_mask: false,
    auto_name_layers: false,
    remove_bg_edit_model: "qwen_image21",
    edit_reference_images: [],
    qwen21_cache_device: "auto",
    qwen21_cache_dtype: "default",
    qwen21_turbo_enabled: false,
    qwen21_turbo_previous_settings: null,
    minimax_h3_frame_count: 5,
    draw_id: "",
    selected_preset_id: "sdxl",
    model_loader: "checkpoint",
    ckpt_name: "",
    diffusion_model_name: "",
    gguf_model_name: "",
    gguf_arch: "auto",
    clip_name: UNICANVAS_MODEL_MODULES.anima.defaults.clip_name,
    vae_name: UNICANVAS_MODEL_MODULES.anima.defaults.vae_name,
    clip_type: UNICANVAS_MODEL_MODULES.anima.defaults.clip_type,
    turbo_enabled: false,
    dmd_lora_name: UNICANVAS_MODEL_MODULES.anima.defaults.dmd_lora_name,
    dmd_lora_strength: 1,
    lora_stack: [],
    inference_scale: 1,
    positive: "",
    negative: "",
    seed: 0,
    seed_mode: DEFAULT_SEED_MODE,
    batch_size: 1,
    denoise: 0.65,
    grow_mask_by: 6,
  };
}

const MODEL_SELECTION_SETTINGS = new Set(["ckpt_name", "diffusion_model_name", "gguf_model_name", "clip_name", "vae_name"]);
const MCP_MODEL_SELECTION = new Set([...MODEL_SELECTION_SETTINGS, "generation_mode", "model_loader",
  "model_selection_mode", "gguf_arch", "clip_type"]);
const MCP_MODEL_SETTINGS = new Set([...MCP_MODEL_SELECTION, "turbo_enabled", "dmd_lora_name", "dmd_lora_strength", "lora_stack"]);
const MCP_GENERATION_LIMITS = {
  batch_size: [1, 99], steps: [1, 1000], minimax_h3_steps: [1, 60], seed: [0, 4294967295],
  cfg: [0, 100], denoise: [0, 1], inference_scale: [0.01, 16], grow_mask_by: [0, 512],
};
const TOOL_ICONS = {
  pose: POSE_ICON,
  move: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M224.15,179.17l-46.83-46.82,37.93-13.51.76-.3a20,20,0,0,0-1.76-37.27L54.16,29A20,20,0,0,0,29,54.16L81.27,214.24A20,20,0,0,0,118.54,216c.11-.25.21-.5.3-.76l13.51-37.92,46.83,46.82a20,20,0,0,0,28.28,0l16.69-16.68A20,20,0,0,0,224.15,179.17Zm-30.83,25.17-48.48-48.48A20,20,0,0,0,130.7,150a20.66,20.66,0,0,0-3.74.35A20,20,0,0,0,112.35,162c-.11.25-.21.5-.3.76L100.4,195.5,54.29,54.29l141.21,46.1-32.71,11.66c-.26.09-.51.19-.76.3a20,20,0,0,0-6.17,32.48h0l48.49,48.48Z"/></svg>`,
  brush: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M236,32a12,12,0,0,0-12-12c-44.78,0-90,48.54-115.9,82a64,64,0,0,0-80,62c0,12-3.1,22.71-9.23,31.76A43,43,0,0,1,9.4,206.05a11.88,11.88,0,0,0-4.91,13.38A12.07,12.07,0,0,0,16.11,228h76A64,64,0,0,0,154,148C187.49,122.05,236,76.8,236,32ZM209.62,46.39c-4,12.92-13.15,27.49-26.92,42.91-3,3.39-6.16,6.7-9.35,9.89a104.31,104.31,0,0,0-16.5-16.51c3.19-3.19,6.49-6.32,9.88-9.35C182.15,59.55,196.71,50.43,209.62,46.39ZM92.07,204H42a80.17,80.17,0,0,0,10.14-40,40,40,0,1,1,40,40Zm38.18-91.32c3.12-3.93,6.55-8.09,10.23-12.35a80.52,80.52,0,0,1,15.23,15.24c-4.26,3.68-8.42,7.11-12.35,10.23A64.43,64.43,0,0,0,130.25,112.68Z"/></svg>`,
  eraser: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M216,204H141l86.84-86.84a28,28,0,0,0,0-39.6L186.43,36.19a28,28,0,0,0-39.6,0L28.19,154.82a28,28,0,0,0,0,39.6l30.06,30.07A12,12,0,0,0,66.74,228H216a12,12,0,0,0,0-24ZM163.8,53.16a4,4,0,0,1,5.66,0l41.38,41.38a4,4,0,0,1,0,5.65L160,151l-47-47ZM71.71,204,45.16,177.45a4,4,0,0,1,0-5.65L96,121l47,47-36,36Z"/></svg>`,
  sam: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M252,152a12,12,0,0,1-12,12H228v12a12,12,0,0,1-24,0V164H192a12,12,0,0,1,0-24h12V128a12,12,0,0,1,24,0v12h12A12,12,0,0,1,252,152ZM56,76H68V88a12,12,0,0,0,24,0V76h12a12,12,0,1,0,0-24H92V40a12,12,0,0,0-24,0V52H56a12,12,0,0,0,0,24ZM184,188h-4v-4a12,12,0,0,0-24,0v4h-4a12,12,0,0,0,0,24h4v4a12,12,0,0,0,24,0v-4h4a12,12,0,0,0,0-24ZM222.14,82.83,82.82,222.14a20,20,0,0,1-28.28,0L33.85,201.46a20,20,0,0,1,0-28.29L173.17,33.86a20,20,0,0,1,28.28,0l20.69,20.68A20,20,0,0,1,222.14,82.83ZM159,112,144,97,53.65,187.31l15,15Zm43.31-43.31-15-15L161,80l15,15Z"/></svg>`,
  rect: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M71.49,60.55a12,12,0,0,0-23,0l-36,120A12,12,0,0,0,24,196H96a12,12,0,0,0,11.49-15.45ZM40.13,172,60,105.76,79.87,172ZM212,74a54,54,0,1,0-54,54A54.06,54.06,0,0,0,212,74Zm-84,0a30,30,0,1,1,30,30A30,30,0,0,1,128,74Zm96,70H136a12,12,0,0,0-12,12v52a12,12,0,0,0,12,12h88a12,12,0,0,0,12-12V156A12,12,0,0,0,224,144Zm-12,52H148V168h64Z"/></svg>`,
  lasso: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M207.83,56.53C186.32,43.29,158,36,128,36S69.68,43.29,48.17,56.53C24.85,70.89,12,90.6,12,112s12.85,41.14,36.17,55.5c18.48,11.37,42,18.34,67.29,20.08-2,11.07-9.09,17.75-15.22,21.54-13.48,8.31-32.75,9.18-46.86,2.1A12,12,0,1,0,42.62,232.7a71.76,71.76,0,0,0,32,7.3,73.2,73.2,0,0,0,38.18-10.43c15.45-9.54,25-24.58,26.83-41.9,25.6-1.64,49.47-8.65,68.16-20.15C231.15,153.16,244,133.45,244,112S231.15,70.89,207.83,56.53Zm-134.44,97a21,21,0,0,1,20.16-9.35c10.36,1.39,16.54,9.43,19.72,19.13A135.3,135.3,0,0,1,73.39,153.56Zm64.87,10.14a61.84,61.84,0,0,0-10.76-24.82,46.08,46.08,0,0,0-30.75-18.46c-18-2.41-34.52,5.89-44.1,21C42.2,133,36,122.84,36,112c0-28.19,42.13-52,92-52s92,23.82,92,52C220,138.26,183.51,160.71,138.26,163.7Z"/></svg>`,
  resize: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M140,88a12,12,0,0,1,12-12h32a12,12,0,0,1,12,12v32a12,12,0,0,1-24,0V100H152A12,12,0,0,1,140,88ZM72,180h32a12,12,0,0,0,0-24H84V136a12,12,0,0,0-24,0v32A12,12,0,0,0,72,180ZM236,56V200a20,20,0,0,1-20,20H40a20,20,0,0,1-20-20V56A20,20,0,0,1,40,36H216A20,20,0,0,1,236,56Zm-24,4H44V196H212Z"/></svg>`,
  bbox: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M208,100a20,20,0,0,0,20-20V48a20,20,0,0,0-20-20H176a20,20,0,0,0-20,20v4H100V48A20,20,0,0,0,80,28H48A20,20,0,0,0,28,48V80a20,20,0,0,0,20,20h4v56H48a20,20,0,0,0-20,20v32a20,20,0,0,0,20,20H80a20,20,0,0,0,20-20v-4h56v4a20,20,0,0,0,20,20h32a20,20,0,0,0,20-20V176a20,20,0,0,0-20-20h-4V100ZM180,52h24V76H180ZM52,52H76V76H52ZM76,204H52V180H76Zm128,0H180V180h24Zm-24-48h-4a20,20,0,0,0-20,20v4H100v-4a20,20,0,0,0-20-20H76V100h4a20,20,0,0,0,20-20V76h56v4a20,20,0,0,0,20,20h4Z"/></svg>`,
  pan: `<svg viewBox="0 0 256 256" aria-hidden="true"><path class="fill" d="M188,44a32,32,0,0,0-8,1V44a32,32,0,0,0-60.79-14A32,32,0,0,0,76,60v50.83a32,32,0,0,0-52,36.7C55.82,214.6,75.35,244,128,244a92.1,92.1,0,0,0,92-92V76A32,32,0,0,0,188,44Zm8,108a68.08,68.08,0,0,1-68,68c-35.83,0-49.71-14-82.48-83.14-.14-.29-.29-.58-.45-.86a8,8,0,0,1,13.85-8l.21.35,18.68,30A12,12,0,0,0,100,152V60a8,8,0,0,1,16,0v60a12,12,0,0,0,24,0V44a8,8,0,0,1,16,0v76a12,12,0,0,0,24,0V76a8,8,0,0,1,16,0Z"/></svg>`,
};
const UI_ICONS = {
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
  mask: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="13" height="13" rx="2" stroke-dasharray="3 2"/><circle cx="10.5" cy="11.5" r="3.2" class="fill"/><path d="M18 14v6"/><path d="M15 17h6"/></svg>`,
  duplicate: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="10" height="10" rx="1.5"/><rect x="5" y="5" width="10" height="10" rx="1.5"/></svg>`,
  up: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>`,
  down: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>`,
  unlock: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.2-2.4"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 14h10l1-14"/><path d="M9 7V4h6v3"/></svg>`,
  undo: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>`,
  redo: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 7 5 5-5 5"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`,
  snap: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14"/><path d="M5 12h14"/><path d="M5 19h14"/><path d="M5 5v14"/><path d="M12 5v14"/><path d="M19 5v14"/><path d="m14.5 9.5 3 3-3 3"/><path d="M8 12h9"/></svg>`,
  dice: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="8.5" cy="8.5" r="1.4" class="fill"/><circle cx="15.5" cy="8.5" r="1.4" class="fill"/><circle cx="12" cy="12" r="1.4" class="fill"/><circle cx="8.5" cy="15.5" r="1.4" class="fill"/><circle cx="15.5" cy="15.5" r="1.4" class="fill"/></svg>`,
};
const PRESET_CHEVRON_ICON = `<svg class="vnccs-uc-model-card-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const MINUS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>`;
// Node-mode local backups stay well under the shared localStorage quota (see pruneLocalStateBackups).
const LOCAL_STATE_BACKUP_MAX_CHARS = 1_000_000;
// Settings holding base64 images live in the server state cache and the queued prompt only: in
// the widget value they end up in every ComfyUI workflow draft, and a few MB there exceed the
// localStorage quota ("Failed to save workflow draft").
const WIDGET_HEAVY_SETTINGS = ["edit_reference_images"];

function widgetSettings(settings) {
  const light = { ...(settings || {}) };
  for (const key of WIDGET_HEAVY_SETTINGS) delete light[key];
  return light;
}
const STAGING_ICONS = {
  discard: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12"/><path d="M18 6 6 18"/></svg>`,
  prev: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>`,
  next: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`,
  show: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  hide: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 10.6A3 3 0 0 0 13.4 13.4"/><path d="M9.9 5.2A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a17.4 17.4 0 0 1-2.4 3.2"/><path d="M6.1 6.7C3.8 8.3 2.5 12 2.5 12s3.5 7 9.5 7a9.7 9.7 0 0 0 4-.8"/></svg>`,
  accept: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`,
};

// Prompt enhance values live in the ComfyUI settings store (VNCCS > UniCanvas > Prompt enhance).
bindEnhanceSettingsReader((id) => {
  try {
    const store = app?.extensionManager?.setting;
    return typeof store?.get === "function" ? store.get(id) : app?.ui?.settings?.getSettingValue?.(id);
  } catch (_err) {
    return undefined;
  }
}, (id, value) => {
  try {
    const store = app?.extensionManager?.setting;
    if (typeof store?.set === "function") void store.set(id, value);
    else app?.ui?.settings?.setSettingValue?.(id, value);
  } catch (_err) {
    console.warn("[VNCCS UniCanvas] Could not save the prompt enhance system prompts", _err);
  }
});

class UniCanvasWidget {
  constructor(node) {
    this.node = node;
    this.standalone = node?.unicanvasStandalone === true;
    this.container = document.createElement("div");
    this.container.className = "vnccs-unicanvas";
    this.layers = [];
    this.panorama = null;
    this.activeLayerId = null;
    this.tool = "move";
    this.view = { x: 0, y: 0, scale: 1 };
    this.origin = { x: -512, y: -512 };
    this.size = { width: 2048, height: 2048 };
    this.bbox = { x: 0, y: 0, width: 1024, height: 1024 };
    this.shapeDraft = null;
    this.transformDraft = null;
    this.shapeComposite = "source-over";
    this.shapeType = "square";
    this.lassoPoints = [];
    this.hoverPoint = null;
    this.hoverPointerType = "mouse";
    this.brushSize = 48;
    this.lastDrawPointByTool = { brush: null, eraser: null, mask: null };
    this.opacity = 1;
    this.fg = "#ffffff";
    this.resizeKeepAspect = false;
    this.resizeTransformMode = "free";
    this.isPointerDown = false;
    this.pointerMode = null;
    this.lastPoint = null;
    this.dragStart = null;
    this.dragLayerId = null;
    this.zoomDragStart = null;
    this.intendedScale = 1;
    this.activeSnapPoint = null;
    this.lastScrollEventTimestamp = null;
    this.snapTimeout = null;
    this.didInitialCenter = false;
    this._isRestoring = true;
    this.stateCacheId = this.readStateCacheIdFromWidget() || this.createStateCacheId();
    this.stateBackupKey = null;
    // Only server-confirmed backups may be retired to free browser storage.
    window.setTimeout(() => {
      if (this._disposed) return;
      const key = this.getStateBackupKey();
      if (!key.startsWith("vnccs_unicanvas_backup_")) return; // standalone keeps its document
      try {
        const raw = window.localStorage?.getItem(key);
        if (raw?.length > LOCAL_STATE_BACKUP_MAX_CHARS && JSON.parse(raw)?.confirmed === true) window.localStorage.removeItem(key);
      } catch (_) {
        // Storage unavailable.
      }
    }, 15000);
    this.stateUploadTimer = null;
    this.lastUploadedStateJSON = "";
    this.pendingStateUpload = null;
    this.localStateBackupDisabled = false;
    this.localStateBackupWarned = false;
    this.stagingItems = [];
    this.activeStagingIndex = -1;
    this.drawInProgress = false;
    this.drawProgressTimer = null;
    this.renderQueued = false;
    this.settingsSyncTimer = null;
    this.fullSyncTimer = null;
    this.thumbnailRenderQueue = [];
    this.thumbnailRenderQueued = false;
    this.lodRenderQueue = [];
    this.lodRenderQueued = false;
    this.deferredCanvasCommitTimer = null;
    this.undoStack = [];
    this.redoStack = [];
    this.historyRestoring = false;
    this.snapToGrid = false;
    this.assets = { checkpoints: [], diffusion_models: [], gguf_models: [], gguf_architectures: ["auto"], text_encoders: [], vae_models: [], model_patches: [], loras: [], samplers: [], schedulers: [] };
    // Backend model-family descriptors (/vnccs/unicanvas/assets "model_modules"), by key and alias.
    this.modelDescriptors = new Map();
    this.checkpoints = [];
    this.presets = [];
    this.presetDownloads = {};
    this.presetDownloadTimer = null;
    this.presetPickerOpen = false;
    this._disposed = false;
    this._eventAbortController = null;
    this.settings = makeDefaultUniCanvasSettings();
    if (!this.settings.preset_runtime_settings || typeof this.settings.preset_runtime_settings !== "object") {
      this.settings.preset_runtime_settings = {};
    }
    this.sam = {
      model: "sam3",
      mode: "add",
      invert: false,
      points: [],
      redoPoints: [],
      maskCanvas: null,
      crop: null,
      layerId: null,
      busy: false,
      status: "",
    };

    this._buildDOM();
    this._customSelectController = installCustomSelects(this.container, {
      theme: "unicanvas",
    });
    installUniCanvasInputTools(this);
    installUniCanvasLayerTools(this);
    this._removeScaleEdit = installInferenceScaleEdit(this);
    this._createInitialLayers();
    const initialRestore = this._loadFromNode();
    const initialRevision = this._stateLoadRevision;
    initialRestore.finally(() => {
      if (this._disposed || initialRevision !== this._stateLoadRevision) return;
      this._isRestoring = false;
      if (this.settings.debug_mode) this.applyDebugMode();
      this.fitInitialView();
      this.syncPoseToolToActiveLayer();
      this.renderLayerList();
      this.render();
    });
    this._assetsReady = this._loadAssets();
    this._attachEvents();
    installCanvasDocuments(this);
    this.resize();
    this.render();
    this._detachMcp = attachUniCanvasMcp(this);
  }

  _buildDOM() {
    this.generationProgress = document.createElement("div");
    this.generationProgress.className = "vnccs-uc-generation-progress";
    this.generationProgress.innerHTML = `
      <div class="vnccs-uc-progress-label">Ready</div>
      <div class="vnccs-uc-progress-percent">0%</div>
      <div class="vnccs-uc-progress-track" role="progressbar" aria-label="Generation progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="vnccs-uc-progress-fill"></div></div>`;
    this.container.appendChild(this.generationProgress);
    this.stageWrap = document.createElement("div");
    this.stageWrap.className = "vnccs-uc-stage-wrap";
    this.canvas = document.createElement("canvas");
    this.canvas.className = "vnccs-uc-stage";
    this.stageWrap.appendChild(this.canvas);
    this.previewCanvas = document.createElement("canvas");
    this.previewCanvas.className = "vnccs-uc-preview-stage";
    this.stageWrap.appendChild(this.previewCanvas);
    this.hud = document.createElement("div");
    this.hud.className = "vnccs-uc-hud";
    this.stageWrap.appendChild(this.hud);
    this.stagingControls = document.createElement("div");
    this.stagingControls.className = "vnccs-uc-staging-popover";
    this.stagingPrevBtn = this._button(STAGING_ICONS.prev, "vnccs-uc-icon", () => this.selectRelativeStaging(-1), "Previous result");
    this.stagingCount = document.createElement("span");
    this.stagingCount.className = "vnccs-uc-staging-count";
    this.stagingNextBtn = this._button(STAGING_ICONS.next, "vnccs-uc-icon", () => this.selectRelativeStaging(1), "Next result");
    this.stagingToggleBtn = this._button(STAGING_ICONS.show, "vnccs-uc-icon", () => this.toggleStagingVisibility(), "Hide result preview");
    this.stagingAcceptBtn = this._button(STAGING_ICONS.accept, "vnccs-uc-icon", () => this.acceptStaging(), "Accept as layer");
    this.stagingControls.append(
      this._button(STAGING_ICONS.discard, "vnccs-uc-icon danger", () => this.discardStaging(), "Discard"),
      this.stagingPrevBtn,
      this.stagingCount,
      this.stagingNextBtn,
      this.stagingToggleBtn,
      this.stagingAcceptBtn
    );
    this.stageWrap.appendChild(this.stagingControls);
    this.transformControls = document.createElement("div");
    this.transformControls.className = "vnccs-uc-staging-popover";
    this.transformLabel = document.createElement("span");
    this.transformLabel.className = "vnccs-uc-staging-count vnccs-uc-transform-label";
    this.transformLabel.textContent = "Transform";
    this.transformControls.append(
      this._button(STAGING_ICONS.discard, "vnccs-uc-icon danger", () => this.cancelTransformDraft(), "Cancel transform"),
      this.transformLabel,
      this._button(STAGING_ICONS.accept, "vnccs-uc-icon", () => this.applyTransformDraft(), "Apply transform")
    );
    this.stageWrap.appendChild(this.transformControls);
    this.samPanel = document.createElement("div");
    this.samPanel.className = "vnccs-uc-staging-popover vnccs-uc-sam-panel";
    this.samModelSelect = document.createElement("select");
    this.samModelSelect.className = "vnccs-uc-select";
    this.samModelSelect.innerHTML = `
      <option value="sam3">SAM 3</option>
      <option value="sam2_large">SAM2 Large</option>
      <option value="sam1_huge">SAM1 Huge</option>`;
    this.samModelSelect.value = this.sam.model;
    this.samModelSelect.addEventListener("change", () => {
      this.sam.model = this.samModelSelect.value;
      this.clearSamMask();
    });
    this.samAddBtn = this._button("+ Add", "vnccs-uc-btn vnccs-uc-sam-mode", () => this.setSamPointMode("add"), "Green point: keep this area");
    this.samSubtractBtn = this._button("− Subtract", "vnccs-uc-btn vnccs-uc-sam-mode", () => this.setSamPointMode("subtract"), "Red point: remove this area");
    this.samUndoBtn = this._button(UI_ICONS.undo, "vnccs-uc-icon", () => this.undo(), "Undo segmentation or point (Ctrl+Z)");
    this.samRedoBtn = this._button(UI_ICONS.redo, "vnccs-uc-icon", () => this.redo(), "Redo segmentation or point (Ctrl+Y)");
    this.samInvertBtn = this._button("Invert", "vnccs-uc-btn", () => this.toggleSamInvert(), "Invert mask");
    this.samPointsLabel = document.createElement("span");
    this.samPointsLabel.className = "vnccs-uc-sam-points";
    this.samSegmentBtn = this._button("Segment", "vnccs-uc-btn primary", () => this.segmentSamMask(), "Build SAM mask");
    this.samApplyBtn = this._button(STAGING_ICONS.accept, "vnccs-uc-icon", () => this.applySamMask(), "Apply mask to selected layer");
    this.samClearBtn = this._button(STAGING_ICONS.discard, "vnccs-uc-icon danger", () => this.clearSamPrompt(), "Clear SAM points and mask");
    this.samStatus = document.createElement("span");
    this.samStatus.className = "vnccs-uc-sam-status";
    this.samStatus.setAttribute("role", "status");
    this.samStatus.setAttribute("aria-live", "polite");
    const samActions = document.createElement("div");
    samActions.className = "vnccs-uc-sam-actions";
    samActions.append(this.samClearBtn, this.samModelSelect, this.samAddBtn, this.samSubtractBtn, this.samUndoBtn, this.samRedoBtn, this.samInvertBtn, this.samPointsLabel, this.samSegmentBtn, this.samApplyBtn);
    this.samPanel.append(samActions, this.samStatus);
    this.stageWrap.appendChild(this.samPanel);
    this.buildPromptGuideOverlay();

    this.left = document.createElement("div");
    this.left.className = "vnccs-uc-left";
    this.side = document.createElement("div");
    this.side.className = "vnccs-uc-side";
    this.denoiseControl = document.createElement("div");
    this.denoiseControl.className = "vnccs-uc-side-control";
    this.denoiseControl.innerHTML = `
      <label class="vnccs-uc-denoise-control"><span data-denoise-label>Denoise</span>
        <input class="vnccs-uc-range" data-setting="denoise" type="range" min="0" max="1" step="0.01" value="${this.settings.denoise}">
        <input class="vnccs-uc-input" data-setting="denoise" type="number" lang="en-US" inputmode="decimal" min="0" max="1" step="0.01" value="${this.settings.denoise}">
      </label>`;
    this.layerList = document.createElement("div");
    this.layerList.className = "vnccs-uc-layers";
    this.maskLayerList = document.createElement("div");
    this.maskLayerList.className = "vnccs-uc-layer-group";
    this.rasterLayerList = document.createElement("div");
    this.rasterLayerList.className = "vnccs-uc-layer-group";
    this.layerList.append(this.maskLayerList, this.rasterLayerList);
    this.layerSubhead = document.createElement("div");
    this.layerSubhead.className = "vnccs-uc-layer-subhead";
    this.layerSubhead.innerHTML = `
      <select class="vnccs-uc-select" data-layer-control="blendMode">
        <option value="source-over">Normal</option>
        <option value="multiply">Multiply</option>
        <option value="screen">Screen</option>
        <option value="overlay">Overlay</option>
        <option value="darken">Darken</option>
        <option value="lighten">Lighten</option>
        <option value="color-dodge">Color Dodge</option>
        <option value="color-burn">Color Burn</option>
        <option value="hard-light">Hard Light</option>
        <option value="soft-light">Soft Light</option>
        <option value="difference">Difference</option>
        <option value="exclusion">Exclusion</option>
        <option value="hue">Hue</option>
        <option value="saturation">Saturation</option>
        <option value="color">Color</option>
        <option value="luminosity">Luminosity</option>
      </select>
      <label class="vnccs-uc-layer-opacity">Opacity <input class="vnccs-uc-range" type="range" min="0" max="1" step="0.01" data-layer-control="opacity"><span class="vnccs-uc-layer-opacity-value"></span></label>`;
    this.layersTopActions = document.createElement("div");
    this.layersTopActions.className = "vnccs-uc-layers-top-actions";
    this.layersTopActions.append(
      this._button("Import Image", "vnccs-uc-btn", () => this.fileInput.click(), "Import image")
    );
    this.flattenLayersFooter = document.createElement("div");
    this.flattenLayersFooter.className = "vnccs-uc-layers-footer";
    // PSD export/import share one grouped row: a small "PSD" group label plus two
    // equal buttons. Reviewer icon semantics: Export = upload (send layers out),
    // Import = download (bring a PSD file in).
    const PSD_ROW_EXPORT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 20h16"/></svg>`;
    const PSD_ROW_IMPORT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/></svg>`;
    this.psdImportInput = document.createElement("input");
    this.psdImportInput.className = "vnccs-uc-file";
    this.psdImportInput.type = "file";
    this.psdImportInput.accept = ".psd,application/octet-stream";
    this.psdExportBtn = this._button(`${PSD_ROW_EXPORT_ICON}<span>Export</span>`, "vnccs-uc-btn", () => this.exportPSD(), "Export visible raster layers to PSD");
    this.psdImportBtn = this._button(`${PSD_ROW_IMPORT_ICON}<span>Import</span>`, "vnccs-uc-btn", () => this.psdImportInput.click(), "Import layers from a PSD file");
    const psdRow = document.createElement("div");
    psdRow.className = "vnccs-uc-psd-row";
    const psdRowLabel = document.createElement("span");
    psdRowLabel.className = "vnccs-uc-psd-label";
    psdRowLabel.textContent = "PSD";
    psdRow.append(psdRowLabel, this.psdExportBtn, this.psdImportBtn);
    this.flattenLayersFooter.append(
      this._button("Flatten layers", "vnccs-uc-btn danger", () => this.confirmFlattenLayers(), "Flatten all layers"),
      psdRow,
      this.psdImportInput
    );
    // installUniCanvasLayerTools wires the PSD parse path through this explicit hook:
    // this footer is the single owner of the row and its hidden file picker.
    this.wirePsdImport = (onPickFile) => {
      this.psdImportInput.addEventListener("change", () => {
        const file = this.psdImportInput.files?.[0];
        this.psdImportInput.value = "";
        onPickFile?.(file);
      });
    };
    const layersBody = document.createElement("div");
    layersBody.className = "vnccs-uc-layers-section";
    layersBody.append(this.layerSubhead, this.layersTopActions, this.layerList, this.flattenLayersFooter);
    const layersSection = this._section("Layers", layersBody, [
      [UI_ICONS.plus, "Add raster", () => this.addLayer("raster")],
      [POSE_ICON, "Add pose layer", () => this.addPoseLayer()],
      [UI_ICONS.duplicate, "Duplicate selected", () => this.duplicateActiveLayer()],
      [UI_ICONS.up, "Move selected up", () => this.moveActiveLayer(-1)],
      [UI_ICONS.down, "Move selected down", () => this.moveActiveLayer(1)],
    ]);
    layersSection.classList.add("vnccs-uc-layers-section");

    this.promptBox = document.createElement("div");
    this.promptBox.className = "vnccs-uc-stack";
    const modelModeOptions = Object.values(UNICANVAS_MODEL_MODULES)
      .map((module) => `<option value="${this._escape(module.key)}">${this._escape(module.label)}</option>`)
      .join("");
    const modelLoaderOptions = Object.values(UNICANVAS_MODEL_LOADERS)
      .map((loader) => `<option value="${this._escape(loader.key)}">${this._escape(loader.label)}</option>`)
      .join("");
    const loaderFields = Object.values(UNICANVAS_MODEL_LOADERS).flatMap((loader) =>
      (loader.fields || []).map((field) => `
        <label class="vnccs-uc-field" data-loader-field="${this._escape(loader.key)}" data-config-override>
          ${this._escape(field.label)}<select class="vnccs-uc-select" data-setting="${this._escape(field.setting)}"></select>
        </label>`)
    ).join("");
    const cacheOptions = (key) => Object.entries(QWEN21_CACHE_OPTIONS[key])
      .map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
    this.promptBox.innerHTML = `
      <div class="vnccs-uc-field">
        <div class="vnccs-uc-prompt-head"><span>Prompt</span><button class="vnccs-uc-prompt-help" type="button" data-action="prompt-help" data-prompt-help aria-expanded="false" aria-label="How to prompt this model" title="How to prompt this model">?</button></div>
        <div class="vnccs-uc-enhance-wrap">
          <textarea class="vnccs-uc-textarea" data-setting="positive" aria-label="Prompt" placeholder="positive prompt"></textarea>
          <button class="vnccs-uc-enhance-btn" type="button" data-enhance="positive" aria-label="Enhance prompt" hidden></button>
        </div>
      </div>
      <div class="vnccs-uc-field">Negative
        <div class="vnccs-uc-enhance-wrap">
          <textarea class="vnccs-uc-textarea" data-setting="negative" aria-label="Negative prompt" placeholder="negative prompt"></textarea>
          <button class="vnccs-uc-enhance-btn" type="button" data-enhance="negative" aria-label="Enhance negative prompt" hidden></button>
        </div>
      </div>
      <div class="vnccs-uc-config-banner" data-config-banner hidden></div>
      <div class="vnccs-uc-model-tabs" data-config-override>
        <button class="vnccs-uc-model-tab" type="button" data-model-selection-mode="presets">Presets</button>
        <button class="vnccs-uc-model-tab" type="button" data-model-selection-mode="custom">Custom</button>
      </div>
      <div class="vnccs-uc-model-panel" data-model-panel="presets">
        <div data-preset-card-list data-config-override></div>
        <label class="vnccs-uc-infer-scale"><span>Inference scale</span><input class="vnccs-uc-range" data-setting="inference_scale" type="range" min="0.5" max="3" step="0.05" value="${this.formatSettingNumber(Math.min(3, Math.max(0.5, Number(this.settings.inference_scale) || 1)), 3)}"><span class="vnccs-uc-infer-size" data-inference-size></span></label>
      </div>
      <div class="vnccs-uc-model-panel" data-model-panel="custom">
        <div class="vnccs-uc-mode-loader-row">
          <label class="vnccs-uc-field" data-mode-control>Mode<select class="vnccs-uc-select" data-setting="generation_mode">${modelModeOptions}</select></label>
          <label class="vnccs-uc-field" data-config-override>Loader<select class="vnccs-uc-select" data-setting="model_loader">${modelLoaderOptions}</select></label>
        </div>
        <label class="vnccs-uc-infer-scale"><span>Inference scale</span><input class="vnccs-uc-range" data-setting="inference_scale" type="range" min="0.5" max="3" step="0.05" value="${this.formatSettingNumber(Math.min(3, Math.max(0.5, Number(this.settings.inference_scale) || 1)), 3)}"><span class="vnccs-uc-infer-size" data-inference-size></span></label>
        <div class="vnccs-uc-qwen21-cache" data-qwen21-cache hidden>
          <label class="vnccs-uc-field">KV cache device<select class="vnccs-uc-select" data-setting="qwen21_cache_device">${cacheOptions("qwen21_cache_device")}</select></label>
          <label class="vnccs-uc-field">KV cache precision<select class="vnccs-uc-select" data-setting="qwen21_cache_dtype">${cacheOptions("qwen21_cache_dtype")}</select></label>
        </div>
        ${loaderFields}
        <label class="vnccs-uc-field" data-family-field="krea2_edit" data-config-override title="Krea2 Identity Edit adapter: required for editing with this model">
          Edit LoRA<select class="vnccs-uc-select" data-setting="krea2_edit_lora_name"></select>
        </label>
      </div>
      <div class="vnccs-uc-turbo-section" data-turbo-panel data-config-override></div>
      <div class="vnccs-uc-h3-panel" data-h3-panel style="display:none">
        <div class="vnccs-uc-edit-steps-row"><label class="vnccs-uc-field"><span class="vnccs-uc-field-head"><span>Steps</span><span class="vnccs-uc-help" data-tip="REF2VA region edit — working area is &lt;Picture 1&gt;, Edit model references are &lt;Picture 2..5&gt;.">?</span></span><input class="vnccs-uc-input" data-setting="minimax_h3_steps" type="number" lang="en-US" inputmode="decimal" min="1" max="60" step="1"></label><button class="vnccs-uc-icon vnccs-uc-refs-btn" type="button" data-action="edit-refs" data-config-override title="Edit model reference images (up to 4)"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="14" height="12" rx="2"/><path d="M3 7v12a2 2 0 0 0 2 2h12"/></svg><span class="vnccs-uc-refs-badge" data-edit-refs-badge hidden>0</span></button></div>
      </div>
      <div class="vnccs-uc-h3-panel" data-edit-steps-panel style="display:none">
        <div class="vnccs-uc-edit-steps-row"><label class="vnccs-uc-field"><span class="vnccs-uc-field-head"><span>Steps</span><span class="vnccs-uc-help" data-edit-steps-help data-tip hidden>?</span></span><input class="vnccs-uc-input" data-setting="steps" type="number" lang="en-US" inputmode="decimal" min="1" max="60" step="1"></label><button class="vnccs-uc-icon vnccs-uc-refs-btn" type="button" data-action="edit-refs" data-config-override title="Edit model reference images (Krea2 Edit: 1, others: up to 4)"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="14" height="12" rx="2"/><path d="M3 7v12a2 2 0 0 0 2 2h12"/></svg><span class="vnccs-uc-refs-badge" data-edit-refs-badge hidden>0</span></button></div>
      </div>
      <div class="vnccs-uc-refs-row" data-standalone-refs-row data-config-override hidden>
        <button class="vnccs-uc-btn vnccs-uc-refs-wide" type="button" data-action="edit-refs" data-standalone-refs>Reference Images</button>
        <label class="vnccs-uc-ref-layers" title="Use all visible image layers inside the selection box as the first reference image"><input type="checkbox" data-setting="edit_use_layers_as_reference" data-use-layers-reference checked>Use Layers</label>
      </div>
      <div class="vnccs-uc-generation-grid">
        <label class="vnccs-uc-field" data-generic-steps>Steps<input class="vnccs-uc-input" data-setting="steps" type="number"></label>
        <label class="vnccs-uc-field">Sampler<select class="vnccs-uc-select" data-setting="sampler_name"></select></label>
        <label class="vnccs-uc-field">CFG<input class="vnccs-uc-input" data-setting="cfg" type="number" lang="en-US" inputmode="decimal" step="0.1"></label>
        <label class="vnccs-uc-field">Scheduler<select class="vnccs-uc-select" data-setting="scheduler"></select></label>
        <label class="vnccs-uc-field wide">Seed
          <span class="vnccs-uc-seed-row">
            <input class="vnccs-uc-input" data-setting="seed" type="number" min="0">
            <button class="vnccs-uc-icon vnccs-uc-seed-dice" type="button" data-action="seed-mode" title="Random seed">${UI_ICONS.dice}</button>
          </span>
        </label>
      </div>
      <div class="vnccs-uc-lora-stack" data-lora-stack data-config-override></div>`;
    this.drawBtn = this._button("GENERATE", "vnccs-uc-btn primary", () => this.draw(), "Generate");
    this.batchInput = document.createElement("input");
    this.batchInput.className = "vnccs-uc-input vnccs-uc-batch-input";
    this.batchInput.type = "number";
    this.batchInput.min = "1";
    this.batchInput.max = "99";
    this.batchInput.step = "1";
    this.batchInput.inputMode = "numeric";
    this.batchInput.dataset.setting = "batch_size";
    this.batchInput.title = "Images";
    this.drawControl = document.createElement("div");
    this.drawControl.className = "vnccs-uc-draw-control";
    this.stopBtn = this._button("", "vnccs-uc-btn stop", () => void this.stopDraw(), "Stop: interrupt the generation and free the VRAM it used");
    this.stopBtn.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="10" height="10" rx="2"/></svg><span>STOP</span>';
    this.stopBtn.hidden = true;
    this.drawControl.append(this.drawBtn, this.stopBtn, this.batchInput);
    installPromptEnhance(this);
    const promptSection = this._section("Parameters", this.promptBox);
    promptSection.classList.add("vnccs-uc-parameters-section");
    this.donateLink = document.createElement("a");
    this.donateLink.className = "vnccs-uc-donate-link";
    this.donateLink.href = "https://www.buymeacoffee.com/MIUProject";
    this.donateLink.target = "_blank";
    this.donateLink.rel = "noopener noreferrer";
    this.donateLink.title = "Support MIUProject";
    this.donateLink.innerHTML = `<img src="${VNCCS_DONATE_BANNER_URL}" alt="Support MIUProject">`;
    this.donateLink.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.donateLink.addEventListener("click", (e) => e.stopPropagation());

    // Denoise sits right under GENERATE: it is a generation parameter, not a layer one.
    this.left.append(this.drawControl, this.denoiseControl, promptSection, this.donateLink);
    this.side.append(layersSection);

    this.bottom = document.createElement("div");
    this.bottom.className = "vnccs-uc-bottom";
    this.tools = document.createElement("div");
    this.tools.className = "vnccs-uc-tools";
    [
      ["move", "Move layer"],
      ["brush", "Brush"],
      ["eraser", "Eraser"],
      ["sam", "SAM object mask"],
      ["rect", "Shape"],
      ["lasso", "Lasso"],
      ["resize", "Resize layer"],
      ["bbox", "Generation bbox"],
      ["pan", "Pan view"],
    ].forEach(([tool, title]) => this.tools.appendChild(this._toolButton(tool, title)));
    this.stageWrap.appendChild(this.tools);
    this.toolSettings = document.createElement("div");
    this.toolSettings.className = "vnccs-uc-tool-settings";
    // Tool settings dock in the right sidebar as a section ABOVE Layers (item 6):
    // the Layers section keeps flex:1 and shrinks while a tool is active. The
    // section head carries the active tool's title ("Brush Settings", ...);
    // renderToolSettings() fills the body and collapses the section when the
    // active tool has no settings.
    this.toolSettingsTitle = document.createElement("span");
    this.toolSettingsTitle.className = "vnccs-uc-section-title";
    this.toolSettingsHead = document.createElement("div");
    this.toolSettingsHead.className = "vnccs-uc-section-head";
    this.toolSettingsHead.append(this.toolSettingsTitle);
    this.toolSettingsSection = document.createElement("div");
    this.toolSettingsSection.className = "vnccs-uc-section vnccs-uc-tool-settings-section";
    this.toolSettingsSection.hidden = true;
    this.toolSettingsSection.append(this.toolSettingsHead, this.toolSettings);
    this.side.insertBefore(this.toolSettingsSection, layersSection);

    this.settingsBar = document.createElement("div");
    this.settingsBar.className = "vnccs-uc-settings";
    this.undoBtn = this._button(UI_ICONS.undo, "vnccs-uc-icon", () => this.undo(), "Undo");
    this.redoBtn = this._button(UI_ICONS.redo, "vnccs-uc-icon", () => this.redo(), "Redo");
    this.fitBtn = this._button("Fit", "vnccs-uc-btn", () => this.fitView(), "Fit");
    this.snapBtn = this._button(UI_ICONS.snap, "vnccs-uc-icon", () => this.toggleSnapToGrid(), "Snap to grid: move and resize the generation box in 1 px steps when off, 64 px when on (Ctrl/Cmd: 8 px)");
    this.zoomResetBtn = this._button("100%", "vnccs-uc-btn vnccs-uc-zoom-reset", () => this.resetZoom(), "Reset zoom to 100%");
    this.zoomResetBtn.hidden = true;
    this.gearBtn = this._button(UI_ICONS.gear, "vnccs-uc-icon vnccs-uc-gear", () => this.openUniCanvasSettings(), "UniCanvas settings");
    const settingsSpacer = document.createElement("div");
    settingsSpacer.className = "vnccs-uc-settings-spacer";
    this.settingsBar.append(this.undoBtn, this.redoBtn, this.fitBtn, this.zoomResetBtn, settingsSpacer, this.snapBtn, this.gearBtn);
    this.updateHistoryButtons();
    this.updateSnapButton();
    this.fileInput = document.createElement("input");
    this.fileInput.className = "vnccs-uc-file";
    this.fileInput.type = "file";
    this.fileInput.accept = "image/*";
    this.buildPanoramaControls();

    this.bottom.append(this.settingsBar, this.fileInput);

    this.container.append(this.left, this.stageWrap, this.side, this.bottom);
  }

  buildPanoramaControls() {
    const canvas = document.createElement("canvas");
    canvas.className = "vnccs-uc-panorama-orbit";
    this.panoramaOrbit = new PanoramaOrbitControl(canvas);
    this.panoramaPanel = document.createElement("div");
    this.panoramaPanel.className = "vnccs-uc-side-control vnccs-uc-panorama-controls";
    this.panoramaResetBtn = this._button("Reset", "vnccs-uc-btn vnccs-uc-panorama-reset", () => this.resetPanoramaView(), "Reset the view: yaw 0, pitch 0, roll 0, field of view 90 (undoable)");
    this.panoramaPanel.append(canvas, this.panoramaResetBtn);
    this.side.prepend(this.panoramaPanel);
    this.updatePanoramaControls();
  }

  // Back to the straight-ahead view; one undo step like any other view change.
  resetPanoramaView() {
    const panorama = this.panorama;
    if (!panorama || !panorama.beginCamera()) return;
    panorama.setCamera({ ...DEFAULT_PANORAMA_CAMERA });
    panorama.endCamera();
    this.setStatus("Panorama view reset");
  }

  panoramaLayerActive(settings = this.panorama?.settings) {
    return Boolean(settings) && this.activeLayerId === settings.baseLayerId;
  }

  updatePanoramaControls(settings = this.panorama?.settings) {
    if (!this.panoramaPanel) return;
    // The rotation widget belongs to the panorama layer: any other selected layer hides it.
    this.panoramaPanel.hidden = !settings || !this.panoramaLayerActive(settings);
    const bboxButton = this.tools.querySelector('[data-tool="bbox"]');
    if (bboxButton) bboxButton.hidden = Boolean(settings);
    this.panoramaOrbit?.update(this.panorama, settings);
  }


  choosePanoramaImport(img) {
    return new Promise((resolve) => {
      const overlay = document.createElement("div"); overlay.className = "vnccs-uc-modal-overlay";
      const modal = document.createElement("div"); modal.className = "vnccs-uc-modal";
      modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-label", "Import as panorama?");
      const title = document.createElement("div"); title.className = "vnccs-uc-modal-title"; title.textContent = "Import as panorama?";
      const message = document.createElement("div"); message.className = "vnccs-uc-modal-message";
      message.textContent = `${img.width} × ${img.height}. Is this a full 360 × 180° equirectangular panorama? The complete image will wrap onto a sphere. A typical panorama has a 2:1 aspect ratio; an ordinary wide photo does not contain a full spherical view.`;
      if (this.layers.some((layer) => this.getLayerWorldBounds(layer))) {
        // Every layer lives inside the panorama's square editing window, so existing content is resampled.
        message.textContent += this.settings.panorama_native_layers === true
          ? "\n\nYour existing layers will keep their native resolution: the editing window (and generation area) grows to fit the largest one, up to 4096 px."
          : "\n\nYour existing layers will be scaled into the panorama's 1024 \u00d7 1024 editing window, which can lower their quality. Turn on \"Keep layers at their native resolution\" in UniCanvas settings > Panorama to avoid that.";
        message.style.whiteSpace = "pre-line";
      }
      const previousFocus = document.activeElement;
      const close = (value) => { overlay.remove(); this._panoramaImportClose = null; previousFocus?.focus?.(); resolve(value); };
      this._panoramaImportClose = () => close("cancel");
      const actions = document.createElement("div"); actions.className = "vnccs-uc-modal-actions";
      const buttons = [
        this._button("Cancel", "vnccs-uc-btn", () => close("cancel")),
        this._button("Regular image", "vnccs-uc-btn", () => close("flat")),
        this._button("Panorama", "vnccs-uc-btn primary", () => close("panorama")),
      ];
      actions.append(...buttons); modal.append(title, message, actions); overlay.append(modal);
      overlay.addEventListener("keydown", e => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); close("cancel"); }
        if (e.key === "Tab") {
          e.preventDefault();
          const index = buttons.indexOf(document.activeElement);
          buttons[(index + (e.shiftKey ? 2 : 1)) % 3].focus();
        }
      });
      this.container.append(overlay); buttons[2].focus();
    });
  }

  async importPanorama(img, name) {
    this.poseEditor?.release();
    const next = new PanoramaDocument(this, { projection: "equirectangular", width: img.width, height: img.height });
    const previous = this.createHistorySnapshot();
    try {
      const contentLayers = this.layers.filter(layer => this.getLayerWorldBounds(layer));
      const content = contentLayers.length ? this.getLayersVisibleWorldRect(contentLayers) : this.bbox;
      const oldBbox = content.width > 0 && content.height > 0 ? content : { ...this.bbox };
      // Native mode keeps every layer at its own resolution: the editing window grows to the content
      // (up to PANORAMA_MAX_VIEW) instead of shrinking the layers into 1024.
      const native = this.settings.panorama_native_layers === true;
      const side = native ? Math.max(1024, Math.min(PANORAMA_MAX_VIEW, Math.ceil(Math.max(oldBbox.width, oldBbox.height)))) : 1024;
      next.settings.view = side;
      const destination = native && Math.max(oldBbox.width, oldBbox.height) <= side
        ? { x: Math.round((side - oldBbox.width) / 2), y: Math.round((side - oldBbox.height) / 2), width: oldBbox.width, height: oldBbox.height }
        : this.getImageFitInRect(oldBbox, { x: 0, y: 0, width: side, height: side });
      const views = this.layers.map(layer => {
        const out = document.createElement("canvas"); out.width = side; out.height = side;
        const ctx = out.getContext("2d");
        if (isImageLayer(layer)) this.drawRasterLayerToWorldRect(ctx, layer, oldBbox, destination);
        else ctx.drawImage(layer.canvas, oldBbox.x - this.origin.x, oldBbox.y - this.origin.y, oldBbox.width, oldBbox.height, destination.x, destination.y, destination.width, destination.height);
        return out;
      });
      this.origin = { x: 0, y: 0 }; this.size = { width: side, height: side };
      this.bbox = { x: 0, y: 0, width: side, height: side };
      this.panorama = next;
      for (let index = 0; index < this.layers.length; index++) {
        const layer = this.layers[index]; layer.canvas = views[index]; layer.hiresCanvas = null; layer.hiresRect = null;
        if (layer.pose) {
          const r = layer.pose.rect;
          layer.pose.rect = { x: destination.x + (r.x - oldBbox.x) * destination.width / oldBbox.width,
            y: destination.y + (r.y - oldBbox.y) * destination.height / oldBbox.height,
            width: r.width * destination.width / oldBbox.width, height: r.height * destination.height / oldBbox.height };
          const { yaw, pitch, roll, fov } = next.settings;
          layer.pose.panoramaCamera = { yaw, pitch, roll, fov };
        }
        this.invalidateLayerCaches(layer); next.commitLayer(layer);
      }
      const base = this.addLayer("raster", name, false, true);
      base.locked = true; next.settings.baseLayerId = base.id;
      next.ensureLayer(base).getContext("2d").drawImage(img, 0, 0);
      this.normalizeLayerOrder(); next.project();
      this.activeLayerId = this.layers.find(layer => layer.type === "raster" && layer.id !== base.id)?.id || base.id;
      this.setTool("move"); this.updatePanoramaControls();
      this.renderLayerList(); this.fitView(); this.requestRender();
      this.undoStack.push(previous); this.redoStack = []; this.updateHistoryButtons();
      this.syncToNode(); this.setStatus("Panorama ready.");
    } catch (error) {
      this.restoreHistorySnapshot(previous);
      throw error;
    }
  }

  async deletePanoramaLayer(id, { confirmed: decision } = {}) {
    const panorama = this.panorama;
    if (!panorama || panorama.settings.baseLayerId !== id || this._panoramaDeletePending) return false;
    if (this.editingBlocked || this._isRestoring || this.transformDraft || this.isPointerDown) {
      this.setStatus("Finish the current edit before deleting the panorama", true);
      return false;
    }
    this._panoramaDeletePending = true;
    try {
      const confirmed = decision ?? await this.confirmInWidget(
        "Delete panorama?",
        "Deleting this panorama will exit panorama mode and permanently discard the entire panorama workspace: all layers, staged results, and undo/redo history. This cannot be undone.",
        "Delete panorama"
      );
      if (!confirmed || this._disposed || this.panorama !== panorama) return false;
      if (this.editingBlocked || this._isRestoring || this.transformDraft || this.isPointerDown) return false;
      // Allocate the empty document before releasing the current workspace.
      const layers = [
        { id: uid(), name: "Inpaint Mask", type: "mask" },
        { id: uid(), name: "Base Layer", type: "raster" },
      ].map(layer => ({ ...layer, visible: true, locked: false, opacity: 1, blendMode: "source-over",
        canvas: this._createCanvas(1024, 1024) }));
      const backupKeys = [this.getStateBackupKey(), this.getLegacyStateBackupKey()];
      const clearBackup = () => {
        try { for (const key of backupKeys) window.localStorage?.removeItem(key); }
        catch (_) { /* Storage may be unavailable; the server snapshot is still replaced. */ }
      };
      this.cancelDeferredCanvasCommit();
      panorama.dispose();
      this.panorama = null;
      this._importRevision = (this._importRevision || 0) + 1;
      this._stateLoadRevision = (this._stateLoadRevision || 0) + 1;
      this.origin = { x: 0, y: 0 };
      this.size = { width: 1024, height: 1024 };
      this.bbox = { x: 0, y: 0, width: 1024, height: 1024 };
      this.layers = layers;
      this.activeLayerId = layers[1].id;
      this.stagingItems = [];
      this.activeStagingIndex = -1;
      this.undoStack = [];
      this.redoStack = [];
      clearBackup();
      this.clearSamPrompt();
      this.lastDrawPointByTool = { brush: null, eraser: null, mask: null };
      this.updatePanoramaControls();
      this.updateHistoryButtons();
      this.setTool("move", true);
      this.syncActiveLayerControls();
      this.syncInferenceControls();
      this.renderLayerList();
      this.fitView();
      this.requestRender();
      this.syncToNode();
      this.setStatus("Panorama workspace deleted. Panorama mode is off.");
      // This upload follows any pending panorama writes, including their backups.
      await this.flushStateUpload();
      if (this.layers === layers && !layers.some(layer => this.getLayerAlphaBounds(layer))) clearBackup();
      return true;
    } catch (error) {
      this.setStatus(`Could not delete panorama: ${error.message || error}`, true);
      return false;
    } finally {
      this._panoramaDeletePending = false;
    }
  }

  _section(title, body, actions = []) {
    const section = document.createElement("div");
    section.className = "vnccs-uc-section";
    const head = document.createElement("div");
    head.className = "vnccs-uc-section-head";
    const text = document.createElement("span");
    text.className = "vnccs-uc-section-title";
    text.textContent = title;
    const actionBox = document.createElement("div");
    actionBox.className = "vnccs-uc-section-actions";
    for (const [label, hint, fn] of actions) actionBox.append(this._button(label, "vnccs-uc-icon", fn, hint));
    head.append(text, actionBox);
    section.append(head, body);
    return section;
  }

  _button(label, className, onClick, title = label) {
    const btn = document.createElement("button");
    btn.className = className;
    btn.type = "button";
    if (typeof label === "string" && label.trim().startsWith("<svg")) {
      btn.innerHTML = label;
    } else {
      btn.textContent = label;
    }
    btn.title = title;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick?.();
    });
    return btn;
  }

  get editingBlocked() {
    return Boolean(this._generationPreparing || this._generationLocked || this.drawInProgress || this._canvasOperation || this._queuePreparing);
  }

  get historyGestureActive() {
    return Boolean(this.bboxSizeEdit || this.panoramaOrbit?.gesture) || (this.isPointerDown && !["pan", "zoom-drag", "idle"].includes(this.pointerMode));
  }

  get generationEditSelector() {
    return '.vnccs-uc-layers-section, [data-transform-action], [data-control^="transform-"], .vnccs-uc-pose-root, .vnccs-uc-panorama-controls, .vnccs-uc-sam-panel, .vnccs-uc-layer-menu, [data-tool="pose"], [data-enhance], [data-preset-download], [data-turbo-download], [data-bbox-dimension]';
  }

  isInteractionBlocked(event) {
    if (this._isRestoring) return true;
    if (!this.editingBlocked) return false;
    if (this._canvasOperation) return true;
    if (this.stopBtn?.contains(event.target)) return false;
    if (event.target === this.canvas) {
      if (event.type === "pointerdown") return !(event.button === 1 || (event.button === 0 && (this.tool === "pan" || (this.tool === "move" && event.altKey))));
      if (event.type === "pointermove" && !this.isPointerDown) return false;
      if (["pointermove", "pointerup"].includes(event.type)) return !["pan", "zoom-drag"].includes(this.pointerMode);
      return !["wheel", "keydown"].includes(event.type);
    }
    const navigation = event.type === "wheel" || (event.type?.startsWith("pointer") && (event.button === 1 || event.buttons === 4));
    if (navigation && !event.target?.closest?.('.vnccs-uc-pose-root, .vnccs-uc-panorama-controls')) return false;
    return [this.drawBtn, this.undoBtn, this.redoBtn, this.transformControls, this.stagingAcceptBtn].some(control => control?.contains(event.target))
      || Boolean(event.target?.closest?.(this.generationEditSelector));
  }

  syncInteractionLock() {
    if (!this.container?.children) return;
    const locked = this.editingBlocked;
    if (locked) {
      if (!this._lockedChildren?.size) this._interactionPreviousFocus = document.activeElement;
      this._lockedChildren ||= new Map();
      const children = this._canvasOperation ? [...this.container.children]
        : [this.drawBtn, this.undoBtn, this.redoBtn, this.transformControls, this.stagingAcceptBtn, ...this.container.querySelectorAll(this.generationEditSelector)].filter(Boolean);
      for (const child of children) {
        if (!this._canvasOperation && !child.matches('button, input, select, textarea, canvas, .vnccs-uc-pose-root, .vnccs-uc-panorama-controls, .vnccs-uc-staging-popover, .vnccs-uc-sam-panel')) {
          children.push(...child.querySelectorAll('button, input, select, textarea, canvas'));
          continue;
        }
        if (!this._lockedChildren.has(child)) {
          this._lockedChildren.set(child, child.inert);
          child.inert = true;
        }
      }
    } else {
      for (const [child, inert] of this._lockedChildren || []) child.inert = inert;
      this._lockedChildren?.clear();
      if (this._interactionPreviousFocus?.isConnected && this.stopBtn?.contains(document.activeElement)) this._interactionPreviousFocus.focus({ preventScroll: true });
      this._interactionPreviousFocus = null;
    }
    const generating = Boolean(this._generationPreparing || this._generationLocked || this.drawInProgress) && !this._canvasOperation;
    this.showStopButton(generating);
    if (generating && this.isInteractionBlocked({ target: document.activeElement })) this.stopBtn?.focus({ preventScroll: true });
  }

  createEmptyCanvasState() {
    const stateId = this.createStateCacheId();
    const layerId = uid();
    return {
      version: 2, storage: "server_cache", state_id: stateId, output_id: `${stateId}_out`,
      origin: { x: -512, y: -512 }, size: { width: 2048, height: 2048 },
      bbox: { x: 0, y: 0, width: 1024, height: 1024 },
      settings: makeDefaultUniCanvasSettings(), snapToGrid: false, resizeTransformMode: "free",
      layers: [
        { id: uid(), name: "Inpaint Mask", type: "mask" },
        { id: layerId, name: "Base Layer", type: "raster" },
      ].map(layer => ({ ...layer, visible: true, locked: false,
        opacity: 1, blendMode: "source-over", crop: null, dataURL: null, cached: false })),
      activeLayerId: layerId,
    };
  }

  parseNumericInput(input, fallback = 0) {
    const normalized = this.normalizeNumericInputValue(input);
    const value = Number(normalized);
    return Number.isFinite(value) ? value : fallback;
  }

  normalizeNumericInputValue(input) {
    const normalized = String(input.value ?? "").replaceAll(",", ".");
    if (input.value !== normalized) {
      input.value = normalized;
    }
    input.lang = "en-US";
    input.inputMode = "decimal";
    return normalized;
  }

  formatSettingNumber(value, digits = 2) {
    if (!Number.isFinite(Number(value))) return "0";
    return Number(value).toFixed(digits).replace(/\.?0+$/, "");
  }

  insertDecimalPoint(input) {
    if (String(input.value).includes(".")) return;
    input.value = `${input.value || "0"}.`;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  generateRandomSeed() {
    const hi = Math.floor(Math.random() * 0x200000);
    const lo = Math.floor(Math.random() * 0x100000000);
    return hi * 0x100000000 + lo || 1;
  }

  promptInWidget(title, label, value = "") {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.className = "vnccs-uc-modal-overlay";
      const modal = document.createElement("div");
      modal.className = "vnccs-uc-modal";
      const titleEl = document.createElement("div");
      titleEl.className = "vnccs-uc-modal-title";
      titleEl.textContent = title;
      const field = document.createElement("label");
      field.className = "vnccs-uc-field";
      field.textContent = label;
      const input = document.createElement("input");
      input.className = "vnccs-uc-input";
      input.type = "text";
      input.value = value;
      const actions = document.createElement("div");
      actions.className = "vnccs-uc-modal-actions";
      const cancel = this._button("Cancel", "vnccs-uc-btn", () => close(null), "Cancel");
      const ok = this._button("OK", "vnccs-uc-btn primary", () => close(input.value), "OK");
      const close = (result) => {
        overlay.remove();
        resolve(result);
      };
      field.appendChild(input);
      actions.append(cancel, ok);
      modal.append(titleEl, field, actions);
      overlay.appendChild(modal);
      overlay.addEventListener("pointerdown", (e) => {
        if (e.target === overlay) close(null);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") close(input.value);
        if (e.key === "Escape") close(null);
      });
      this.container.appendChild(overlay);
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    });
  }

  confirmInWidget(title, message, confirmLabel = "OK") {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.className = "vnccs-uc-modal-overlay";
      const modal = document.createElement("div");
      modal.className = "vnccs-uc-modal";
      const titleEl = document.createElement("div");
      titleEl.className = "vnccs-uc-modal-title";
      titleEl.textContent = title;
      const messageEl = document.createElement("div");
      messageEl.className = "vnccs-uc-modal-message";
      // Callers pass our own literal copy (never user text), so innerHTML is
      // safe here: the New canvas copy uses <b> emphasis plus a literal \n,
      // which pre-line turns into a line break.
      messageEl.innerHTML = message;
      messageEl.style.whiteSpace = "pre-line";
      const actions = document.createElement("div");
      actions.className = "vnccs-uc-modal-actions";
      const cancel = this._button("Cancel", "vnccs-uc-btn", () => close(false), "Cancel");
      const ok = this._button(confirmLabel, "vnccs-uc-btn danger", () => close(true), confirmLabel);
      const close = (result) => {
        overlay.remove();
        resolve(result);
      };
      actions.append(cancel, ok);
      modal.append(titleEl, messageEl, actions);
      overlay.appendChild(modal);
      overlay.addEventListener("pointerdown", (e) => {
        if (e.target === overlay) close(false);
      });
      overlay.addEventListener("keydown", (e) => {
        // The modal owns every keypress while open: stop propagation so the
        // container/window shortcut handlers cannot act on the same event
        // (Esc closing the modal must not also exit fullscreen). Enter only
        // confirms when the confirm button itself has focus.
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close(false);
        } else if (e.key === "Enter") {
          e.stopPropagation();
          e.preventDefault();
          close(e.target === ok);
        } else {
          e.stopPropagation();
        }
      });
      this.container.appendChild(overlay);
      requestAnimationFrame(() => {
        ok.focus();
      });
    });
  }

  _toolButton(tool, title) {
    const btn = this._button("", "vnccs-uc-icon vnccs-uc-tool", () => this.setTool(tool), title);
    btn.innerHTML = TOOL_ICONS[tool] || "";
    btn.setAttribute("aria-label", title);
    btn.dataset.tool = tool;
    return btn;
  }

  _createCanvas(width = this.size.width, height = this.size.height, options = { readFrequently: true }) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(width));
    c.height = Math.max(1, Math.round(height));
    if (options?.readFrequently) c.getContext("2d", { willReadFrequently: true });
    return c;
  }

  configureImageContext(ctx, smoothing = true) {
    if (!ctx) return ctx;
    ctx.imageSmoothingEnabled = smoothing;
    if (smoothing) ctx.imageSmoothingQuality = "high";
    return ctx;
  }

  getReadbackContext(canvas, smoothing = true) {
    return this.configureImageContext(canvas.getContext("2d", { willReadFrequently: true }), smoothing);
  }

  _createInitialLayers() {
    if (this.layers.length) return;
    this.addLayer("raster", "Base Layer");
    this.activeLayerId = this.layers.find((layer) => layer.type === "raster")?.id || this.layers[0]?.id || null;
  }

  getLayerInsertIndex(type = "raster") {
    if (type === "mask") return 0;
    const firstRaster = this.layers.findIndex((layer) => layer.type !== "mask");
    return firstRaster < 0 ? this.layers.length : firstRaster;
  }

  insertLayerByType(layer) {
    if (!layer) return;
    this.layers.splice(this.getLayerInsertIndex(layer.type), 0, layer);
  }

  normalizeLayerOrder() {
    const masks = this.layers.filter((layer) => layer.type === "mask");
    if (!masks.length) {
      const mask = { id: uid(), name: "Inpaint Mask", type: "mask", visible: true, locked: false,
        opacity: 1, blendMode: "source-over", canvas: this._createCanvas() };
      this.invalidateLayerCaches(mask);
      masks.push(mask);
    }
    const rasters = this.layers.filter((layer) => layer.type !== "mask");
    this.layers = [...masks, ...rasters];
    if (this.panorama) {
      const base = this.layers.find(layer => layer.id === this.panorama.settings.baseLayerId);
      if (base) this.layers = [...this.layers.filter(layer => layer !== base), base];
    }
  }

  addLayer(type = "raster", name = null, recordHistory = true, deferRender = false) {
    if (type !== "pose" && this.tool === "pose") this.setTool("move");
    const previousActiveLayerId = this.activeLayerId;
    const layer = {
      id: uid(),
      name: name || this.getNextLayerName(type),
      type,
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: "source-over",
      canvas: this._createCanvas(),
    };
    this.invalidateLayerCaches(layer);
    this.insertLayerByType(layer);
    this.activeLayerId = layer.id;
    if (recordHistory) {
      this.pushHistoryEntry({ kind: "addLayer", layer, previousActiveLayerId });
    }
    if (deferRender) return layer;
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    return layer;
  }

  getNextLayerName(type = "raster") {
    const prefix = type === "mask" ? "Mask" : "Layer";
    const matcher = new RegExp(`^${prefix} (\\d+)$`);
    let max = 0;
    for (const layer of this.layers) {
      const match = String(layer.name || "").match(matcher);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `${prefix} ${max + 1}`;
  }

  invalidateLayerCaches(layer) {
    if (!layer) return;
    layer._pixelRevision = (layer._pixelRevision || 0) + 1;
    layer._serializedPixels = null;
    if (this.panorama) layer._panoramaDirty = true;
    layer._boundsCache = undefined;
    layer._boundsHint = undefined;
    layer._thumbCache = undefined;
    layer._renderLodCache = null;
    layer._hiresRenderLodCache = null;
  }

  captureLayerEditState(layer) {
    return {
      layer, canvas: layer.canvas, revision: layer._pixelRevision,
      width: layer.canvas.width, height: layer.canvas.height,
      originX: this.origin.x, originY: this.origin.y,
      panorama: this.panorama, panoramaRevision: this.panorama?.revision,
    };
  }

  isLayerEditStateCurrent(state, allowLocked = false) {
    return state && !this._disposed && !this._isRestoring && !this.editingBlocked && (allowLocked || !state.layer.locked) && this.layers.includes(state.layer)
      && state.canvas === state.layer.canvas && state.revision === state.layer._pixelRevision
      && state.width === state.layer.canvas.width && state.height === state.layer.canvas.height
      && this.transformDraft?.layerId !== state.layer.id && this.dragStart?.layerId !== state.layer.id
      && state.originX === this.origin.x && state.originY === this.origin.y
      && state.panorama === this.panorama && state.panoramaRevision === this.panorama?.revision;
  }

  invalidateLayerThumbnail(layer) {
    if (!layer) return;
    layer._thumbCache = undefined;
  }

  invalidateLayerRenderCaches(layer) {
    if (!layer) return;
    layer._pixelRevision = (layer._pixelRevision || 0) + 1;
    layer._serializedPixels = null;
    if (this.panorama) layer._panoramaDirty = true;
    layer._thumbCache = undefined;
    layer._renderLodCache = null;
    layer._hiresRenderLodCache = null;
  }

  markLayerPixelsChanged(layer, bounds = null, expandOnly = false) {
    if (!layer) return;
    layer._pixelRevision = (layer._pixelRevision || 0) + 1;
    layer._serializedPixels = null;
    if (this.panorama) layer._panoramaDirty = true;
    layer._thumbCache = undefined;
    layer._renderLodCache = null;
    layer._hiresRenderLodCache = null;
    if (!expandOnly) {
      layer._boundsCache = this.boundsAfterLocalChange(layer, bounds);
      return;
    }
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const next = this.clampCanvasBounds(bounds, layer.canvas);
    if (!next) return;
    // Unknown bounds with a search region pending (an earlier eraser stroke): grow the region.
    if (layer._boundsCache === undefined) {
      layer._boundsCache = this.boundsAfterLocalChange(layer, bounds);
      return;
    }
    if (layer._boundsCache === null) {
      layer._boundsCache = next;
      return;
    }
    const current = layer._boundsCache;
    const x1 = Math.min(current.x, next.x);
    const y1 = Math.min(current.y, next.y);
    const x2 = Math.max(current.x + current.width, next.x + next.width);
    const y2 = Math.max(current.y + current.height, next.y + next.height);
    layer._boundsCache = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }

  // Pixels changed only inside `bounds` (an eraser stroke, a SAM cut): the new alpha bounds lie
  // within the old ones plus `bounds`. Keep that area as the region the next measurement searches
  // (see getLayerAlphaBounds) instead of reading back and scanning the whole layer canvas.
  // Returns the new bounds cache value: undefined (measure later) or null (still empty).
  boundsAfterLocalChange(layer, bounds) {
    const known = layer._boundsCache !== undefined ? layer._boundsCache
      : layer._boundsHint?.canvas === layer.canvas ? layer._boundsHint.rect : undefined;
    layer._boundsHint = undefined;
    if (known === undefined || !bounds) return undefined;
    const changed = bounds.width > 0 && bounds.height > 0 ? this.clampCanvasBounds(bounds, layer.canvas) : null;
    const rect = !known ? changed : !changed ? known : {
      x: Math.min(known.x, changed.x), y: Math.min(known.y, changed.y),
      width: Math.max(known.x + known.width, changed.x + changed.width) - Math.min(known.x, changed.x),
      height: Math.max(known.y + known.height, changed.y + changed.height) - Math.min(known.y, changed.y),
    };
    // Empty before and nothing changed on the canvas: still empty.
    if (!rect) return null;
    layer._boundsHint = { canvas: layer.canvas, rect };
    return undefined;
  }

  clampCanvasBounds(bounds, canvas) {
    const x1 = Math.max(0, Math.floor(bounds.x));
    const y1 = Math.max(0, Math.floor(bounds.y));
    const x2 = Math.min(canvas.width, Math.ceil(bounds.x + bounds.width));
    const y2 = Math.min(canvas.height, Math.ceil(bounds.y + bounds.height));
    if (x2 <= x1 || y2 <= y1) return null;
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }

  invalidateAllLayerCaches() {
    for (const layer of this.layers) this.invalidateLayerCaches(layer);
  }

  get activeLayer() {
    return this.layers.find((l) => l.id === this.activeLayerId) || this.layers[0] || null;
  }

  setTool(tool, force = false) {
    if (tool === "mask") tool = "brush";
    if (!force && this.editingBlocked && (this._canvasOperation || tool === "pose")) return;
    if (this.tool === tool && !force) return;
    const previousTool = this.tool;
    if (previousTool === "pose" && tool !== "pose") {
      if (!this.editingBlocked) this.poseEditor?.commit({ saveView: Boolean(this.standalone && this.poseEditSession) });
      this.poseEditor?.setVisible(false);
      this.endPoseEditSession();
    }
    this.tool = tool;
    if (tool === "pose") void this.activatePoseTool(!force);
    this.container.querySelectorAll("[data-tool]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tool === tool);
      btn.setAttribute("aria-pressed", String(btn.dataset.tool === tool));
    });
    this.syncCursorStyle();
    this.renderToolSettings();
    this.renderSamPanel();
    this.updateSamControls();
    this.updateHud();
    this.updateContextCursor();
    this.updateToolPreviewOverlay();
    if (force || this.toolNeedsCanvasRender(previousTool) || this.toolNeedsCanvasRender(tool)) this.requestRender();
  }

  async activatePoseTool(create = true) {
    if (this._disposed || this._isRestoring) return;
    let layer = this.activeLayer;
    if (layer?.type !== "pose") {
      if (!create) { this.poseEditor?.setVisible(false); return; }
      if (!this.ensureWorldRectBounds(this.bbox, 0)) return;
      layer = this.addLayer("pose", "Pose Studio", true, true);
      layer.pose = { version: 1, rect: { ...this.bbox }, studio: {}, character: null,
        panoramaCamera: this.panorama ? { ...this.panorama.settings } : null };
      this.renderLayerList();
    }
    if (layer.locked || !layer.visible) {
      this.poseEditor?.setVisible(false);
      this.setStatus(`Unlock and show ${layer.name} to edit its pose.`, true);
      if (this.tool === "pose") this.setTool("move");
      return;
    }
    if (this.tool === "pose" && this.poseEditSession?.layerId !== layer.id) this.beginPoseEditSession(layer);
    this.poseEditor ||= new UniCanvasPoseEditor(this);
    try {
      if (this.panorama && layer.pose.panoramaCamera) {
        this.panorama.commit();
        const { yaw, pitch, roll, fov } = layer.pose.panoramaCamera;
        this.panorama.setCamera({ yaw, pitch, roll, fov });
        this.panorama.flushCamera();
      }
      await this.poseEditor.activate(layer, { show: this.tool === "pose" });
    } catch (_) { /* The shared editor reports initialization errors. */ }
  }

  // Pose layers are edited only in an explicit session (the Pose tool, Edit pose, the row's
  // pose button or a double-click). Selecting a pose layer just selects it, so it moves,
  // reorders and opens its context menu like any other layer.
  syncPoseToolToActiveLayer() {
    if (this.tool !== "pose") return;
    const layer = this.activeLayer;
    if (layer?.type !== "pose" || (this.poseEditSession && layer.id !== this.poseEditSession.layerId)) this.setTool("move");
  }

  // Layers "Add pose layer": a new Pose Studio layer over the generation bbox, opened in the editor.
  addPoseLayer() {
    if (this._disposed || this._isRestoring) return null;
    if (!this.ensureWorldRectBounds(this.bbox, 0)) return null;
    if (this.tool === "pose") this.finishPoseEdit(true);
    const layer = this.addLayer("pose", "Pose Studio", true, true);
    layer.pose = { version: 1, rect: { ...this.bbox }, studio: {}, character: null,
      panoramaCamera: this.panorama ? { ...this.panorama.settings } : null };
    this.renderLayerList();
    this.newPoseLayerId = layer.id; // a Cancel before the first Save removes it again
    this.editPoseLayer(layer);
    return layer;
  }

  // Layer context menu / row button / double-click: enter the Pose Studio editor on a pose layer.
  editPoseLayer(layer) {
    if (layer?.type !== "pose") return;
    if (this.tool === "pose" && this.poseEditSession?.layerId === layer.id) return;
    if (this.tool === "pose") this.finishPoseEdit(true);
    this.activeLayerId = layer.id;
    this.updateLayerListActiveState();
    this.syncActiveLayerControls();
    this.setTool("pose", true);
  }

  poseEditKey(pose) {
    return JSON.stringify([pose?.studio ?? null, pose?.viewport ?? null, pose?.rect ?? null, pose?.character ?? null, pose?.expression ?? null]);
  }

  beginPoseEditSession(layer) {
    const isNew = this.newPoseLayerId === layer.id;
    this.newPoseLayerId = null;
    this.poseEditSession = {
      layerId: layer.id,
      isNew,
      before: this.createLayerPixelSnapshot(layer),
      view: { ...this.view },
      intendedScale: this.intendedScale,
    };
    // The standalone workspace keeps the user's framing throughout pose editing.
    if (!this.standalone) this.centerBbox(true, layer.pose.rect, 2);
    this.requestRender();
    this.updateHistoryButtons();
    this.setStatus("Editing pose - Save pose (Enter) or Cancel when done. Ctrl+Z / Ctrl+Y undo and redo pose changes.");
  }

  // Leaving the Pose tool keeps the edit: one undo step for the whole session.
  endPoseEditSession() {
    const session = this.poseEditSession;
    if (!session) return;
    this.poseEditSession = null;
    const layer = this.layers.find((item) => item.id === session.layerId);
    if (layer?.pose && this.poseEditKey(layer.pose) !== this.poseEditKey(session.before?.pose)) {
      this.pushHistoryEntry({ kind: "layerPixels", layerId: layer.id, before: session.before, after: this.createLayerPixelSnapshot(layer) });
      this.syncToNode();
    }
    this.restorePoseEditView(session);
    this.refreshLayerRow(session.layerId);
    this.updateHistoryButtons();
    this.setStatus(layer ? `Pose saved: ${layer.name}` : "");
  }

  restorePoseEditView(session) {
    if (this.standalone) return;
    if (!session?.view) return;
    this.view = { ...session.view };
    this.intendedScale = session.intendedScale ?? this.view.scale;
    this.poseEditor?.layout();
    this.requestRender();
  }

  // Save pose (keep = true) or Cancel (restore the pose and pixels from before the session).
  finishPoseEdit(keep = true) {
    if (this.tool !== "pose") return;
    if (keep || !this.poseEditSession) {
      this.setTool("move");
      return;
    }
    const session = this.poseEditSession;
    this.poseEditSession = null;
    this.setTool("move");
    const layer = this.layers.find((item) => item.id === session.layerId);
    if (layer && session.isNew) {
      this.discardNewPoseLayer(layer, session);
      return;
    }
    if (layer && session.before) {
      this.restoreLayerPixelSnapshot(layer, session.before);
      this.markLayerPixelsChanged(layer);
      this.syncToNode();
    }
    this.restorePoseEditView(session);
    this.renderLayerList();
    this.requestRender();
    this.setStatus("Pose edit canceled");
  }

  // Cancel on a pose layer that was never saved: the layer is not created at all (no leftover
  // layer, no undo step for it).
  discardNewPoseLayer(layer, session) {
    const index = this.undoStack.findIndex((entry) => entry?.kind === "addLayer" && entry.layer === layer);
    const previousActiveLayerId = index >= 0 ? this.undoStack[index].previousActiveLayerId : null;
    if (index >= 0) this.undoStack.splice(index, 1);
    this.poseEditor?.release();
    this.layers = this.layers.filter((item) => item.id !== layer.id);
    this.activeLayerId = this.layers.some((item) => item.id === previousActiveLayerId) ? previousActiveLayerId : (this.layers[0]?.id || null);
    this.syncPoseToolToActiveLayer();
    this.restorePoseEditView(session);
    this.renderLayerList();
    this.updateHistoryButtons();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    this.setStatus("New pose layer canceled");
  }

  // Topmost visible image layer with content under a world point (pose layers: their rect).
  layerAtWorldPoint(point) {
    if (!point) return null;
    for (const layer of this.layers) {
      if (!layer.visible || layer.type === "mask") continue;
      if (layer.type === "pose") {
        const rect = layer.pose?.rect;
        if (rect && point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height) {
          const bounds = this.getLayerWorldBounds(layer);
          if (!bounds || (point.x >= bounds.x && point.y >= bounds.y && point.x < bounds.x + bounds.width && point.y < bounds.y + bounds.height)) return layer;
        }
        continue;
      }
      const x = Math.floor(point.x - this.origin.x), y = Math.floor(point.y - this.origin.y);
      if (x < 0 || y < 0 || x >= layer.canvas.width || y >= layer.canvas.height) continue;
      if (layer.hiresCanvas && layer.hiresRect) {
        const rect = this.normalizeLayerWorldRect(layer.hiresRect);
        if (point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height) return layer;
        continue;
      }
      try {
        if (layer.canvas.getContext("2d", { willReadFrequently: true }).getImageData(x, y, 1, 1).data[3] > 8) return layer;
      } catch (_) { /* tainted or detached canvas: skip */ }
    }
    return null;
  }

  // Layer context menu: bake a live pose layer into a plain raster layer (one undo step).
  rasterizePoseLayer(layer) {
    if (layer?.type !== "pose" || layer.locked) return;
    if (this.poseEditor?.layer === layer) this.poseEditor.commit();
    this.recordHistoryBefore();
    if (this.poseEditor?.layer === layer) this.poseEditor.release();
    layer.type = "raster";
    delete layer.pose;
    this.invalidateLayerCaches(layer);
    this.syncPoseToolToActiveLayer();
    this.renderLayerList();
    this.requestRender();
    this.syncToNode();
    this.setStatus(`Rasterized ${layer.name}`);
  }

  toolNeedsCanvasRender(tool) {
    return ["bbox", "resize"].includes(tool) || Boolean(this.shapeDraft) || Boolean(this.transformDraft) || this.lassoPoints.length > 0;
  }

  getToolSettingControls(tool = this.tool) {
    if (tool === "brush") return this.activeLayer?.type === "mask" ? ["brushSize", "opacity"] : ["brushSize", "fg", "opacity"];
    if (tool === "eraser" || tool === "mask") return ["brushSize", "opacity"];
    if (tool === "rect") return this.activeLayer?.type === "mask" ? ["shapeType", "opacity"] : ["shapeType", "fg", "opacity"];
    if (tool === "lasso") return ["fg", "opacity"];
    if (tool === "resize") return ["resizeMode", "keepAspect", "transformNumeric", "transformActions"];
    return [];
  }

  transformHint() {
    return this.resizeTransformMode === "crop"
      ? "Crop: drag an edge or corner inward to trim the layer, outward to bring the trimmed part back. Drag inside: move · Reset restores everything · Enter apply · Esc cancel"
      : "Drag inside: move · outside: rotate (Shift 15°) · corner: scale (Shift ratio, Alt center) · Ctrl+corner: distort · Ctrl+edge: skew · Ctrl+Alt+Shift+corner: perspective · Enter apply · Esc cancel";
  }

  renderToolSettings() {
    if (!this.toolSettings) return;
    const controls = this.getToolSettingControls();
    if (!controls.length) {
      this.toolSettings.classList.remove("visible");
      this.toolSettings.innerHTML = "";
      if (this.toolSettingsSection) this.toolSettingsSection.hidden = true;
      return;
    }
    const titleMap = { brush: "Brush", eraser: "Eraser", rect: "Shape", lasso: "Lasso", resize: "Transform" };
    const title = titleMap[this.tool] || this.tool;
    if (this.toolSettingsTitle) this.toolSettingsTitle.textContent = `${title} Settings`;
    const html = [];
    if (controls.includes("shapeType")) {
      const options = [["square", "Square"], ["circle", "Circle"], ["triangle", "Triangle"]]
        .map(([value, label]) => `<option value="${value}" ${this.shapeType === value ? "selected" : ""}>${label}</option>`).join("");
      html.push(`<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">Shape</span><select class="vnccs-uc-select" data-control="shapeType">${options}</select></label>`);
    }
    if (controls.includes("brushSize")) {
      html.push(`<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">Size</span><input class="vnccs-uc-range" type="range" min="1" max="220" value="${this.brushSize}" data-control="brushSize"></label>`);
    }
    if (controls.includes("fg")) {
      html.push(`<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">Color</span><input class="vnccs-uc-input" type="color" value="${this.fg}" data-control="fg"></label>`);
    }
    if (controls.includes("opacity")) {
      html.push(`<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">Opacity</span><input class="vnccs-uc-range" type="range" min="0" max="1" step="0.01" value="${this.opacity}" data-control="opacity"></label>`);
    }
    if (controls.includes("keepAspect")) {
      html.push(`<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">Keep ratio</span><input type="checkbox" ${this.resizeKeepAspect ? "checked" : ""} data-control="keepAspect"></label>`);
    }
    if (controls.includes("resizeMode")) {
      const options = Object.entries(TRANSFORM_MODE_LABELS)
        .map(([value, label]) => `<option value="${value}" ${this.resizeTransformMode === value ? "selected" : ""}>${this._escape(label)}</option>`)
        .join("");
      html.push(`<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">Mode</span><select class="vnccs-uc-select" data-control="resizeMode">${options}</select></label>`);
    }
    if (controls.includes("transformNumeric")) {
      // Absolute values over the frame the slider started from (reset by any canvas gesture).
      const sliders = this.transformDraft?.sliders || {};
      const slider = (key, label, min, max) => `<label class="vnccs-uc-tool-setting"><span class="vnccs-uc-tool-setting-label">${label}</span><input class="vnccs-uc-range" type="range" min="${min}" max="${max}" step="1" value="${Number(sliders[key]) || 0}" data-control="transform-${key}" title="${label}"><span class="vnccs-uc-tool-setting-value" data-transform-value="${key}">${Math.round(Number(sliders[key]) || 0)}°</span></label>`;
      html.push(slider("rotate", "Rotate", -180, 180), slider("tiltX", "3D tilt X", -75, 75), slider("tiltY", "3D tilt Y", -75, 75));
    }
    if (controls.includes("transformActions")) {
      const button = (action, label, title) => `<button class="vnccs-uc-btn" type="button" data-transform-action="${action}" title="${title}">${label}</button>`;
      html.push(`<div class="vnccs-uc-transform-actions">${[
        button("flip-h", "Flip H", "Flip horizontal"),
        button("flip-v", "Flip V", "Flip vertical"),
        button("rotate-ccw", "⟲ 90°", "Rotate 90° counter-clockwise"),
        button("rotate-cw", "⟳ 90°", "Rotate 90° clockwise"),
        button("rotate-180", "180°", "Rotate 180°"),
        button("reset", "Reset", "Reset the transform"),
      ].join("")}</div>`);
      html.push(`<div class="vnccs-uc-transform-hint" data-transform-hint>${this._escape(this.transformHint())}</div>`);
    }
    this.toolSettings.innerHTML = html.join("");
    this.toolSettings.classList.add("visible");
    if (this.toolSettingsSection) this.toolSettingsSection.hidden = false;
  }

  renderSamPanel() {
    if (!this.samPanel) return;
    const layer = this.activeLayer;
    const issue = !layer || layer.type !== "raster" ? "Select a raster layer in Layers to place SAM points."
      : layer.locked ? "Unlock the selected raster layer to place SAM points." : "";
    const fgCount = this.sam.points.filter((point) => point.label > 0).length;
    const bgCount = this.sam.points.length - fgCount;
    // Runs on every stage render while SAM is active: rebuild the counts only when they change.
    const pointsHTML = `<span class="vnccs-uc-sam-dot"></span>${fgCount} <span class="vnccs-uc-sam-dot bg"></span>${bgCount}`;
    if (this.samPointsLabel.innerHTML !== pointsHTML) this.samPointsLabel.innerHTML = pointsHTML;
    this.samModelSelect.value = this.sam.model;
    this.samUndoBtn.disabled = this.sam.busy || (!this.sam.points.length && !this.sam.maskCanvas && !this.undoStack.length);
    this.samRedoBtn.disabled = this.sam.busy || (!this.sam.redoPoints.length && !this.sam.redoMask && !this.redoStack.length);
    for (const [button, mode] of [[this.samAddBtn, "add"], [this.samSubtractBtn, "subtract"]]) {
      if (!button) continue;
      button.disabled = this.sam.busy || Boolean(issue);
      const selected = (this.sam.mode || "add") === mode;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    this.samInvertBtn.classList.toggle("active", this.sam.invert);
    this.samSegmentBtn.disabled = this.sam.busy || Boolean(issue) || !this.sam.points.length;
    this.samApplyBtn.disabled = this.sam.busy || !this.sam.maskCanvas;
    this.samClearBtn.disabled = this.sam.busy || (!this.sam.points.length && !this.sam.maskCanvas && !this.sam.redoPoints.length && !this.sam.redoMask);
    this.samStatus.textContent = issue || this.sam.status || "Add: green keep points. Subtract: red remove points. Click the selected image, then Segment.";
    this.samStatus.classList?.toggle("error", Boolean(issue || this.sam.error));
    this.updateHistoryButtons();
  }

  setSamPointMode(mode) {
    if (this.editingBlocked || this.sam.busy) return;
    this.sam.mode = mode;
    this.setSamStatus(mode === "subtract" ? "Click the image to add red remove points." : "Click the image to add green keep points.");
  }

  undoSamPoint() {
    if (this.editingBlocked || this.sam.busy) return false;
    if (this.sam.maskCanvas) {
      const mask = { maskCanvas: this.sam.maskCanvas, crop: this.sam.crop, layerId: this.sam.layerId, layerState: this.sam.layerState, invert: this.sam.invert };
      this.clearSamMask(false);
      this.sam.redoMask = mask;
      this.setSamStatus("Mask preview undone; points kept.");
      this.updateToolPreviewOverlay();
      return true;
    }
    if (!this.sam.points.length) return false;
    this.sam.redoPoints.push(this.sam.points.pop());
    this.clearSamMask(false);
    this.setSamStatus(`${this.sam.points.length} point${this.sam.points.length === 1 ? "" : "s"}`);
    this.requestRender();
    return true;
  }

  redoSamPoint() {
    if (this.editingBlocked || this.sam.busy) return false;
    if (this.sam.redoMask) {
      const mask = this.sam.redoMask;
      this.sam.redoMask = null;
      if (!this.isLayerEditStateCurrent(mask.layerState)) {
        this.setSamStatus("SAM input changed; segment again", true);
        return true;
      }
      Object.assign(this.sam, mask);
      this.setSamStatus("Mask preview restored. Highlighted area is kept; Apply removes the rest.");
      this.updateToolPreviewOverlay();
      return true;
    }
    if (!this.sam.redoPoints.length) return false;
    this.sam.points.push(this.sam.redoPoints.pop());
    this.clearSamMask(false);
    this.setSamStatus(`${this.sam.points.length} point${this.sam.points.length === 1 ? "" : "s"}`);
    this.requestRender();
    return true;
  }

  toggleSamInvert() {
    if (this.editingBlocked || this.sam.busy) return;
    this.sam.invert = !this.sam.invert;
    this.renderSamPanel();
    this.updateToolPreviewOverlay();
    this.setStatus(this.sam.invert ? "SAM invert on" : "SAM invert off");
  }

  syncCursorStyle() {
    const cursorMap = {
      brush: "crosshair",
      eraser: "crosshair",
      mask: "crosshair",
      rect: "crosshair",
      lasso: "crosshair",
      sam: "crosshair",
      resize: "default",
      bbox: "move",
      move: "move",
      pan: "grab",
      panorama: "grab",
    };
    this.canvas.style.cursor = cursorMap[this.tool] || "default";
  }

  updateContextCursor(point = this.hoverPoint) {
    if (this.isPointerDown) return;
    if (this.tool !== "resize") {
      this.syncCursorStyle();
      return;
    }
    const frame = this.getTransformFrame(this.activeLayer);
    const hit = point && frame ? hitTransform(frame, point, this.transformHitOptions()) : null;
    let cursor = "default";
    if (hit?.kind === "move") cursor = "move";
    else if (hit?.kind === "rotate") cursor = "grab";
    else if (hit?.kind === "mesh-point" || hit?.kind === "mesh-surface") cursor = "crosshair";
    else if (hit?.kind === "handle") {
      // Pick the resize cursor from the handle's real direction on screen (rotated frames too).
      const center = quadCenter(frame.quad);
      const handlePoint = frameHandlePoints(frame.quad, 0).find((item) => item.handle === hit.handle);
      const angle = ((Math.atan2(handlePoint.y - center.y, handlePoint.x - center.x) * 180 / Math.PI) + 360) % 180;
      cursor = angle < 22.5 || angle >= 157.5 ? "ew-resize" : angle < 67.5 ? "nwse-resize" : angle < 112.5 ? "ns-resize" : "nesw-resize";
    }
    this.canvas.style.cursor = cursor;
  }

  _attachEvents() {
    this._eventAbortController?.abort();
    this._eventAbortController = new AbortController();
    const eventSignal = this._eventAbortController.signal;
    const blockEditing = event => {
      if (!this.isInteractionBlocked(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ["pointerdown", "pointermove", "pointerup", "click", "dblclick", "input", "change", "keydown", "wheel", "drop", "paste", "contextmenu"]) {
      this.container.addEventListener(type, blockEditing, { capture: true, passive: false, signal: eventSignal });
    }
    enableUniCanvasGraphNavigationForwarding(this.container);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.resizeObserver.observe(this.stageWrap);
    this.canvas.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.canvas.addEventListener("pointerenter", (e) => this.onPointerHover(e));
    this.canvas.addEventListener("pointerleave", (e) => this.onPointerLeave(e));
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    // Double-click a pose layer on the canvas to edit its pose.
    this.canvas.addEventListener("dblclick", (e) => {
      if (this.tool === "pose" || this.isStagingActive?.()) return;
      const layer = this.layerAtWorldPoint(this.worldFromEvent(e));
      if (layer?.type !== "pose") return;
      e.preventDefault();
      this.editPoseLayer(layer);
    });
    this.canvas.addEventListener("auxclick", (e) => e.preventDefault());
    window.addEventListener("pointermove", (e) => this.onPointerMove(e), { signal: eventSignal });
    window.addEventListener("pointerup", (e) => this.onPointerUp(e), { signal: eventSignal });
    this.canvas.addEventListener("pointercancel", (e) => this.onPointerUp(e), { signal: eventSignal });
    this._flushStateBeforeUnload = (event) => {
      let unsaved = Boolean(this.pendingStateUpload || this.stateUploadsPending || this.settingsSyncTimer || this.fullSyncTimer
        || this._pendingStateCacheId || this._stateSaveFailed || this.isPointerDown || this.bboxSizeEdit || this.transformDraft || this.poseEditor?.isGestureActive?.());
      if (unsaved && this._protectedStateJSON && !this._isRestoring && !this._stateRestoreFailed) {
        try {
          const state = this.buildSerializedState(true);
          unsaved = JSON.stringify({ state_id: state.state_id, state }) !== this._protectedStateJSON;
        }
        catch (_) { /* A failed capture must keep the exit warning. */ }
      }
      if (event?.type === "beforeunload" && unsaved && !this._isRestoring && !this._stateRestoreFailed && !this._disposed) {
        event.preventDefault();
        event.returnValue = "";
      }
      void this.flushStateUpload(true);
    };
    window.addEventListener("pagehide", this._flushStateBeforeUnload, { signal: eventSignal });
    window.addEventListener("beforeunload", this._flushStateBeforeUnload, { signal: eventSignal });
    this.container.addEventListener("keydown", (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement) || !NUMERIC_SETTINGS.has(target.dataset.setting) || e.key !== ",") return;
      e.preventDefault();
      this.insertDecimalPoint(target);
    });
    const normalizeNumericEvent = (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement) || !target.dataset.setting) return;
      if (!NUMERIC_SETTINGS.has(target.dataset.setting)) return;
      this.normalizeNumericInputValue(target);
    };
    this.container.addEventListener("focusin", normalizeNumericEvent);
    this.container.addEventListener("input", normalizeNumericEvent);
    this.container.addEventListener("paste", () => window.setTimeout(() => {
      this.container.querySelectorAll("input[data-setting]").forEach((input) => {
        if (NUMERIC_SETTINGS.has(input.dataset.setting)) this.normalizeNumericInputValue(input);
      });
    }, 0));
    this.container.addEventListener("click", (e) => {
      const btn = e.target?.closest?.("[data-action], [data-model-selection-mode], [data-preset-picker-toggle], [data-preset-id], [data-preset-download], [data-turbo-download], [data-turbo-toggle]");
      if (!(btn instanceof HTMLElement)) return;
      if (btn.dataset.action === "lora-add" || btn.dataset.action === "lora-remove") {
        e.preventDefault();
        this.changeLoraRows(btn.dataset.action === "lora-add" ? "add" : "remove", Number(btn.dataset.loraIndex));
      } else if (btn.dataset.action === "seed-mode") {
        e.preventDefault();
        this.settings.seed_mode = (this.settings.seed_mode || DEFAULT_SEED_MODE) === "randomize" ? "fixed" : "randomize";
        // The dice is a deliberate choice: it survives restores even when the
        // built-in default changes again.
        this.settings.seed_mode_user_set = true;
        this.syncSeedModeControl();
        this.syncSettingsToWidget();
      } else if (btn.dataset.action === "edit-refs") {
        e.preventDefault();
        this.openEditReferenceImages();
      } else if (btn.dataset.action === "prompt-help") {
        e.preventDefault();
        this.togglePromptGuide();
      } else if (btn.dataset.modelSelectionMode) {
        e.preventDefault();
        this.settings.model_selection_mode = btn.dataset.modelSelectionMode === "custom" ? "custom" : "presets";
        if (this.recallModelChoice()) this.syncPromptControls();
        this.renderModelSelectionControls();
        this.syncSettingsToWidget();
        void checkModelDependencies(this, this.settings.model_selection_mode === "presets" ? this.getActivePreset() : null);
      } else if (btn.dataset.presetPickerToggle) {
        e.preventDefault();
        this.presetPickerOpen = !this.presetPickerOpen;
        this.renderModelSelectionControls();
      } else if (btn.dataset.presetId) {
        e.preventDefault();
        this.selectPreset(btn.dataset.presetId);
      } else if (btn.dataset.presetDownload) {
        e.preventDefault();
        this.downloadPreset(btn.dataset.presetDownload, "assets");
      } else if (btn.dataset.turboDownload) {
        e.preventDefault();
        this.downloadPreset(btn.dataset.turboDownload, "turbo");
      } else if (btn.dataset.turboToggle) {
        e.preventDefault();
        this.togglePresetTurbo(btn.dataset.turboToggle);
      }
    });
    this.canvas.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.left.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
    this.layerList.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
    const onLayerSubheadChange = (e) => {
      const target = e.target;
      const layer = this.activeLayer;
      if (!layer || !(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
      this.recordInputHistory(target);
      if (target.dataset.layerControl === "blendMode") layer.blendMode = target.value || "source-over";
      if (target.dataset.layerControl === "opacity") {
        layer.opacity = Number(target.value);
        this.invalidateLayerThumbnail(layer);
      }
      this.syncActiveLayerControls();
      this.requestRender();
    };
    this.layerSubhead.addEventListener("input", onLayerSubheadChange);
    this.layerSubhead.addEventListener("change", (e) => {
      onLayerSubheadChange(e);
      const layer = this.activeLayer;
      const row = layer ? this.layerList.querySelector(`[data-layer-id="${layer.id}"]`) : null;
      if (row) this.updateLayerRow(row, layer);
      this.syncLightStateToWidget();
      this.clearInputHistoryMarker(e.target);
    });

    this.toolSettings.addEventListener("input", (e) => {
      const target = e.target;
      if (target instanceof HTMLSelectElement && target.dataset.control === "shapeType") {
        this.shapeType = target.value;
        this.requestRender();
        return;
      }
      if (!(target instanceof HTMLInputElement)) return;
      if (target.dataset.control === "brushSize") this.brushSize = Number(target.value);
      if (target.dataset.control === "fg") this.fg = target.value;
      if (target.dataset.control === "opacity") this.opacity = Number(target.value);
      if (target.dataset.control === "keepAspect") this.resizeKeepAspect = target.checked;
      const transformSlider = /^transform-(rotate|tiltX|tiltY)$/.exec(target.dataset.control || "");
      if (transformSlider) {
        const key = transformSlider[1];
        const value = Number(target.value) || 0;
        const label = this.toolSettings.querySelector(`[data-transform-value="${key}"]`);
        if (label) label.textContent = `${Math.round(value)}°`;
        this.applyTransformSliders({ [key]: value });
        return;
      }
      if (["brushSize", "fg", "opacity"].includes(target.dataset.control)) this.updateToolPreviewOverlay();
      else this.requestRender();
    });
    this.toolSettings.addEventListener("click", (e) => {
      const button = e.target?.closest?.("[data-transform-action]");
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      this.runTransformAction(button.dataset.transformAction);
    });
    this.toolSettings.addEventListener("change", (e) => {
      const target = e.target;
      if (target instanceof HTMLInputElement && target.dataset.control === "keepAspect") {
        this.resizeKeepAspect = target.checked;
        this.requestRender();
      }
      if (target instanceof HTMLSelectElement && target.dataset.control === "resizeMode") {
        this.resizeTransformMode = normalizeTransformMode(target.value);
        if (this.transformDraft) this.transformDraft.kind = this.resizeTransformMode;
        const hint = this.toolSettings.querySelector("[data-transform-hint]");
        if (hint) hint.textContent = this.transformHint();
        this.updateTransformControls();
        this.updateContextCursor();
        this.requestRender();
      }
      this.clearInputHistoryMarker(target);
    });
    this.fileInput.addEventListener("change", () => {
    const file = this.fileInput.files?.[0];
    // Reset so choosing the SAME file again re-fires "change" (e.g. after its
    // layer was deleted) - a kept value would silently swallow the import.
    this.fileInput.value = "";
    return this.importFile(file);
  });
    this.denoiseControl.addEventListener("input", (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement) || target.dataset.setting !== "denoise") return;
      // Handled here; the left panel's generic data-setting listener must not apply it again.
      e.stopPropagation();
      this.updateDenoiseControlInput(target);
    });
    this.denoiseControl.addEventListener("change", (e) => {
      const target = e.target;
      if (target instanceof HTMLInputElement && target.dataset.setting === "denoise") {
        e.stopPropagation();
        this.updateDenoiseControlInput(target);
        this.syncDenoiseControls();
        this.syncSettingsToWidget();
      }
      this.clearInputHistoryMarker(target);
    });
    this.left.addEventListener("input", (e) => {
      const target = e.target;
      if (target?.dataset?.loraStackIndex !== undefined) {
        this.updateLoraStackFromControl(target);
        this.rememberModelChoice();
        this.syncSettingsToWidget();
        return;
      }
      const key = target?.dataset?.setting;
      if (!key) return;
      this.settings[key] = target.type === "checkbox" ? target.checked : NUMERIC_SETTINGS.has(key) ? this.parseNumericInput(target, this.settings[key]) : target.value;
      if (key === "batch_size") this.settings[key] = Math.max(1, Math.min(99, Math.round(Number(this.settings[key]) || 1)));
      if (target instanceof HTMLTextAreaElement) this.resizeTextareaToContent(target);
      if (key === "generation_mode") this.applyGenerationModeDefaults(target.value);
      if (key === "model_loader") this.applyModelLoaderDefaults(target.value);
      if (["ckpt_name", "diffusion_model_name", "gguf_model_name"].includes(key)) {
        this.autoDetectGenerationModeFromModel();
        this.syncPromptControls();
      }
      if (key === "inference_scale") this.syncInferenceControls(target);
      if (key in MODEL_MEMORY_ASSET_FIELDS || key === "clip_type" || key === "gguf_arch") this.rememberModelChoice();
      this.syncSettingsToWidget();
      if (key === "edit_use_layers_as_reference") this._vnccsRefsRender?.();
      if (["generation_mode", "model_loader", "ckpt_name", "diffusion_model_name", "gguf_model_name"].includes(key)) {
        void checkModelDependencies(this);
      }
    });
    this.left.addEventListener("change", (e) => {
      const target = e.target;
      if (target?.dataset?.loraStackIndex !== undefined) {
        this.updateLoraStackFromControl(target);
        this.renderLoraStackControls();
        this.syncSettingsToWidget();
        this.clearInputHistoryMarker(target);
        return;
      }
      const key = target?.dataset?.setting;
      if (target instanceof HTMLInputElement && NUMERIC_SETTINGS.has(key)) {
        this.settings[key] = this.parseNumericInput(target, this.settings[key]);
        if (key === "batch_size") this.settings[key] = Math.max(1, Math.min(99, Math.round(Number(this.settings[key]) || 1)));
        target.value = this.formatSettingNumber(this.settings[key], key === "inference_scale" ? 3 : 2);
        if (key === "inference_scale") this.syncInferenceControls(target);
        this.syncSettingsToWidget();
      } else if (key) {
        this.syncSettingsToWidget();
      }
      this.clearInputHistoryMarker(target);
    });
    this.setTool(this.tool, true);
  }

  async _loadAssets() {
    void sharedModelMemory().load();
    try {
      const res = await fetch("/vnccs/unicanvas/assets");
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      this.assets = {
        checkpoints: data.checkpoints || [],
        diffusion_models: data.diffusion_models || [],
        gguf_models: data.gguf_models || [],
        gguf_architectures: data.gguf_architectures?.length ? data.gguf_architectures : ["auto"],
        text_encoders: data.text_encoders || [],
        vae_models: data.vae_models || [],
        model_patches: data.model_patches || [],
        loras: data.loras || [],
        samplers: data.samplers || [],
        schedulers: data.schedulers || [],
      };
      this._assetsLoaded = true;
      this.modelDescriptors = indexModelDescriptors(data.model_modules);
      this.checkpoints = this.assets.checkpoints;
      for (const loader of Object.values(UNICANVAS_MODEL_LOADERS)) {
        for (const field of loader.fields || []) {
          this.fillSelect(field.setting, this.assets[field.asset] || []);
        }
      }
      this.fillSelect("sampler_name", this.assets.samplers || []);
      this.fillSelect("scheduler", this.assets.schedulers || []);
      this.renderLoraStackControls();
      if (this.settings.model_selection_mode !== "presets") {
        await sharedModelMemory().load();
        this.recallModelChoice({ onlyEmpty: true });
        if (!this.settings.ckpt_name && this.checkpoints[0]) this.settings.ckpt_name = this.checkpoints[0];
        if (!this.settings.diffusion_model_name && this.assets.diffusion_models[0]) this.settings.diffusion_model_name = this.assets.diffusion_models[0];
        if (!this.settings.gguf_model_name && this.assets.gguf_models[0]) this.settings.gguf_model_name = this.assets.gguf_models[0];
        if (!this.settings.clip_name && this.assets.text_encoders[0]) this.settings.clip_name = this.assets.text_encoders[0];
        if (!this.settings.vae_name && this.assets.vae_models[0]) this.settings.vae_name = this.assets.vae_models[0];
      }
      this.normalizeGenerationSettings();
      await this.loadPresets();
      this.syncPromptControls();
    } catch (err) {
      this.setStatus(`Asset list failed: ${err.message || err}`, true);
    }
  }

  async loadPresets() {
    if (this._disposed) return;
    try {
      const res = await fetch(`/vnccs/unicanvas/presets?t=${Date.now()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Preset list failed");
      if (this._disposed) return;
      this.presets = Array.isArray(data.presets) ? data.presets : [];
      this.presetDownloads = data.downloads || {};
    } catch (err) {
      this.presets = [];
      this.presetDownloads = {};
      this.setStatus(`Preset list failed: ${err.message || err}`, true);
    }
  }

  fillSelect(setting, values) {
    const selects = this.container.querySelectorAll(`[data-setting="${setting}"]`);
    if (!selects.length) return;
    const optionValues = [...(values || [])];
    const current = this.settings?.[setting];
    if (setting !== "scheduler" && current && !optionValues.includes(current)) optionValues.unshift(current);
    const options = optionValues.map((name) => `<option value="${this._escape(name)}">${this._escape(name)}</option>`).join("");
    selects.forEach((select) => {
      select.innerHTML = options;
    });
  }

  ensureSelectOption(select, value) {
    if (!(select instanceof HTMLSelectElement) || !value) return;
    const valueString = String(value);
    for (const option of select.options) {
      if (option.value === valueString) return;
    }
    const option = document.createElement("option");
    option.value = valueString;
    option.textContent = valueString;
    select.prepend(option);
  }

  // One row to start with; the "+" button adds rows (up to LORA_STACK_MAX). Older saves padded the
  // stack to five empty rows, so trailing empty rows are trimmed back to the last used one.
  normalizeLoraStack() {
    const raw = Array.isArray(this.settings.lora_stack) ? this.settings.lora_stack : [];
    const rows = raw.slice(0, LORA_STACK_MAX).map((item) => ({
      name: String(item?.name || item?.lora_name || ""),
      strength: Number.isFinite(Number(item?.strength)) ? Number(item.strength) : 1,
    }));
    const wanted = Math.max(1, Math.min(LORA_STACK_MAX, Number(this.settings.lora_rows) || 1));
    let used = rows.length;
    while (used > 1 && used > wanted && !rows[used - 1].name) used -= 1;
    rows.length = used;
    while (rows.length < 1) rows.push({ name: "", strength: 1 });
    this.settings.lora_stack = rows;
    this.settings.lora_rows = rows.length;
    return rows;
  }

  // Custom tab only: the files picked here are remembered per loader + Mode in the user's ComfyUI
  // user directory (server side), so every UniCanvas starts from them.
  rememberModelChoice() {
    if (this.settings.model_selection_mode !== "custom" || this._isRestoring) return;
    sharedModelMemory().remember(this.settings);
  }

  // Applies the remembered picks of the current loader + Mode. onlyEmpty keeps anything already set
  // (restoring a saved canvas); otherwise the last used files win (switching Mode / Loader / tab).
  recallModelChoice({ onlyEmpty = false } = {}) {
    if (this.settings.model_selection_mode !== "custom") return false;
    const patch = sharedModelMemory().recall(this.settings, this._assetsLoaded ? this.assets : null);
    let changed = false;
    for (const [key, value] of Object.entries(patch)) {
      if (key === "lora_rows") continue;
      if (onlyEmpty) {
        const set = key === "lora_stack" ? (this.settings.lora_stack || []).some((item) => item?.name) : this.settings[key];
        if (set) continue;
      }
      this.settings[key] = value;
      if (key === "lora_stack") this.settings.lora_rows = value.length;
      changed = true;
    }
    if (changed) this.renderLoraStackControls();
    return changed;
  }

  changeLoraRows(action, index) {
    const stack = this.normalizeLoraStack();
    if (action === "add") {
      if (stack.length >= LORA_STACK_MAX) return;
      stack.push({ name: "", strength: 1 });
    } else if (Number.isInteger(index) && index > 0 && index < stack.length) {
      stack.splice(index, 1);
    } else {
      return;
    }
    this.settings.lora_rows = stack.length;
    this.renderLoraStackControls();
    this.rememberModelChoice();
    if (action === "add") this.container.querySelector("[data-lora-rows]")?.lastElementChild?.scrollIntoView?.({ block: "nearest" });
    this.syncSettingsToWidget();
  }

  filteredLoraStack() {
    return this.normalizeLoraStack()
      .filter((item) => item.name && item.name !== "None" && Number(item.strength) !== 0)
      .map((item) => ({ name: item.name, strength: Number(item.strength) }));
  }

  makeSettingsPayload() {
    this.forceSelectedPresetModelSettings();
    const settings = JSON.parse(JSON.stringify(this.settings));
    settings.lora_stack = this.filteredLoraStack();
    // The enhance switches stay on the node; only the resolved automatic rewrite reaches a draw.
    stripEnhanceSettings(settings);
    delete settings.panorama_native_layers;
    const enhance = promptEnhancePayload(this);
    if (enhance) settings.prompt_enhance = enhance;
    return settings;
  }

  getModelKey() {
    return getUniCanvasModelModule(this.settings.generation_mode).key;
  }

  modelUsesNegative() {
    return resolvePromptGuide(this.modelDescriptors, this.settings.generation_mode)?.negativePrompt !== false;
  }

  renderLoraStackControls() {
    const container = this.container.querySelector("[data-lora-stack]");
    if (!container) return;
    const stack = this.normalizeLoraStack();
    const loraOptions = ["", ...(this.assets.loras || [])];
    const optionHTML = loraOptions.map((name) => {
      const label = name || "None";
      return `<option value="${this._escape(name)}">${this._escape(label)}</option>`;
    }).join("");
    container.innerHTML = `<div class="vnccs-uc-lora-stack-head"><span class="vnccs-uc-lora-stack-title">LoRA Stack</span><button class="vnccs-uc-icon" type="button" data-action="lora-add" title="Add a LoRA" aria-label="Add a LoRA"${stack.length >= LORA_STACK_MAX ? " disabled" : ""}>${UI_ICONS.plus}</button></div><div class="vnccs-uc-lora-rows" data-lora-rows></div>`;
    const rows = container.querySelector("[data-lora-rows]");
    stack.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = `vnccs-uc-lora-item ${item.name ? "" : "empty"} ${index > 0 ? "removable" : ""}`;
      row.innerHTML = `
        <select class="vnccs-uc-select" data-lora-stack-index="${index}" data-lora-stack-field="name">${optionHTML}</select>
        <input class="vnccs-uc-input" data-lora-stack-index="${index}" data-lora-stack-field="strength" type="number" lang="en-US" inputmode="decimal" step="0.05">
        ${index > 0 ? `<button class="vnccs-uc-icon" type="button" data-action="lora-remove" data-lora-index="${index}" title="Remove this LoRA" aria-label="Remove this LoRA">${MINUS_ICON}</button>` : ""}`;
      const select = row.querySelector("select");
      const strength = row.querySelector("input");
      if (select) select.value = item.name || "";
      if (strength) strength.value = this.formatSettingNumber(item.strength, 2);
      rows.appendChild(row);
    });
  }

  updateLoraStackFromControl(target) {
    const index = Number(target?.dataset?.loraStackIndex);
    const field = target?.dataset?.loraStackField;
    if (!Number.isInteger(index) || index < 0 || index >= LORA_STACK_MAX || !field) return;
    const stack = this.normalizeLoraStack();
    if (field === "name") stack[index].name = target.value || "";
    if (field === "strength") stack[index].strength = this.parseNumericInput(target, stack[index].strength);
  }

  normalizeRelName(value) {
    return String(value || "").replace(/\\/g, "/").toLowerCase();
  }

  getPresetById(id) {
    return (this.presets || []).find((preset) => preset.id === id) || null;
  }

  getActivePreset() {
    const mode = getUniCanvasModelModule(this.settings.generation_mode).key;
    const byId = this.getPresetById(this.settings.selected_preset_id);
    if (this.settings.model_selection_mode === "presets" && byId) return byId;
    if (byId && getUniCanvasModelModule(byId.settings?.generation_mode).key === mode) return byId;
    return (this.presets || []).find((preset) => preset.settings?.generation_mode === mode || preset.id === mode) || null;
  }

  // A linked config supplies the model/clip/vae tensors from the graph (model_loader "external"), so
  // generation_mode belongs to the user's Mode-list pick and the preset paths must not write it. This
  // mirrors the backend, which drops model_selection_mode/selected_preset_id for external draws
  // (nodes/unicanvas/draw.py). Without a linked config this returns null and the preset keeps owning
  // generation_mode exactly as before.
  _presetPinnedGenerationMode() {
    return this._isConfigLinked() ? this.settings.generation_mode : null;
  }

  // Applies a preset's model settings (generation_mode, model_loader, ckpt/diffusion/gguf, clip, vae).
  // pinnedGenerationMode carries the user's pre-merge generation_mode when a config is linked; null
  // means "no pin" and the preset writes generation_mode as usual.
  applyPresetModelSettings(preset, pinnedGenerationMode = null) {
    forceUniCanvasPresetModelSettings(this.settings, preset);
    if (pinnedGenerationMode !== null) this.settings.generation_mode = pinnedGenerationMode;
  }

  forceSelectedPresetModelSettings() {
    if (this.settings.model_selection_mode !== "presets") return null;
    const preset = this.getPresetById(this.settings.selected_preset_id);
    if (!preset) return null;
    this.applyPresetModelSettings(preset, this._presetPinnedGenerationMode());
    return preset;
  }

  presetAssetStatus(asset) {
    const status = this.presetDownloads?.[asset?.download_key] || {};
    const state = status.status || asset?.status || (asset?.installed ? "installed" : "missing");
    const progress = ["queued", "downloading"].includes(state);
    return {
      state,
      progress,
      installed: asset?.installed || state === "success" || state === "installed",
      message: status.message || asset?.message || (asset?.installed ? "Installed" : "Missing"),
      progressValue: status.progress ?? asset?.progress ?? 0,
    };
  }

  presetStatus(preset) {
    const assets = Array.isArray(preset?.assets) ? preset.assets : [];
    if (!assets.length) return { state: "missing", installed: false, progress: false, message: "Missing" };
    const assetStates = assets.map((asset) => this.presetAssetStatus(asset));
    const progress = assetStates.some((item) => item.progress);
    const installed = assetStates.every((item) => item.installed);
    const error = assetStates.find((item) => item.state === "error");
    if (progress) return { state: "progress", installed: false, progress: true, message: "Downloading" };
    if (installed) return { state: "installed", installed: true, progress: false, message: "Installed" };
    if (error) return { state: "missing", installed: false, progress: false, message: error.message || "Error" };
    return { state: "missing", installed: false, progress: false, message: "Missing" };
  }

  buildPresetCard(preset, turbo = false, head = false) {
    const asset = turbo ? preset?.turbo?.asset : null;
    const status = turbo ? this.presetAssetStatus(asset) : this.presetStatus(preset);
    const selected = turbo ? this.isPresetTurboEnabled(preset) : this.settings.selected_preset_id === preset.id;
    const card = document.createElement("div");
    card.role = "button";
    card.tabIndex = 0;
    const row = !turbo && !head;
    card.className = `vnccs-uc-model-card ${turbo ? "turbo" : ""} ${head ? "head" : ""} ${row ? "row" : ""} ${selected ? "selected" : ""} ${status.progress ? "progress" : status.installed ? "installed" : "missing"}`;
    if (turbo) {
      card.dataset.turboToggle = preset.id;
    } else if (head) {
      card.dataset.presetPickerToggle = "1";
      card.title = "Choose another preset";
      card.setAttribute("aria-haspopup", "listbox");
      card.setAttribute("aria-expanded", this.presetPickerOpen ? "true" : "false");
    } else {
      card.dataset.presetId = preset.id;
    }
    const statusClass = status.progress ? "progress" : status.installed ? "ok" : "missing";
    const statusText = status.progress ? (status.message || "Downloading") : status.installed ? "Installed" : "Download";
    const title = turbo ? preset.turbo?.asset?.name : preset.title;
    const desc = turbo ? preset.turbo?.asset?.description : preset.description;
    const modelName = turbo ? "" : getUniCanvasPresetModelName(preset);
    const downloadAttrs = turbo ? `data-turbo-download="${this._escape(preset.id)}"` : `data-preset-download="${this._escape(preset.id)}"`;
    // Menu rows stay one compact line (pick first, download from the header card); tooltips carry the description.
    const downloadButton = turbo || row || status.installed || status.progress
      ? ""
      : `<div class="vnccs-uc-model-card-actions"><button type="button" class="vnccs-uc-model-card-download" ${downloadAttrs}>Download</button></div>`;
    const toggle = turbo ? `<span class="vnccs-uc-toggle ${selected ? "active" : ""}" aria-hidden="true"></span>` : "";
    const statusNode = `<span class="vnccs-uc-model-card-status ${statusClass}">${this._escape(statusText)}</span>`;
    if (row && desc) card.title = desc;
    card.innerHTML = `
      <span class="vnccs-uc-model-card-top">
        <span class="vnccs-uc-model-card-badge ${statusClass}"></span>
        <span class="vnccs-uc-model-card-name">${this._escape(title || preset.label || preset.id)}</span>
        ${turbo ? `${statusNode}${toggle}` : statusNode}
        ${head ? PRESET_CHEVRON_ICON : ""}
      </span>
      ${modelName ? `<span class="vnccs-uc-model-card-model">${row ? "" : "Model: "}${this._escape(modelName)}</span>` : ""}
      ${turbo || row ? "" : `<span class="vnccs-uc-model-card-desc">${this._escape(desc || "")}</span>`}
      ${downloadButton}`;
    return card;
  }

  getPresetGroupLabel(preset) {
    const raw = String(preset?.group || preset?.label || preset?.id || "Model");
    const map = {
      sdxl: "SDXL",
      illustrious: "SDXL",
      anima: "Anima",
      flux_klein: "Flux",
      "flux klein9b": "Flux",
      "z-image": "Z-image",
      "z_image": "Z-image",
    };
    return map[raw.toLowerCase()] || raw;
  }

  groupPresetsByType() {
    const groups = new Map();
    const priority = new Map([["sdxl", 0], ["qwen_image21", 1], ["krea2_edit", 2]]);
    const presets = [...(this.presets || [])].sort((a, b) =>
      (priority.get(a.id) ?? priority.size) - (priority.get(b.id) ?? priority.size));
    for (const preset of presets) {
      const label = this.getPresetGroupLabel(preset);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(preset);
    }
    return groups;
  }

  renderModelSelectionControls() {
    const mode = this.settings.model_selection_mode === "custom" ? "custom" : "presets";
    this.container.querySelectorAll("[data-model-selection-mode]").forEach((button) => {
      button.classList.toggle("active", button.dataset.modelSelectionMode === mode);
    });
    // A linked config takes the model assets from the graph, so the Mode list is the only family
    // picker that still matters and it must be reachable in the node's default Presets mode: keep the
    // Custom panel open, collapsed to the Mode field (.vnccs-uc-mode-only), without switching tabs.
    // Without a linked config every panel gates exactly as before.
    const configLinked = this._isConfigLinked();
    this.container.querySelectorAll("[data-model-panel]").forEach((panel) => {
      const panelMode = panel.dataset.modelPanel;
      // Linked: only the Custom panel stays, with the local inference controls.
      panel.classList.toggle("vnccs-uc-mode-only", configLinked && panelMode === "custom");
      panel.style.display = configLinked ? (panelMode === "custom" ? "" : "none") : (panelMode === mode ? "" : "none");
    });
    const presetPanel = this.container.querySelector("[data-preset-card-list]");
    if (presetPanel) {
      presetPanel.innerHTML = "";
      const picker = document.createElement("div");
      picker.className = `vnccs-uc-model-picker ${this.presetPickerOpen ? "open" : ""}`;
      const activePreset = this.getActivePreset() || (this.presets || [])[0];
      if (activePreset && this.settings.model_selection_mode === "presets") this.settings.selected_preset_id = activePreset.id;
      if (activePreset) {
        picker.appendChild(this.buildPresetCard(activePreset, false, true));
      }
      const menu = document.createElement("div");
      menu.className = "vnccs-uc-model-picker-menu";
      for (const [groupLabel, groupPresets] of this.groupPresetsByType()) {
        const group = document.createElement("div");
        group.className = "vnccs-uc-model-picker-group";
        const title = document.createElement("div");
        title.className = "vnccs-uc-model-picker-group-title";
        title.textContent = groupLabel;
        group.appendChild(title);
        for (const preset of groupPresets) {
          group.appendChild(this.buildPresetCard(preset));
        }
        menu.appendChild(group);
      }
      picker.appendChild(menu);
      presetPanel.appendChild(picker);
    }
    const turboPanel = this.container.querySelector("[data-turbo-panel]");
    if (turboPanel) {
      turboPanel.innerHTML = "";
      const preset = this.getActivePreset();
      if (preset?.turbo?.asset) {
        const title = document.createElement("div");
        title.className = "vnccs-uc-turbo-title";
        title.textContent = "Turbo LoRA";
        turboPanel.append(title, this.buildPresetCard(preset, true));
        turboPanel.style.display = "";
      } else {
        turboPanel.style.display = "none";
      }
    }
    this.syncConfigOverride();
    const h3Panel = this.container.querySelector("[data-h3-panel]");
    const moduleKey = getUniCanvasModelModule(this.settings.generation_mode).key;
    const cacheRow = this.container.querySelector("[data-qwen21-cache]");
    if (cacheRow) {
      const presetMode = !configLinked && mode === "presets" ? this.getActivePreset()?.settings?.generation_mode : null;
      cacheRow.hidden = getUniCanvasModelModule(presetMode || moduleKey).key !== "qwen_image21";
      const panelMode = configLinked ? "custom" : mode;
      const scale = this.container.querySelector(`[data-model-panel="${panelMode}"] .vnccs-uc-infer-scale`);
      if (scale && scale.nextElementSibling !== cacheRow) scale.after(cacheRow);
    }
    if (h3Panel) {
      const h3Active = moduleKey === "minimax_h3";
      h3Panel.style.display = h3Active ? "" : "none";
    }
    // Edit-mode families own a full-width Steps field with an explanation of
    // their reference convention (spec section 9 style, user request); the
    // generic Steps row is hidden for every family that owns one.
    const editStepsHints = {
      flux_klein: "Guided edit - the working area is re-sampled under the prompt and denoise settings; Edit model references condition the result. Steps control the sampling depth.",
      qwen_image21: "Inpaint references start at <image1>. Use Layers adds the clean working area after the uploads in Inpaint, and first in reference edits.",
      krea2_edit: "Identity edit - the working area is the background (image 1); one Edit model reference is the character to put into it (image 2). Krea2 takes at most these two pictures.",
    };
    const editStepsPanel = this.container.querySelector("[data-edit-steps-panel]");
    if (editStepsPanel) {
      const hint = editStepsHints[moduleKey] || "";
      editStepsPanel.style.display = hint ? "" : "none";
      // The hint text lives on the "?" button next to Steps (shared hover tooltip) instead of a static div.
      const helpBtn = editStepsPanel.querySelector("[data-edit-steps-help]");
      if (helpBtn) {
        helpBtn.dataset.tip = hint;
        helpBtn.hidden = !hint;
      }
    }
    const genericSteps = this.container.querySelector("[data-generic-steps]");
    if (genericSteps) {
      const ownsSteps = moduleKey === "minimax_h3" || Boolean(editStepsHints[moduleKey]);
      genericSteps.style.display = ownsSteps ? "none" : "";
    }
    // Qwen-Image-2.1 family: mount and gate the QI2.1 settings panel.
    this.syncStandaloneGenerationControls();
    this.updateEditRefsBadge();
  }

  syncStandaloneGenerationControls() {
    if (!this.standalone) return;
    const module = getUniCanvasModelModule(this.settings.generation_mode);
    const steps = this.container.querySelector("[data-generic-steps]");
    if (steps) {
      steps.style.display = "";
      const input = steps.querySelector("input");
      input.dataset.setting = module.key === "minimax_h3" ? "minimax_h3_steps" : "steps";
      input.value = String(this.settings[input.dataset.setting] ?? 24);
    }
    const refs = this.container.querySelector("[data-standalone-refs-row]");
    if (refs) refs.hidden = !module.isEditModel;
    const useLayers = this.container.querySelector("[data-use-layers-reference]");
    if (useLayers) useLayers.checked = this.settings.edit_use_layers_as_reference !== false;
    if (this._editRefsFamily !== module.key) this.closeEditReferenceImages();
    this._editRefsFamily = module.key;
  }

  presetRuntimeSettingKeys(preset) {
    const keys = [
      "steps",
      "cfg",
      "sampler_name",
      "scheduler",
      "inference_scale",
      "denoise",
      "krea2_likeness",
      "turbo_enabled",
      "dmd_lora_name",
      "dmd_lora_strength",
      "qwen_lora_name",
      "qwen_lora_strength",
      "minimax_h3_steps",
      "minimax_h3_lora_name",
      "minimax_h3_lora_strength",
    ];
    const previousKey = this.getPresetTurboPreviousKey(preset);
    if (previousKey) keys.push(previousKey);
    return keys;
  }

  presetRuntimeSettingsStore() {
    if (!this.settings.preset_runtime_settings || typeof this.settings.preset_runtime_settings !== "object") {
      this.settings.preset_runtime_settings = {};
    }
    return this.settings.preset_runtime_settings;
  }

  snapshotPresetRuntimeSettings(preset) {
    if (!preset?.id) return;
    const snapshot = {};
    for (const key of this.presetRuntimeSettingKeys(preset)) {
      if (this.settings[key] !== undefined) snapshot[key] = this.settings[key];
    }
    this.presetRuntimeSettingsStore()[preset.id] = snapshot;
  }

  restorePresetRuntimeSettings(preset) {
    if (!preset?.id) return {};
    const saved = this.presetRuntimeSettingsStore()[preset.id];
    return saved && typeof saved === "object" ? saved : {};
  }

  applyPresetSettings(preset) {
    if (!preset?.settings) return;
    const savedRuntimeSettings = this.restorePresetRuntimeSettings(preset);
    // Captured before the preset merge below, so a linked config keeps the user's Mode-list pick
    // through both the spread and the forcing call.
    const pinnedGenerationMode = this._presetPinnedGenerationMode();
    this.settings = {
      ...this.settings,
      ...preset.settings,
      ...savedRuntimeSettings,
      model_selection_mode: "presets",
      selected_preset_id: preset.id,
    };
    this.applyPresetModelSettings(preset, pinnedGenerationMode);
    this.presetRuntimeSettingsStore();
    const module = getUniCanvasModelModule(this.settings.generation_mode);
    this.settings.generation_mode = module.key;
    this.syncInferenceControls();
  }

  selectPreset(presetId, { showDependencies = true } = {}) {
    const preset = this.getPresetById(presetId);
    if (!preset) return;
    const currentPreset = this.getActivePreset();
    if (currentPreset?.id && currentPreset.id !== preset.id) this.snapshotPresetRuntimeSettings(currentPreset);
    this.applyPresetSettings(preset);
    this.presetPickerOpen = false;
    // No auto-download: the header card shows the description and a Download button when missing.
    this.syncPromptControls();
    this.syncSettingsToWidget();
    if (showDependencies) void checkModelDependencies(this, preset);
  }

  isPresetTurboEnabled(preset) {
    const turbo = preset?.turbo;
    if (!turbo?.asset) return false;
    const setting = turbo.setting || "dmd_lora_name";
    const strengthSetting = turbo.strength_setting || "dmd_lora_strength";
    if (turbo.enable_setting && this.settings[turbo.enable_setting] !== true) return false;
    return this.normalizeRelName(this.settings[setting]).split("/").pop() === this.normalizeRelName(turbo.asset.relative_name).split("/").pop()
      && Number(this.settings[strengthSetting] ?? 0) > 0;
  }

  getPresetTurboPreviousKey(preset) {
    return `${preset?.id || "preset"}_turbo_previous_settings`;
  }

  getPresetTurboSettings(preset) {
    const fallbackTurboSettings = {
      sdxl: { steps: 4, cfg: 1 },
      anima: { steps: 12, cfg: 1 },
    };
    return {
      ...(fallbackTurboSettings[preset.id] || fallbackTurboSettings[preset.settings?.generation_mode] || {}),
      ...(preset?.turbo?.turbo_settings || {}),
    };
  }

  applyPresetTurboParameterProfile(preset) {
    if (!preset?.turbo?.asset) return;
    const previousKey = this.getPresetTurboPreviousKey(preset);
    const turboSettings = this.getPresetTurboSettings(preset);
    if (!this.settings[previousKey]) {
      this.settings[previousKey] = {
        steps: this.settings.steps,
        minimax_h3_steps: this.settings.minimax_h3_steps,
        cfg: this.settings.cfg,
        sampler_name: this.settings.sampler_name,
        scheduler: this.settings.scheduler,
      };
    }
    if (Number.isFinite(Number(turboSettings.steps))) this.settings.steps = Number(turboSettings.steps);
    if (Number.isFinite(Number(turboSettings.minimax_h3_steps))) this.settings.minimax_h3_steps = Number(turboSettings.minimax_h3_steps);
    if (Number.isFinite(Number(turboSettings.cfg))) this.settings.cfg = Number(turboSettings.cfg);
    if (turboSettings.sampler_name) this.settings.sampler_name = turboSettings.sampler_name;
    if (turboSettings.scheduler) this.settings.scheduler = turboSettings.scheduler;
  }

  restorePresetTurboParameterProfile(preset) {
    if (!preset?.turbo?.asset) return;
    const previousKey = this.getPresetTurboPreviousKey(preset);
    // Without a snapshot (turbo was on out of the box) fall back to the preset's base profile.
    const saved = this.settings[previousKey];
    const previous = saved && typeof saved === "object" ? saved : preset.settings;
    if (previous && typeof previous === "object") {
      if (Number.isFinite(Number(previous.steps))) this.settings.steps = Number(previous.steps);
      if (Number.isFinite(Number(previous.minimax_h3_steps))) this.settings.minimax_h3_steps = Number(previous.minimax_h3_steps);
      if (Number.isFinite(Number(previous.cfg))) this.settings.cfg = Number(previous.cfg);
      if (previous.sampler_name) this.settings.sampler_name = previous.sampler_name;
      if (previous.scheduler) this.settings.scheduler = previous.scheduler;
    }
    this.settings[previousKey] = null;
  }

  togglePresetTurbo(presetId) {
    const preset = this.getPresetById(presetId);
    const turbo = preset?.turbo;
    if (!turbo?.asset) return;
    const setting = turbo.setting || "dmd_lora_name";
    const strengthSetting = turbo.strength_setting || "dmd_lora_strength";
    const enableSetting = turbo.enable_setting;
    const enabled = !this.isPresetTurboEnabled(preset);
    this.settings[setting] = enabled ? (turbo.asset.relative_name || this.settings[setting] || "") : "";
    this.settings[strengthSetting] = enabled ? 1 : 0;
    if (enableSetting) this.settings[enableSetting] = enabled;
    if (enabled) {
      this.applyPresetTurboParameterProfile(preset);
    } else {
      this.restorePresetTurboParameterProfile(preset);
    }
    if (enabled && !this.presetAssetStatus(turbo.asset).installed) this.downloadPreset(preset.id, "turbo");
    this.syncPromptControls();
    this.renderModelSelectionControls();
    this.syncSettingsToWidget();
  }

  async downloadPreset(presetId, kind = "assets") {
    try {
      const res = await fetch("/vnccs/unicanvas/presets/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset_id: presetId, kind }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Download failed");
      for (const key of data.queued || []) {
        this.presetDownloads[key] = { status: "queued", message: "Queued", progress: 0 };
      }
      this.renderModelSelectionControls();
      this.startPresetDownloadPolling();
    } catch (err) {
      this.setStatus(`Preset download failed: ${err.message || err}`, true);
    }
  }

  startPresetDownloadPolling() {
    if (this._disposed) return;
    this._presetDownloadRevision = (this._presetDownloadRevision || 0) + 1;
    if (this.presetDownloadTimer) return;
    this.presetDownloadTimer = window.setInterval(() => this.refreshPresetDownloadStatus(), 750);
    this.refreshPresetDownloadStatus();
  }

  async refreshPresetDownloadStatus() {
    if (this._disposed || this._presetStatusRefreshing) return;
    this._presetStatusRefreshing = true;
    const revision = this._presetDownloadRevision;
    try {
      const res = await fetch(`/vnccs/unicanvas/presets/status?t=${Date.now()}`);
      const data = await res.json();
      if (this._disposed || revision !== this._presetDownloadRevision) return;
      if (!res.ok) throw new Error(data.error || "Status failed");
      this.presetDownloads = data || {};
      this._dependencyDialog?.update(this.presetDownloads);
      this.renderModelSelectionControls();
      const active = Object.values(this.presetDownloads).some((item) => ["queued", "downloading"].includes(item?.status));
      if (!active && this.presetDownloadTimer) {
        window.clearInterval(this.presetDownloadTimer);
        this.presetDownloadTimer = null;
        await this._loadAssets();
      }
    } catch (err) {
      if (this._disposed) return;
      this._dependencyDialog?.error(`Status unavailable: ${err.message || err}. Retrying…`);
      this.setStatus(`Preset status failed: ${err.message || err}`, true);
    } finally {
      this._presetStatusRefreshing = false;
    }
  }

  // A linked VNCSS Config overrides the node's model, CLIP, VAE, LoRAs and reference images
  // (nodes/unicanvas/draw.py ignores the node's own values on external draws), so those controls are
  // hidden while the link exists (see .vnccs-uc-config-linked). The family is detected from the config's model.
  // The family a model FILE belongs to. Only the file name counts (a folder such as "qwen/" says
  // nothing about the family) and the most specific pattern wins, so "Qwen-Image-2.1" is not
  // taken for the generic "qwen" edit family.
  detectModuleForModelName(name) {
    const file = String(name || "").split(/[\\/]/).pop().toLowerCase();
    if (!file) return null;
    let best = null, bestLength = 0;
    for (const module of Object.values(UNICANVAS_MODEL_MODULES)) {
      for (const pattern of module.detect || []) {
        if (pattern.length > bestLength && uniCanvasModelDetectMatches(file, pattern)) { best = module; bestLength = pattern.length; }
      }
    }
    return best;
  }

  // A linked config decides the model, so the family (Mode) follows its model file instead of a picker.
  syncConfigFamily() {
    if (!this._isConfigLinked() || this._syncingConfigFamily) return false;
    let resolved;
    try { resolved = resolveConfigDrawSettings(this.node?.graph || app.graph, this.node); } catch (_) { return false; }
    const config = resolved?.settings;
    if (!config) return false;
    const key = getUniCanvasModelLoader(config.model_loader).forcedMode
      || this.detectModuleForModelName(config.ckpt_name || config.diffusion_model_name || config.gguf_model_name)?.key;
    if (!key || key === this.settings.generation_mode) return false;
    this._syncingConfigFamily = true;
    try {
      this.applyInferenceModuleDefaults(key, { preserveModelSelection: true });
      this.syncInferenceControls();
      this.syncPromptControls();
      this.syncSettingsToWidget();
    } finally {
      this._syncingConfigFamily = false;
    }
    return true;
  }

  syncConfigOverride() {
    const linked = this._isConfigLinked();
    if (linked) this.syncConfigFamily();
    this.container.classList.toggle("vnccs-uc-config-linked", linked);
    syncPromptEnhance(this);
    this.container.querySelectorAll("[data-config-override]").forEach((el) => {
      el.inert = linked;
      if (linked) el.setAttribute("aria-disabled", "true");
      else el.removeAttribute("aria-disabled");
    });
    const banner = this.container.querySelector("[data-config-banner]");
    if (!banner) return;
    banner.hidden = !linked;
    if (linked && !banner.childElementCount) {
      const title = document.createElement("strong");
      title.textContent = "VNCSS Config linked";
      const body = document.createElement("span");
      body.textContent = "Model, family, CLIP, VAE, LoRAs and reference images come from the config node. Prompt, steps, sampler, scheduler, CFG and seed still apply.";
      banner.append(title, body);
    }
  }

  _isConfigLinked() {
    const configInput = (this.node?.inputs || []).find((input) => input?.name === "config");
    return !!(configInput && configInput.link != null);
  }

  normalizeGenerationSettings() {
    this.forceSelectedPresetModelSettings();
    for (const [key, options] of Object.entries(QWEN21_CACHE_OPTIONS)) {
      const choices = Object.keys(options);
      if (!choices.includes(this.settings[key])) this.settings[key] = choices[0];
    }
    // Stored scales remain side multipliers; the standalone UI uses VNCCS megapixel steps.
    this.settings.inference_scale = Math.min(3, Math.max(0.5, Number(this.settings.inference_scale) || 1));
    if (this.standalone) this.settings.inference_scale = inferenceScaleFromMegapixels(inferenceScaleMegapixels(this.settings.inference_scale));
    const loader = getUniCanvasModelLoader(this.settings.model_loader);
    this.settings.model_loader = loader.key;
    if (this.settings.model_selection_mode !== "presets") {
      for (const field of loader.fields || []) {
        const values = this.assets[field.asset] || [];
        if (values.length && !values.includes(this.settings[field.setting])) {
          this.settings[field.setting] = values[0];
        }
      }
    }
    // A linked config supplies the model/clip/vae tensors from the graph (model_loader "external"), so
    // the node-local loader must not pin the generation family here: Checkpoint would otherwise
    // overwrite a "MiniMax H3" selection with "sdxl" on every normalize.
    if (loader.forcedMode && !this._isConfigLinked()) this.settings.generation_mode = loader.forcedMode;
    const module = getUniCanvasModelModule(this.settings.generation_mode);
    this.settings.generation_mode = module.key;
    if (module.key === "minimax_h3") {
      // The H3 family owns its own step budget; the backend samples from the generic "steps" key.
      this.settings.steps = Math.max(1, Math.min(60, Math.round(Number(this.settings.minimax_h3_steps) || 20)));
    }
    return { module, loader };
  }

  applyInferenceModuleDefaults(mode, options = {}) {
    const module = getUniCanvasModelModule(mode);
    const preserveModelSelection = Boolean(options.preserveModelSelection);
    const preserved = {};
    for (const key of MODEL_SELECTION_SETTINGS) {
      if (preserveModelSelection || !Object.prototype.hasOwnProperty.call(module.defaults, key) || module.defaults[key] === "") {
        preserved[key] = this.settings[key];
      }
    }
    this.settings = { ...this.settings, ...module.defaults, ...preserved, generation_mode: module.key };
    return module;
  }

  applyGenerationModeDefaults(mode) {
    // Picking a Mode keeps the loader the user chose (a GGUF or diffusion-model file can back
    // any family); only the Checkpoint loader pins its own family, and then Mode is disabled.
    const modelLoader = this.settings.model_loader;
    this.applyInferenceModuleDefaults(mode);
    if (modelLoader) this.settings.model_loader = modelLoader;
    this.recallModelChoice();
    this.syncInferenceControls();
    this.syncPromptControls();
    // Re-gate the Qwen-Image-2.1 settings panel for the new family.
  }

  applyModelLoaderDefaults(loaderType) {
    const loader = getUniCanvasModelLoader(loaderType);
    this.settings = { ...this.settings, ...loader.defaults, model_loader: loader.key };
    for (const field of loader.fields || []) {
      const values = this.assets[field.asset] || [];
      if (values.length && !values.includes(this.settings[field.setting])) {
        this.settings[field.setting] = values[0];
      }
    }
    // Switching the loader never changes the Mode the user picked; only the Checkpoint loader
    // pins its family (and then the Mode list is disabled). With a linked config the family
    // comes from the Mode list, not from the local loader.
    if (loader.forcedMode && !this._isConfigLinked()) this.applyInferenceModuleDefaults(loader.forcedMode);
    this.recallModelChoice();
    this.syncPromptControls();
  }

  getSelectedModelNameForLoader() {
    const loader = getUniCanvasModelLoader(this.settings.model_loader);
    if (loader.key === "checkpoint") return this.settings.ckpt_name || "";
    if (loader.key === "gguf") return this.settings.gguf_model_name || "";
    return this.settings.diffusion_model_name || "";
  }

  autoDetectGenerationModeFromModel() {
    const loader = getUniCanvasModelLoader(this.settings.model_loader);
    if (loader.forcedMode) {
      // Same rule as applyModelLoaderDefaults: a linked config owns the model assets, so a node-local
      // loader with a forced family must not overwrite the mode picked in the Mode list.
      if (!this._isConfigLinked()) this.applyInferenceModuleDefaults(loader.forcedMode);
      return;
    }
    const module = this.detectModuleForModelName(this.getSelectedModelNameForLoader());
    if (!module || module.key === getUniCanvasModelModule(this.settings.generation_mode).key) return;
    // A different family brings its own defaults, but the loader the user picked stays.
    const modelLoader = this.settings.model_loader;
    this.applyInferenceModuleDefaults(module.key, { preserveModelSelection: true });
    if (modelLoader) this.settings.model_loader = modelLoader;
  }

  getModelBase() {
    return getUniCanvasModelModule(this.settings.generation_mode).base;
  }

  getGridSize() {
    return this.getModelBase() === "qwen_image21" ? 32 : 8;
  }

  getOptimalDimension() {
    return 1024;
  }

  getInferenceSize() {
    const originalSize = {
      width: Math.max(64, Math.round(this.bbox.width)),
      height: Math.max(64, Math.round(this.bbox.height)),
    };
    const scale = Math.min(3, Math.max(0.5, Number(this.settings.inference_scale) || 1));
    const targetSide = this.getOptimalDimension() * scale;
    const targetArea = targetSide * targetSide;
    const aspectRatio = originalSize.width / originalSize.height;
    const width = Math.sqrt(targetArea * aspectRatio);
    const height = width / aspectRatio;
    return {
      width: Math.max(64, this.roundToMultiple(width, this.getGridSize())),
      height: Math.max(64, this.roundToMultiple(height, this.getGridSize())),
    };
  }

  syncInferenceControls(source = null) {
    // Both panels (Presets and Custom) carry an inference scale slider; keep them in lockstep.
    const scaleInputs = this.container.querySelectorAll('[data-setting="inference_scale"]');
    if (this.standalone && source) this.settings.inference_scale = inferenceScaleFromMegapixels(source.value);
    let scale = Math.min(3, Math.max(0.5, Number(this.settings.inference_scale) || 1));
    if (this.standalone) scale = inferenceScaleFromMegapixels(inferenceScaleMegapixels(scale));
    this.settings.inference_scale = scale;
    scaleInputs.forEach((scaleInput) => {
      scaleInput.min = this.standalone ? INFERENCE_SCALE_MP_MIN : 0.5;
      scaleInput.max = this.standalone ? INFERENCE_SCALE_MP_MAX : 3;
      scaleInput.step = this.standalone ? INFERENCE_SCALE_MP_STEP : 0.05;
      if (this.standalone || scaleInput !== source) scaleInput.value = this.standalone
        ? inferenceScaleMegapixels(scale).toFixed(1) : this.formatSettingNumber(scale, 3);
    });
    this.updateInferenceSizeLabels();
    this.updateHud();
  }

  // The standalone tab displays the scale itself; the node keeps its size preview.
  updateInferenceSizeLabels(size = this.getInferenceSize()) {
    const text = this.standalone
      ? `${inferenceScaleMegapixels(this.settings.inference_scale).toFixed(1)} MP`
      : `${size.width}×${size.height}`;
    this.container.querySelectorAll("[data-inference-size]").forEach((el) => {
      if (el.textContent !== text) el.textContent = text;
    });
  }

  getDenoiseControlSetting() {
    if (this.getModelBase() === "krea2_edit") return "krea2_likeness";
    if (this.getModelBase() === "z_image") return "fun_controlnet_strength";
    if (this.getModelBase() === "anima") return "anima_lllite_strength";
    return "denoise";
  }

  getDenoiseControlMax() {
    return this.getDenoiseControlSetting() === "krea2_likeness" ? 10 : 1;
  }

  updateDenoiseControlInput(target) {
    if (this.getModelBase() === "qwen_image21") return;
    const key = this.getDenoiseControlSetting();
    this.settings[key] = Math.max(0, Math.min(this.getDenoiseControlMax(), this.parseNumericInput(target, this.settings[key])));
    this.syncDenoiseControls(target);
  }

  syncDenoiseControls(source = null) {
    const qwen = this.getModelBase() === "qwen_image21";
    if (this.denoiseControl) this.denoiseControl.hidden = qwen;
    if (qwen) return;
    const key = this.getDenoiseControlSetting();
    const likeness = key === "krea2_likeness";
    const controlNet = key === "fun_controlnet_strength" || key === "anima_lllite_strength";
    const fallback = likeness ? 4 : controlNet ? 1 : 0.65;
    const max = this.getDenoiseControlMax();
    const value = Math.max(0, Math.min(max, Number(this.settings[key] ?? fallback) || 0));
    this.settings[key] = value;
    const label = this.denoiseControl?.querySelector("[data-denoise-label]");
    if (label) label.textContent = likeness ? "Likeness" : controlNet ? "ControlNet strength" : "Denoise";
    this.denoiseControl?.querySelectorAll('[data-setting="denoise"]').forEach((el) => {
      if (!(el instanceof HTMLInputElement)) return;
      el.min = "0";
      el.max = String(max);
      el.step = likeness ? "0.1" : "0.01";
      el.disabled = false;
      el.setAttribute("aria-label", label?.textContent || "Denoise");
      el.title = likeness
        ? "Reference likeness: 1 = baseline, 4 = recommended. Higher values preserve appearance more strongly; lower values allow larger edits."
        : label?.textContent || "Denoise";
      if (el !== source) el.value = this.formatSettingNumber(value, 2);
    });
  }

  _escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }

  resize() {
    this.updateMainUIScale();
    const size = this.getStageViewportSize();
    const dpr = window.devicePixelRatio || 1;
    const nextWidth = Math.max(1, Math.floor(size.width * dpr));
    const nextHeight = Math.max(1, Math.floor(size.height * dpr));
    let changed = this.canvas.width !== nextWidth || this.canvas.height !== nextHeight;
    if (this.canvas.width !== nextWidth) this.canvas.width = nextWidth;
    if (this.canvas.height !== nextHeight) this.canvas.height = nextHeight;
    if (this.previewCanvas) {
      changed ||= this.previewCanvas.width !== nextWidth || this.previewCanvas.height !== nextHeight;
      if (this.previewCanvas.width !== nextWidth) this.previewCanvas.width = nextWidth;
      if (this.previewCanvas.height !== nextHeight) this.previewCanvas.height = nextHeight;
      this.previewCanvas.style.width = "100%";
      this.previewCanvas.style.height = "100%";
    }
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    if (!this.didInitialCenter && size.width > 0 && size.height > 0) {
      this.fitInitialView();
      changed = true;
    }
    if (changed) this.requestRender();
  }

  requestRender() {
    if (this._disposed) return;
    if (this.renderQueued) return;
    this.renderQueued = true;
    window.requestAnimationFrame(() => {
      this.renderQueued = false;
      if (this._disposed) return;
      this.render();
    });
  }

  clearToolPreviewOverlay() {
    if (!this.previewCanvas) return;
    if (this.standalone && this.poseEditor?.visible) {
      this.updateToolPreviewOverlay();
      return;
    }
    const ctx = this.previewCanvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.previewCanvas.width / dpr, this.previewCanvas.height / dpr);
  }

  updateToolPreviewOverlay() {
    if (!this.previewCanvas) return;
    const ctx = this.previewCanvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = this.previewCanvas.width / dpr;
    const h = this.previewCanvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // Keep the generation frame above the embedded 3D viewport, including its wall.
    if (this.standalone && this.poseEditor?.visible) {
      ctx.save();
      ctx.translate(this.view.x, this.view.y);
      ctx.scale(this.view.scale, this.view.scale);
      this.drawBbox(ctx);
      ctx.restore();
    }
    if (this.tool === "sam" || this.sam.maskCanvas) {
      ctx.save();
      ctx.translate(this.view.x, this.view.y);
      ctx.scale(this.view.scale, this.view.scale);
      this.drawSamPreview(ctx);
      ctx.restore();
    }
    if (!this.hoverPoint || this.hoverPointerType !== "mouse" || !["brush", "eraser", "mask"].includes(this.tool)) return;
    ctx.save();
    ctx.translate(this.view.x, this.view.y);
    ctx.scale(this.view.scale, this.view.scale);
    this.drawToolPreview(ctx);
    ctx.restore();
  }

  drawSamPreview(ctx) {
    if (this.sam.maskCanvas && this.sam.crop) {
      const maskCanvas = this.getSamMaskCanvasForCurrentMode();
      ctx.save();
      ctx.translate(this.origin.x + this.sam.crop.x, this.origin.y + this.sam.crop.y);
      const preview = this.getSamMaskPreview(maskCanvas);
      ctx.drawImage(preview.canvas, 0, 0);
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 4 / this.view.scale;
      ctx.stroke(preview.outline);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2 / this.view.scale;
      ctx.stroke(preview.outline);
      ctx.restore();
    }
    const radius = Math.max(4, 7 / Math.max(this.view.scale, 0.001));
    for (const point of this.sam.points) {
      ctx.save();
      ctx.fillStyle = point.label > 0 ? "rgba(0,214,143,.95)" : "rgba(255,71,87,.95)";
      ctx.strokeStyle = "rgba(8,8,12,.95)";
      ctx.lineWidth = Math.max(1.5, 2 / Math.max(this.view.scale, 0.001));
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  getSamMaskPreview(maskCanvas) {
    if (this._samMaskPreview?.source === this.sam.maskCanvas && this._samMaskPreview.invert === this.sam.invert) return this._samMaskPreview;
    const canvas = document.createElement("canvas");
    canvas.width = maskCanvas.width;
    canvas.height = maskCanvas.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(maskCanvas, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const outline = new Path2D();
    const inside = (x, y) => x >= 0 && y >= 0 && x < canvas.width && y < canvas.height && data[(y * canvas.width + x) * 4 + 3] >= 128;
    // Cache the exact alpha boundary once; both strokes keep their screen width at any zoom.
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) { outline.moveTo(x, y); outline.lineTo(x + 1, y); }
      if (!inside(x + 1, y)) { outline.moveTo(x + 1, y); outline.lineTo(x + 1, y + 1); }
      if (!inside(x, y + 1)) { outline.moveTo(x + 1, y + 1); outline.lineTo(x, y + 1); }
      if (!inside(x - 1, y)) { outline.moveTo(x, y + 1); outline.lineTo(x, y); }
    }
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = MASK_OVERLAY_COLOR;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    this._samMaskPreview = { source: this.sam.maskCanvas, invert: this.sam.invert, canvas, outline };
    return this._samMaskPreview;
  }

  getSamMaskCanvasForCurrentMode() {
    if (!this.sam.maskCanvas || !this.sam.invert) return this.sam.maskCanvas;
    if (!this._samInvertScratch) this._samInvertScratch = document.createElement("canvas");
    const scratch = this._samInvertScratch;
    if (scratch.width !== this.sam.maskCanvas.width) scratch.width = this.sam.maskCanvas.width;
    if (scratch.height !== this.sam.maskCanvas.height) scratch.height = this.sam.maskCanvas.height;
    const ctx = scratch.getContext("2d");
    ctx.clearRect(0, 0, scratch.width, scratch.height);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, scratch.width, scratch.height);
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(this.sam.maskCanvas, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    return scratch;
  }

  updateHud() {
    if (!this.hud) return;
    if (!this.hudChips) this.initHud();
    const inferenceSize = this.getInferenceSize();
    this.updateInferenceSizeLabels(inferenceSize);
    this.updateZoomResetButton();
    const { tool, zoom, inference, dimensions } = this.hudChips;
    const labels = [[tool, this.tool], [zoom, `${Math.round(this.view.scale * 100)}%`],
      [inference, `infer ${inferenceSize.width}×${inferenceSize.height}`]];
    for (const [label, text] of labels) {
      if (label.textContent !== text) label.textContent = text;
    }
    const disabled = !this.canEditBboxSize();
    for (const input of dimensions) {
      const text = String(this.bbox[input.dataset.bboxDimension]);
      if (input.previousElementSibling.textContent !== text) input.previousElementSibling.textContent = text;
      if (this.bboxSizeEdit?.input !== input && input.value !== text) input.value = text;
      if (input.disabled !== disabled) input.disabled = disabled;
    }
  }

  initHud() {
    const axis = (key) => `<span class="vnccs-uc-bbox-axis"><span aria-hidden="true"></span><input type="text" inputmode="numeric" spellcheck="false" data-bbox-dimension="${key}" aria-label="Generation box ${key}" title="Generation box ${key} in pixels"></span>`;
    this.hud.innerHTML = `<span class="vnccs-uc-chip"></span><span class="vnccs-uc-chip"></span><span class="vnccs-uc-chip vnccs-uc-bbox-size">${axis("width")}×${axis("height")}</span><span class="vnccs-uc-chip"></span>`;
    const [tool, zoom, size, inference] = this.hud.children;
    const dimensions = size.querySelectorAll("[data-bbox-dimension]");
    this.hudChips = { tool, zoom, inference, dimensions };
    size.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !this.canEditBboxSize()) return;
      let input = event.target.closest(".vnccs-uc-bbox-axis")?.querySelector("input");
      if (!input) {
        const [width, height] = dimensions;
        const split = (width.getBoundingClientRect().right + height.getBoundingClientRect().left) / 2;
        input = event.clientX < split ? width : height;
      }
      if (input === event.target && input === input.ownerDocument.activeElement) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
    });
    for (const input of dimensions) {
      input.addEventListener("focus", () => {
        if (!this.canEditBboxSize()) return;
        this.bboxSizeEdit = { input, before: { ...this.bbox }, revision: this._documentRevision };
        input.select();
      });
      input.addEventListener("input", () => this.previewBboxSize(input));
      input.addEventListener("blur", () => this.finishBboxSizeEdit(input));
      input.addEventListener("keydown", (event) => {
        event.stopPropagation();
        this.handleBboxSizeKey(event);
      });
    }
  }

  handleBboxSizeKey(event) {
    if (event.key !== "Escape" || this.bboxSizeEdit?.input !== event.target) return;
    event.preventDefault();
    this.finishBboxSizeEdit(event.target, true);
    event.target.blur();
  }

  canEditBboxSize() {
    return !this._disposed && !this._isRestoring && !this.editingBlocked && !this.isPointerDown && !this.panorama
      && !this.transformDraft && !this.isStagingActive();
  }

  previewBboxSize(input) {
    const edit = this.bboxSizeEdit;
    if (edit?.input !== input || edit.revision !== this._documentRevision || !this.canEditBboxSize()) return;
    const axis = input.dataset.bboxDimension;
    const raw = input.value.trim();
    const pixels = Number(raw);
    const next = { ...this.bbox, [axis]: pixels };
    const valid = /^\d+$/.test(raw) && Number.isSafeInteger(pixels) && pixels >= 64 && next.width * next.height <= 4096 ** 2;
    if (!valid || pixels === this.bbox[axis]) return;
    this.bbox = next;
    this.syncInferenceControls();
    this.requestRender();
  }

  finishBboxSizeEdit(input, cancel = false) {
    const edit = this.bboxSizeEdit;
    if (edit?.input !== input) return;
    this.bboxSizeEdit = null;
    if (this._disposed || this._isRestoring || edit.revision !== this._documentRevision) return;
    const axis = input.dataset.bboxDimension;
    if (this.bbox[axis] !== edit.before[axis]) {
      if (cancel) {
        this.bbox = edit.before;
        this.syncInferenceControls();
        this.requestRender();
      } else {
        this.pushHistoryEntry({ kind: "bbox", before: edit.before, after: { ...this.bbox } });
        this.flushSettingsToWidget();
      }
    }
    this.updateHud();
    this.updateHistoryButtons();
  }

  getStageViewportSize() {
    const width = this.stageWrap?.clientWidth || this.canvas?.clientWidth || 0;
    const height = this.stageWrap?.clientHeight || this.canvas?.clientHeight || 0;
    if (width > 0 && height > 0) return { width, height };
    const rect = this.stageWrap?.getBoundingClientRect?.();
    return {
      width: Math.max(0, rect?.width || 0),
      height: Math.max(0, rect?.height || 0),
    };
  }

  fitInitialView() {
    const size = this.getStageViewportSize();
    if (!size.width || !size.height) return false;
    this.centerBbox(true);
    this.didInitialCenter = true;
    return true;
  }

  updateMainUIScale() {
    if (!this.container) return;
    const width = this.container.clientWidth || this.node?.size?.[0] || 1040;
    const height = this.container.clientHeight || this.node?.size?.[1] || 720;
    const scale = this.standalone
      ? Math.max(0.75, Math.min(1, width / 1440, height / 900))
      : Math.max(0.35, Math.min(2.5, Math.min(width / UNICANVAS_LAYOUT_BASE_WIDTH, height / UNICANVAS_LAYOUT_BASE_HEIGHT)));
    const next = scale.toFixed(3);
    if (this.container.style.getPropertyValue("--vnccs-uc-ui-scale") !== next) {
      this.container.style.setProperty("--vnccs-uc-ui-scale", next);
    }
    if (this.standalone && this.tools) {
      const stageHeight = this.stageWrap?.clientHeight || height;
      this.tools.classList.toggle("vnccs-uc-tools-compact", stageHeight < 400);
      // Measure the full toolbar before fitting it, so every tool stays accessible without scrolling.
      const toolScale = Math.min(scale, Math.max(0.1, (stageHeight - 16) / (this.tools.scrollHeight + 2)));
      const toolNext = (Math.floor(toolScale * 1000) / 1000).toFixed(3);
      if (this.container.style.getPropertyValue("--vnccs-uc-toolbar-scale") !== toolNext) {
        this.container.style.setProperty("--vnccs-uc-toolbar-scale", toolNext);
      }
    }
  }

  canvasPointFromEvent(e) {
    const rect = this.canvas.getBoundingClientRect();
    const size = this.getStageViewportSize();
    const visualWidth = Math.max(rect.width || size.width || 1, 1);
    const visualHeight = Math.max(rect.height || size.height || 1, 1);
    return {
      x: (e.clientX - rect.left) * (size.width / visualWidth),
      y: (e.clientY - rect.top) * (size.height / visualHeight),
    };
  }

  worldFromCanvasPoint(point) {
    return {
      x: (point.x - this.view.x) / this.view.scale,
      y: (point.y - this.view.y) / this.view.scale,
    };
  }

  worldFromEvent(e) {
    return this.worldFromCanvasPoint(this.canvasPointFromEvent(e));
  }

  onPointerHover(e) {
    if (this._disposed || this._isRestoring || this._canvasOperation || (this.isPointerDown && this.editingBlocked && !["pan", "zoom-drag"].includes(this.pointerMode))) return;
    this.hoverPointerType = e.pointerType || "mouse";
    this.hoverPoint = this.worldFromEvent(e);
    this.updateContextCursor(this.hoverPoint);
    this.updateToolPreviewOverlay();
  }

  onPointerLeave(e) {
    if (this._disposed || this._isRestoring || this._canvasOperation) return;
    if (this.isPointerDown) return;
    this.hoverPointerType = e.pointerType || "mouse";
    this.hoverPoint = null;
    this.updateContextCursor(null);
    this.clearToolPreviewOverlay();
  }

  onPointerDown(e) {
    if (this.isPointerDown) return;
    const navigation = e.button === 1 || (e.button === 0 && (this.tool === "pan" || (this.tool === "move" && e.altKey)));
    if (this._isRestoring || this._disposed || this._canvasOperation || (this.editingBlocked && !navigation)) return;
    this.bboxSizeEdit?.input.blur();
    if (this.panorama && !this.editingBlocked) {
      if (this.panoramaOrbit?.gesture) this.panoramaOrbit.finish();
      this.panorama.flushCamera();
      if (e.button === 0 && this.tool === "panorama") {
        if (!this.panorama.beginCamera()) return;
        e.preventDefault(); e.stopPropagation(); this.canvas.setPointerCapture?.(e.pointerId);
        this.isPointerDown = true; this.pointerMode = "panorama";
        this.dragStart = { pointerId: e.pointerId, screen: this.canvasPointFromEvent(e), camera: { ...this.panorama.settings } };
        this.lastPoint = this.worldFromEvent(e);
        this.updateHistoryButtons();
        return;
      }
      if (this.tool === "bbox") return;
    }
    if (this.activeLayer?.type === "pose" && e.button === 0 && !["pose", "bbox", "pan", "move", "sam"].includes(this.tool)) {
      this.setStatus("Use Pose Studio to edit this live layer, or select a raster layer for pixel tools.", true);
      return;
    }
    if (this.tool === "pose" && e.button === 0) return;
    if (![0, 1].includes(e.button) && !(this.tool === "sam" && e.button === 2)) return;
    e.preventDefault();
    e.stopPropagation();
    this.canvas.setPointerCapture?.(e.pointerId);
    this.isPointerDown = true;
    const screen = this.canvasPointFromEvent(e);
    const point = this.worldFromCanvasPoint(screen);
    this.hoverPointerType = e.pointerType || "mouse";
    this.hoverPoint = point;
    this.clearToolPreviewOverlay();
    this.lastPoint = point;
    this.dragStart = { pointerId: e.pointerId, point, screen, view: { ...this.view }, bbox: { ...this.bbox } };
    this.pointerMode = navigation ? "pan" : this.tool;
    if (e.button === 1 && (e.ctrlKey || e.metaKey)) {
      this.pointerMode = "zoom-drag";
      this.zoomDragStart = {
        pointerId: e.pointerId,
        clientY: e.clientY,
        scale: this.view.scale,
        center: screen,
      };
    }
    if (this.transformDraft && !["pan", "zoom-drag", "resize"].includes(this.pointerMode)) {
      this.pointerMode = "idle";
      this.setStatus("Apply or cancel the active transform first", true);
      this.render();
      return;
    }
    if (this.pointerMode === "bbox") {
      if (this.isStagingActive()) {
        this.pointerMode = "idle";
        this.setStatus(this.drawInProgress ? "Wait for GENERATE to finish before moving bbox" : "Accept or discard the staged result before moving bbox", true);
        this.render();
        return;
      }
      const bboxHandle = this.hitBboxHandle(point);
      if (bboxHandle) {
        this.pointerMode = "bbox-resize";
        this.dragStart.bboxHandle = bboxHandle;
      } else if (this.isPointInBbox(point)) {
        this.pointerMode = "bbox-move";
      } else {
        this.pointerMode = "idle";
      }
    } else if (this.pointerMode === "rect") {
      if (this.activeLayer) {
        this.dragStart.layerId = this.activeLayer.id;
        this.dragStart.layerBefore = this.createLayerPixelSnapshot(this.activeLayer);
      }
      this.shapeComposite = e.ctrlKey || e.metaKey ? "destination-out" : "source-over";
      this.shapeDraft = this.getRectToolRect(point, point, e);
    } else if (this.pointerMode === "lasso") {
      const layer = this.getOrCreateMaskLayer();
      if (layer) {
        this.dragStart.layerId = layer.id;
        this.dragStart.layerBefore = this.createLayerPixelSnapshot(layer);
      }
      this.shapeComposite = e.ctrlKey || e.metaKey ? "destination-out" : "source-over";
      this.lassoPoints = [point];
    } else if (this.pointerMode === "move" && !e.altKey && this.activeLayer && !this.activeLayer.locked) {
      this.pointerMode = "layer-move";
      Object.assign(this.dragStart, this.captureLayerMove(this.activeLayer));
    } else if (this.pointerMode === "resize") {
      if (!this.startTransformGesture(point, e)) this.pointerMode = "idle";
    } else if (this.pointerMode === "sam") {
      this.addSamPoint(point, e);
      this.isPointerDown = false;
      this.pointerMode = null;
      this.dragStart = null;
      this.lastPoint = null;
      this.updateToolPreviewOverlay();
      this.renderSamPanel();
      return;
    }
    if (["brush", "eraser", "mask"].includes(this.pointerMode)) {
      if (!this.ensureVisibleWorldBounds(Math.max(128, this.brushSize * 2))) {
        this.pointerMode = "idle";
        this.isPointerDown = false;
        return;
      }
      const layer = this.pointerMode === "mask" ? this.getOrCreateMaskLayer() : this.activeLayer;
      if (layer) {
        this.dragStart.layerId = layer.id;
        this.dragStart.layerBefore = this.createLayerPixelSnapshot(layer);
      }
      this.cancelDeferredCanvasCommit();
      const lastToolPoint = this.lastDrawPointByTool[this.pointerMode];
      if (e.shiftKey && lastToolPoint) {
        this.drawStroke(lastToolPoint, point);
      } else {
        this.drawStroke(point, point);
      }
      this.requestRender();
    }
    this.updateHistoryButtons();
  }

  onPointerMove(e) {
    if (this._disposed || this._isRestoring) return;
    if (this.isPointerDown && e.pointerId !== this.dragStart?.pointerId) return;
    if (this._canvasOperation || (this.isPointerDown && this.editingBlocked && !["pan", "zoom-drag"].includes(this.pointerMode))) return;
    if (this.panorama && this.isPointerDown && this.pointerMode === "panorama") {
      e.preventDefault(); e.stopPropagation();
      const point = this.canvasPointFromEvent(e), start = this.dragStart;
      const factor = start.camera.fov / (this.bbox.width * this.view.scale);
      const view = { yaw: start.camera.yaw - (point.x - start.screen.x) * factor, pitch: start.camera.pitch + (point.y - start.screen.y) * factor };
      this.panorama.setCamera(e.altKey ? view : snapAxisAngles(view, ["yaw", "pitch"]));
      return;
    }
    // Moves over the open pose editor (joint and torso drags, hover) belong to Pose Studio. The
    // stage hover under it is irrelevant there, and this window listener would otherwise read the
    // stage layout and clear the tool overlay on every drag event.
    if (!this.isPointerDown && this.poseEditor?.visible && this.poseEditor.studio?.container?.contains?.(e.target)) return;
    const screen = this.canvasPointFromEvent(e);
    const point = this.worldFromCanvasPoint(screen);
    this.hoverPointerType = e.pointerType || "mouse";
    this.hoverPoint = point;
    this.updateContextCursor(point);
    if (this.editingBlocked && !["pan", "zoom-drag"].includes(this.pointerMode)) {
      this.updateToolPreviewOverlay();
      return;
    }
    if (!this.isPointerDown || !this.lastPoint) {
      this.updateToolPreviewOverlay();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (this.pointerMode === "pan" || (this.pointerMode === "move" && e.altKey)) {
      this.view.x = this.dragStart.view.x + (screen.x - this.dragStart.screen.x);
      this.view.y = this.dragStart.view.y + (screen.y - this.dragStart.screen.y);
    } else if (this.pointerMode === "zoom-drag" && this.zoomDragStart?.pointerId === e.pointerId) {
      const deltaY = e.clientY - this.zoomDragStart.clientY;
      const scaleFactor = 2 ** (-deltaY / ZOOM_DRAG_PIXELS_PER_DOUBLING);
      this.setStageScale(this.zoomDragStart.scale * scaleFactor, this.zoomDragStart.center);
    } else if (this.pointerMode === "bbox-move") {
      if (this.isStagingActive()) return;
      const grid = this.bboxGridStep(e);
      this.bbox.x = this.roundToMultiple(this.dragStart.bbox.x + point.x - this.dragStart.point.x, grid);
      this.bbox.y = this.roundToMultiple(this.dragStart.bbox.y + point.y - this.dragStart.point.y, grid);
    } else if (this.pointerMode === "bbox-resize") {
      if (this.isStagingActive()) return;
      this.resizeBbox(point, e);
    } else if (this.pointerMode === "rect") {
      this.shapeDraft = this.getRectToolRect(this.dragStart.point, point, e);
    } else if (this.pointerMode === "lasso") {
      this.appendLassoPoint(point);
    } else if (this.pointerMode === "layer-move") {
      this.updateLayerMovePreview(point);
    } else if (this.pointerMode === "layer-transform") {
      this.updateTransformDraft(point, e);
    } else if (["brush", "eraser", "mask"].includes(this.pointerMode)) {
      this.drawStroke(this.lastPoint, point);
    }
    this.lastPoint = point;
    this.requestRender();
  }

  onPointerUp(e) {
    if (this._disposed || this._isRestoring) return;
    if (this._canvasOperation || (this.editingBlocked && !["pan", "zoom-drag"].includes(this.pointerMode))) return;
    if (!this.isPointerDown || (e && e.pointerId !== this.dragStart?.pointerId)) return;
    if (this.panorama && this.pointerMode === "panorama") {
      e?.preventDefault?.(); e?.stopPropagation?.();
      this.isPointerDown = false; this.pointerMode = null; this.lastPoint = null; this.dragStart = null;
      this.panorama.endCamera(); this.updateHistoryButtons(); return;
    }
    e?.preventDefault?.();
    e?.stopPropagation?.();
    const finishedMode = this.pointerMode;
    const finishedDragStart = this.dragStart;
    if (["bbox-move", "bbox-resize"].includes(finishedMode) && finishedDragStart?.bbox
        && ["x", "y", "width", "height"].some(key => this.bbox[key] !== finishedDragStart.bbox[key])) {
      this.pushHistoryEntry({ kind: "bbox", before: { ...finishedDragStart.bbox }, after: { ...this.bbox } });
    }
    if (this.pointerMode === "rect" && this.shapeDraft) {
      this.commitRectShape();
    }
    if (this.pointerMode === "lasso" && this.lassoPoints.length > 2) {
      this.commitLassoShape();
    }
    if (this.pointerMode === "layer-move" && this.dragStart) {
      this.moveActiveLayerPixels(this.dragStart.previewDx || 0, this.dragStart.previewDy || 0, true);
    }
    this.isPointerDown = false;
    this.pointerMode = null;
    this.lastPoint = null;
    this.dragStart = null;
    this.zoomDragStart = null;
    this.shapeDraft = null;
    this.lassoPoints = [];
    if (finishedMode === "bbox-resize") this.syncInferenceControls();
    this.requestRender();
    this.updateContextCursor(this.hoverPoint);
    this.updateToolPreviewOverlay();
    let committedLayerId = finishedDragStart?.layerId || null;
    if (["rect", "lasso", "brush", "eraser", "mask", "layer-move"].includes(finishedMode) && finishedDragStart?.layerBefore) {
      const changedLayerId = finishedDragStart.layerId || this.activeLayer?.id;
      const changedLayer = this.layers.find((layer) => layer.id === changedLayerId);
      if (changedLayer) {
        committedLayerId = changedLayer.id;
        this.pushHistoryEntry({
          kind: "layerPixels",
          layerId: changedLayerId,
          before: finishedDragStart.layerBefore,
          after: this.createLayerPixelSnapshot(changedLayer),
        });
      }
    }
    if (["brush", "eraser", "mask"].includes(finishedMode)) {
      this.scheduleDeferredCanvasCommit(committedLayerId);
    } else if (["rect", "lasso", "layer-move"].includes(finishedMode)) {
      this.refreshLayerRow(committedLayerId);
      this.syncLightStateToWidget();
      this.scheduleFullSync();
    } else if (finishedMode === "layer-transform") {
      this.renderToolSettings();
      this.syncLightStateToWidget();
    } else if (["bbox-move", "bbox-resize"].includes(finishedMode)) {
      this.syncSettingsToWidget();
    } else if (!["pan", "zoom-drag"].includes(finishedMode)) {
      this.syncSettingsToWidget();
    }
    this.updateHistoryButtons();
  }

  scheduleDeferredCanvasCommit(layerId = null) {
    window.clearTimeout(this.deferredCanvasCommitTimer);
    this.deferredCanvasCommitTimer = window.setTimeout(() => {
      this.deferredCanvasCommitTimer = null;
      this.refreshLayerRow(layerId);
      this.syncLightStateToWidget();
      this.scheduleFullSync();
    }, 80);
  }

  cancelDeferredCanvasCommit() {
    if (this.deferredCanvasCommitTimer === null) return;
    window.clearTimeout(this.deferredCanvasCommitTimer);
    this.deferredCanvasCommitTimer = null;
  }

  isPointInBbox(point) {
    return point.x >= this.bbox.x && point.x <= this.bbox.x + this.bbox.width
      && point.y >= this.bbox.y && point.y <= this.bbox.y + this.bbox.height;
  }

  rectFromPoints(a, b, minSize = 1) {
    const width = Math.max(minSize, Math.abs(b.x - a.x));
    const height = Math.max(minSize, Math.abs(b.y - a.y));
    return {
      x: Math.round(Math.min(a.x, b.x)),
      y: Math.round(Math.min(a.y, b.y)),
      width: Math.round(width),
      height: Math.round(height),
    };
  }

  getRectToolRect(start, current, event) {
    const keepAspect = event.shiftKey || ["square", "circle"].includes(this.shapeType);
    if (event.altKey) {
      const dx = Math.abs(current.x - start.x);
      const dy = Math.abs(current.y - start.y);
      const size = keepAspect ? Math.max(dx, dy) : null;
      const width = Math.max(1, (size ?? dx) * 2);
      const height = Math.max(1, (size ?? dy) * 2);
      return {
        x: Math.round(start.x - width / 2),
        y: Math.round(start.y - height / 2),
        width: Math.round(width),
        height: Math.round(height),
      };
    }
    if (!keepAspect) return this.rectFromPoints(start, current, 1);
    const dx = current.x - start.x;
    const dy = current.y - start.y;
    const size = Math.max(1, Math.max(Math.abs(dx), Math.abs(dy)));
    return {
      x: Math.round(dx < 0 ? start.x - size : start.x),
      y: Math.round(dy < 0 ? start.y - size : start.y),
      width: Math.round(size),
      height: Math.round(size),
    };
  }

  shapePath(ctx, rect) {
    ctx.beginPath();
    if (this.shapeType === "circle") {
      ctx.ellipse(rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width / 2, rect.height / 2, 0, 0, Math.PI * 2);
    } else if (this.shapeType === "triangle") {
      ctx.moveTo(rect.x + rect.width / 2, rect.y);
      ctx.lineTo(rect.x + rect.width, rect.y + rect.height);
      ctx.lineTo(rect.x, rect.y + rect.height);
      ctx.closePath();
    } else {
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
    }
  }

  commitRectShape() {
    const layer = this.activeLayer;
    const rect = this.shapeDraft;
    if (!layer || layer.locked || !rect || rect.width <= 0 || rect.height <= 0) return;
    if (!this.ensureWorldBounds(rect.x + rect.width, rect.y + rect.height, 128)) return;
    if (!this.ensureWorldBounds(rect.x, rect.y, 128)) return;
    if (this.materializeRasterLayerForEditing(layer) === false) return;
    const ctx = layer.canvas.getContext("2d");
    ctx.save();
    ctx.globalAlpha = this.opacity;
    ctx.globalCompositeOperation = this.shapeComposite;
    ctx.fillStyle = layer.type === "mask" ? "#fff" : this.fg;
    ctx.translate(-this.origin.x, -this.origin.y);
    this.shapePath(ctx, rect);
    ctx.fill();
    ctx.restore();
    this.invalidateLayerCaches(layer);
  }

  appendLassoPoint(point) {
    const last = this.lassoPoints[this.lassoPoints.length - 1];
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < Math.max(1, 2 / this.view.scale)) return;
    this.lassoPoints.push(point);
  }

  commitLassoShape() {
    const layer = this.getOrCreateMaskLayer();
    if (!layer || layer.locked || this.lassoPoints.length < 3) return;
    const bounds = this.lassoPoints.reduce((acc, p) => ({
      minX: Math.min(acc.minX, p.x),
      minY: Math.min(acc.minY, p.y),
      maxX: Math.max(acc.maxX, p.x),
      maxY: Math.max(acc.maxY, p.y),
    }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    if (!this.ensureWorldBounds(bounds.maxX, bounds.maxY, 128)) return;
    if (!this.ensureWorldBounds(bounds.minX, bounds.minY, 128)) return;
    const ctx = layer.canvas.getContext("2d");
    ctx.save();
    ctx.globalAlpha = this.opacity;
    ctx.globalCompositeOperation = this.shapeComposite;
    ctx.fillStyle = layer.type === "mask" ? "#fff" : this.fg;
    ctx.beginPath();
    this.lassoPoints.forEach((p, index) => {
      const x = p.x - this.origin.x;
      const y = p.y - this.origin.y;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    this.invalidateLayerCaches(layer);
  }

  cloneCanvas(canvas) {
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    this.configureImageContext(copy.getContext("2d")).drawImage(canvas, 0, 0);
    return copy;
  }

  cloneCanvasCrop(canvas, crop) {
    const copy = document.createElement("canvas");
    copy.width = Math.max(1, Math.round(crop?.width || 1));
    copy.height = Math.max(1, Math.round(crop?.height || 1));
    if (crop && crop.width > 0 && crop.height > 0) {
      this.configureImageContext(copy.getContext("2d")).drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    }
    return copy;
  }

  expandCanvasCrop(crop, canvas, padding = 0) {
    if (!crop || !canvas) return null;
    return this.clampCanvasBounds({
      x: crop.x - padding,
      y: crop.y - padding,
      width: crop.width + padding * 2,
      height: crop.height + padding * 2,
    }, canvas);
  }

  addSamPoint(point, event) {
    if (this.editingBlocked || this.sam.busy) return;
    const layer = this.activeLayer;
    if (!layer || layer.type !== "raster") {
      this.setSamStatus("Select a raster layer in Layers to place SAM points.", true);
      return;
    }
    if (layer.locked) {
      this.setSamStatus("Layer is locked", true);
      return;
    }
    const bounds = this.getLayerWorldBounds(layer);
    if (!bounds || point.x < bounds.x || point.y < bounds.y || point.x > bounds.x + bounds.width || point.y > bounds.y + bounds.height) {
      this.setSamStatus("Click inside selected layer", true);
      return;
    }
    const label = this.sam.mode === "subtract" || event.button === 2 || event.altKey || event.ctrlKey || event.metaKey ? 0 : 1;
    this.sam.points.push({ x: point.x, y: point.y, label });
    this.sam.redoPoints = [];
    this.clearSamMask(false);
    this.setSamStatus(label > 0 ? "Green keep point added. Segment to preview the mask." : "Red remove point added. Segment to preview the mask.");
    this.requestRender();
  }

  setSamStatus(text, isError = false) {
    this.sam.status = text;
    this.sam.error = isError;
    this.renderSamPanel();
  }

  clearSamMask(update = true) {
    this.sam.requestRevision = (this.sam.requestRevision || 0) + 1;
    this.sam.layerState = null;
    this.sam.redoMask = null;
    this._samMaskPreview = null;
    this.sam.maskCanvas = null;
    this.sam.crop = null;
    this.sam.layerId = null;
    if (update) {
      this.renderSamPanel();
      this.updateToolPreviewOverlay();
    }
  }

  clearSamPrompt() {
    this.sam.points = [];
    this.sam.redoPoints = [];
    this.clearSamMask(false);
    this.sam.status = "SAM cleared";
    this.sam.error = false;
    this.renderSamPanel();
    this.requestRender();
    this.setStatus("SAM cleared");
  }

  async segmentSamMask() {
    if (this.editingBlocked || this.sam.busy) return;
    const layer = this.activeLayer;
    if (!layer || layer.type !== "raster") {
      this.setSamStatus("Select a raster layer", true);
      return;
    }
    if (layer.locked) {
      this.setSamStatus("Layer is locked", true);
      return;
    }
    if (!this.sam.points.length) {
      this.setSamStatus("Add foreground point", true);
      return;
    }
    const nativeSource = layer.hiresCanvas && layer.hiresRect ? layer.hiresCanvas : null;
    const worldRect = nativeSource ? this.getLayerWorldBounds(layer) : null;
    const crop = worldRect ? { ...worldRect, x: worldRect.x - this.origin.x, y: worldRect.y - this.origin.y }
      : this.expandCanvasCrop(this.getLayerAlphaBounds(layer), layer.canvas, 24);
    if (!crop) {
      this.setSamStatus("Layer is empty", true);
      return;
    }
    const source = nativeSource || this.cloneCanvasCrop(layer.canvas, crop);
    const points = this.sam.points
      .filter((point) => point.x >= this.origin.x + crop.x && point.y >= this.origin.y + crop.y && point.x <= this.origin.x + crop.x + crop.width && point.y <= this.origin.y + crop.y + crop.height)
      .map((point) => ({
        x: (point.x - this.origin.x - crop.x) * (nativeSource ? source.width / crop.width : 1),
        y: (point.y - this.origin.y - crop.y) * (nativeSource ? source.height / crop.height : 1),
        label: point.label > 0 ? 1 : 0,
      }));
    if (!points.length) {
      this.setSamStatus("SAM points are outside crop", true);
      return;
    }
    this.clearSamMask(false);
    const requestRevision = this.sam.requestRevision;
    const layerState = this.captureLayerEditState(layer);
    this.sam.busy = true;
    this.sam.error = false;
    this.sam.status = "Segmenting...";
    this.renderSamPanel();
    this.setStatus("SAM segmenting...");
    // A seconds counter keeps it visibly alive; the first run of a model loads (or downloads) it.
    const started = performance.now();
    const ticker = setInterval(() => {
      if (requestRevision !== this.sam.requestRevision || this._disposed) return;
      const seconds = Math.round((performance.now() - started) / 1000);
      this.sam.status = seconds >= 5
        ? `Segmenting... ${seconds}s (first use loads the model${this.sam.model === "sam3" ? ", SAM 3 downloads ~3.4 GB" : ""})`
        : "Segmenting...";
      this.renderSamPanel();
    }, 1000);
    try {
      const res = await fetch("/vnccs/unicanvas/segment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.sam.model,
          image: source.toDataURL("image/png"),
          points,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      const img = await this.loadImage(data.mask);
      if (requestRevision !== this.sam.requestRevision || !this.isLayerEditStateCurrent(layerState)) {
        this.sam.status = "SAM input changed; segment again";
        return;
      }
      const maskCanvas = document.createElement("canvas");
      maskCanvas.width = crop.width;
      maskCanvas.height = crop.height;
      this.configureImageContext(maskCanvas.getContext("2d")).drawImage(img, 0, 0, crop.width, crop.height);
      this.sam.maskCanvas = maskCanvas;
      this.sam.crop = { ...crop };
      this.sam.layerId = layer.id;
      this.sam.layerState = layerState;
      this.sam.status = `${data.note ? "Mask ready (SAM2 fallback)." : "Mask ready."} Highlighted area is kept; Apply removes the rest.`;
      this.setStatus(data.note ? `SAM mask ready - ${data.note}` : "SAM mask ready", Boolean(data.note));
    } catch (err) {
      this.sam.status = `SAM failed: ${err.message || err}`;
      this.setSamStatus(this.sam.status, true);
    } finally {
      clearInterval(ticker);
      this.sam.busy = false;
      this.renderSamPanel();
      this.requestRender();
    }
  }

  applySamMask() {
    if (this.editingBlocked || this.sam.busy) return;
    if (!this.isLayerEditStateCurrent(this.sam.layerState)) {
      this.clearSamMask(false);
      this.setSamStatus("SAM input changed; segment again", true);
      return;
    }
    const layer = this.sam.layerState.layer;
    if (!layer || layer.type !== "raster" || !this.sam.maskCanvas || !this.sam.crop) {
      this.setSamStatus("No SAM mask to apply", true);
      return;
    }
    if (layer.locked) {
      this.setSamStatus("Layer is locked", true);
      return;
    }
    const before = this.createLayerPixelSnapshot(layer);
    const origin = { ...this.origin };
    if (this.materializeRasterLayerForEditing(layer) === false) return;
    const crop = this.clampCanvasBounds({ ...this.sam.crop,
      x: this.sam.crop.x + origin.x - this.origin.x, y: this.sam.crop.y + origin.y - this.origin.y }, layer.canvas);
    if (!crop) {
      this.setSamStatus("SAM crop is outside layer", true);
      return;
    }
    const ctx = layer.canvas.getContext("2d");
    const maskCanvas = this.getSamMaskCanvasForCurrentMode();
    ctx.save();
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(maskCanvas, 0, 0, maskCanvas.width, maskCanvas.height, crop.x, crop.y, crop.width, crop.height);
    ctx.restore();
    this.markLayerPixelsChanged(layer, crop, false);
    this.pushHistoryEntry({
      kind: "layerPixels",
      layerId: layer.id,
      before,
      after: this.createLayerPixelSnapshot(layer),
    });
    this.clearSamMask(false);
    // Applied pixels now own Undo; transient prompts must not intercept the cut's history.
    this.sam.points = [];
    this.sam.redoPoints = [];
    this.sam.status = "Mask applied";
    this.sam.error = false;
    this.renderSamPanel();
    this.refreshLayerRow(layer.id);
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    this.setStatus("SAM mask applied");
  }

  createTransformSource(layer) {
    if (!layer) return null;
    const before = this.createLayerPixelSnapshot(layer);
    if (layer.hiresCanvas && layer.hiresRect) {
      return {
        before,
        canvas: this.cloneCanvas(layer.hiresCanvas),
        bounds: { ...layer.hiresRect },
        crop: before?.crop ? { ...before.crop } : null,
      };
    }
    const crop = before?.crop;
    if (!crop || !before.canvas) return null;
    return {
      before,
      canvas: before.canvas,
      bounds: {
        x: this.origin.x + crop.x,
        y: this.origin.y + crop.y,
        width: crop.width,
        height: crop.height,
      },
      crop: { ...crop },
    };
  }

  createLayerPixelSnapshot(layer) {
    if (!layer) return null;
    if (this.panorama) this.panorama.commitLayer(layer);
    const crop = this.getLayerAlphaBounds(layer);
    return {
      id: layer.id,
      pose: serializePose(layer.pose),
      crop: crop ? { ...crop } : null,
      panoramaCanvas: this.panorama ? this.cloneCanvas(layer.panoramaCanvas) : null,
      origin: { ...this.origin },
      size: { ...this.size },
      canvas: crop ? this.cloneCanvasCrop(layer.canvas, crop) : null,
      hiresCanvas: layer.type === "pose" && layer.hiresCanvas ? this.cloneCanvas(layer.hiresCanvas) : (layer.hiresCanvas || null),
      hiresRect: layer.hiresRect ? { ...layer.hiresRect } : null,
    };
  }

  restoreLayerPixelSnapshot(layer, snapshot) {
    if (!layer || !snapshot) return;
    if (this.poseEditor?.layer === layer) this.poseEditor.release();
    if (snapshot.pose) layer.pose = serializePose(snapshot.pose);
    if (this.panorama && snapshot.panoramaCanvas) {
      layer.panoramaCanvas = this.cloneCanvas(snapshot.panoramaCanvas);
      layer.hiresCanvas = null; layer.hiresRect = null;
      this.panorama.projectLayer(layer);
      this.panorama.settings.contentRevision++;
      return;
    }
    if (snapshot.origin && (snapshot.origin.x !== this.origin.x || snapshot.origin.y !== this.origin.y || snapshot.size?.width !== this.size.width || snapshot.size?.height !== this.size.height)) {
      this.ensureWorldBounds(snapshot.origin.x, snapshot.origin.y, 0);
      this.ensureWorldBounds(snapshot.origin.x + (snapshot.size?.width || 0), snapshot.origin.y + (snapshot.size?.height || 0), 0);
    }
    const ctx = layer.canvas.getContext("2d");
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    if (snapshot.crop && snapshot.canvas) {
      ctx.drawImage(snapshot.canvas, snapshot.crop.x + snapshot.origin.x - this.origin.x, snapshot.crop.y + snapshot.origin.y - this.origin.y);
    }
    layer.hiresCanvas = snapshot.hiresCanvas || null;
    layer.hiresRect = snapshot.hiresRect ? { ...snapshot.hiresRect } : null;
    this.invalidateLayerCaches(layer);
  }

  materializeRasterLayerForEditing(layer) {
    if (!layer || layer.type !== "raster" || !layer.hiresCanvas || !layer.hiresRect) return;
    const rect = this.normalizeLayerWorldRect(layer.hiresRect);
    if (!this.ensureWorldRectBounds(rect, 0)) return false;
    const ctx = this.configureImageContext(layer.canvas.getContext("2d"), true);
    ctx.clearRect(rect.x - this.origin.x, rect.y - this.origin.y, rect.width, rect.height);
    ctx.drawImage(layer.hiresCanvas, rect.x - this.origin.x, rect.y - this.origin.y, rect.width, rect.height);
    layer.hiresCanvas = null;
    layer.hiresRect = null;
    this.sanitizeMaskLayer(layer);
    this.invalidateLayerRenderCaches(layer);
    layer._boundsCache = this.clampCanvasBounds({
      x: Math.round(rect.x - this.origin.x),
      y: Math.round(rect.y - this.origin.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }, layer.canvas);
  }

  normalizeLayerWorldRect(rect) {
    return {
      x: Math.round(Number(rect?.x) || 0),
      y: Math.round(Number(rect?.y) || 0),
      width: Math.max(1, Math.round(Number(rect?.width) || 1)),
      height: Math.max(1, Math.round(Number(rect?.height) || 1)),
    };
  }

  cloneHistoryLayer(layer) {
    if (this.panorama) this.panorama.commitLayer(layer);
    const clone = {
      id: layer.id,
      name: layer.name,
      type: layer.type,
      pose: serializePose(layer.pose),
      visible: layer.visible,
      locked: layer.locked,
      opacity: layer.opacity,
      blendMode: layer.blendMode || "source-over",
      canvas: this.cloneCanvas(layer.canvas),
      panoramaCanvas: this.panorama ? this.cloneCanvas(layer.panoramaCanvas) : null,
      _panoramaBefore: this.panorama && layer._panoramaBefore ? this.cloneCanvas(layer._panoramaBefore) : null,
    };
    if (layer.hiresCanvas && layer.hiresRect) {
      clone.hiresCanvas = this.cloneCanvas(layer.hiresCanvas);
      clone.hiresRect = { ...layer.hiresRect };
    }
    this.invalidateLayerCaches(clone);
    return clone;
  }

  cloneHistoryStagingItem(item) {
    return {
      ...item,
      maskCanvas: item.maskCanvas ? this.cloneCanvas(item.maskCanvas) : null,
      userMaskCanvas: item.userMaskCanvas ? this.cloneCanvas(item.userMaskCanvas) : null,
      resultMaskCanvas: item.resultMaskCanvas ? this.cloneCanvas(item.resultMaskCanvas) : null,
      _maskedCanvas: null,
      _maskedSource: null,
      _maskedMask: null,
    };
  }

  createHistorySnapshot(clonePixels = true) {
    this.panorama?.commit();
    return {
      panorama: this.panorama ? { ...this.panorama.settings } : null,
      origin: { ...this.origin },
      size: { ...this.size },
      bbox: { ...this.bbox },
      tool: this.tool,
      shapeType: this.shapeType,
      brushSize: this.brushSize,
      opacity: this.opacity,
      fg: this.fg,
      resizeKeepAspect: this.resizeKeepAspect,
      resizeTransformMode: this.resizeTransformMode,
      snapToGrid: this.snapToGrid,
      settings: JSON.parse(JSON.stringify(this.settings)),
      activeLayerId: this.activeLayerId,
      layers: clonePixels ? this.layers.map((layer) => this.cloneHistoryLayer(layer)) : this.layers,
      stagingItems: clonePixels ? this.stagingItems.map((item) => this.cloneHistoryStagingItem(item)) : this.stagingItems,
      activeStagingIndex: this.activeStagingIndex,
    };
  }

  restoreHistorySnapshot(snapshot) {
    if (!snapshot) return;
    this.cancelDeferredCanvasCommit();
    this._documentRevision = (this._documentRevision || 0) + 1;
    this.poseEditor?.release();
    this.historyRestoring = true;
    this.panorama?.dispose();
    this.panorama = snapshot.panorama ? new PanoramaDocument(this, snapshot.panorama) : null;
    this.origin = { ...snapshot.origin };
    this.size = { ...snapshot.size };
    this.bbox = { ...snapshot.bbox };
    this.tool = snapshot.tool || this.tool;
    this.shapeType = snapshot.shapeType || this.shapeType;
    this.brushSize = Number.isFinite(snapshot.brushSize) ? snapshot.brushSize : this.brushSize;
    this.opacity = Number.isFinite(snapshot.opacity) ? snapshot.opacity : this.opacity;
    this.fg = snapshot.fg || this.fg;
    this.resizeKeepAspect = typeof snapshot.resizeKeepAspect === "boolean" ? snapshot.resizeKeepAspect : this.resizeKeepAspect;
    this.resizeTransformMode = normalizeTransformMode(snapshot.resizeTransformMode);
    this.snapToGrid = typeof snapshot.snapToGrid === "boolean" ? snapshot.snapToGrid : this.snapToGrid;
    this.settings = JSON.parse(JSON.stringify(snapshot.settings || this.settings));
    this.layers = snapshot.layers || [];
    this.normalizeLayerOrder();
    for (const layer of this.layers) this.invalidateLayerCaches(layer);
    this.panorama?.project();
    this.updatePanoramaControls();
    this.activeLayerId = snapshot.activeLayerId || this.layers[0]?.id || null;
    this.stagingItems = snapshot.stagingItems || [];
    for (const item of this.stagingItems) {
      item._maskedCanvas = null;
      item._maskedSource = null;
      item._maskedMask = null;
    }
    this.activeStagingIndex = Math.max(-1, Math.min(snapshot.activeStagingIndex ?? -1, this.stagingItems.length - 1));
    this.historyRestoring = false;
    this.setTool(this.tool === "pose" ? "move" : this.tool, true);
    this.updateSnapButton();
    this.syncPromptControls();
    this.syncActiveLayerControls();
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
  }

  recordHistoryBefore() {
    if (this._isRestoring || this.historyRestoring) return;
    this.undoStack.push(this.createHistorySnapshot());
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.updateHistoryButtons();
  }

  pushHistoryEntry(entry) {
    if (this._isRestoring || this.historyRestoring || !entry) return;
    this.undoStack.push(entry);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.updateHistoryButtons();
  }

  undo() {
    if (this.editingBlocked || this.historyGestureActive) return;
    if (this.tool === "sam" && this.sam.busy) return;
    if (this.tool === "sam" && this.undoSamPoint()) {
      this.setStatus("SAM undo");
      return;
    }
    if (this.tool === "pose" && this.poseEditSession) {
      // While a pose is edited, Undo walks the mannequin's own history.
      if (this.poseEditor?.undo()) this.setStatus("Pose undo");
      this.updateHistoryButtons();
      return;
    }
    this.panorama?.commit();
    if (!this.undoStack.length) return;
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform before undo", true);
      return;
    }
    const previous = this.undoStack.pop();
    if (previous?.kind) {
      this.applyHistoryEntry(previous, "undo");
      this.redoStack.push(previous);
      if (this.redoStack.length > HISTORY_LIMIT) this.redoStack.shift();
      this.updateHistoryButtons();
      this.setStatus("Undo");
      return;
    }
    this.redoStack.push(this.createHistorySnapshot(false));
    if (this.redoStack.length > HISTORY_LIMIT) this.redoStack.shift();
    this.restoreHistorySnapshot(previous);
    this.updateHistoryButtons();
    this.setStatus("Undo");
  }

  redo() {
    if (this.editingBlocked || this.historyGestureActive) return;
    if (this.tool === "sam" && this.sam.busy) return;
    if (this.tool === "sam" && this.redoSamPoint()) {
      this.setStatus("SAM redo");
      return;
    }
    if (this.tool === "pose" && this.poseEditSession) {
      if (this.poseEditor?.redo()) this.setStatus("Pose redo");
      this.updateHistoryButtons();
      return;
    }
    this.panorama?.commit();
    if (!this.redoStack.length) return;
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform before redo", true);
      return;
    }
    const next = this.redoStack.pop();
    if (next?.kind) {
      this.applyHistoryEntry(next, "redo");
      this.undoStack.push(next);
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
      this.updateHistoryButtons();
      this.setStatus("Redo");
      return;
    }
    this.undoStack.push(this.createHistorySnapshot(false));
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.restoreHistorySnapshot(next);
    this.updateHistoryButtons();
    this.setStatus("Redo");
  }

  applyHistoryEntry(entry, direction) {
    if (!entry?.kind) return;
    if (entry.kind === "toolSettings") {
      Object.assign(this, direction === "undo" ? entry.before : entry.after);
      this.renderToolSettings();
      this.updateToolPreviewOverlay();
      return;
    }
    this.cancelDeferredCanvasCommit();
    this.historyRestoring = true;
    // Document restoration may have replaced the layer object kept by history.
    if (direction === "undo" && entry.layer) {
      entry.layer = this.layers.find((layer) => layer.id === entry.layer.id) || entry.layer;
    }
    if (entry.kind === "acceptStaging") {
      if (direction === "undo") {
        this.layers = this.layers.filter((layer) => layer.id !== entry.layer.id);
        this.stagingItems = entry.stagingItems || [];
        this.activeStagingIndex = entry.activeStagingIndex ?? (this.stagingItems.length ? this.stagingItems.length - 1 : -1);
        this.activeLayerId = entry.previousActiveLayerId || this.layers[0]?.id || null;
      } else {
        if (!this.layers.some((layer) => layer.id === entry.layer.id)) this.insertLayerByType(entry.layer);
        this.stagingItems = [];
        this.activeStagingIndex = -1;
        this.activeLayerId = entry.layer.id;
      }
      this.invalidateLayerCaches(entry.layer);
    }
    if (entry.kind === "decomposeLayers") {
      const source = this.layers.find(layer => layer.id === entry.sourceId);
      if (direction === "undo") {
        const ids = new Set(entry.layers.map(layer => layer.id));
        entry.layers = entry.layers.map(layer => this.layers.find(item => item.id === layer.id) || layer);
        this.layers = this.layers.filter(layer => !ids.has(layer.id));
        if (source) source.visible = entry.sourceVisible;
        this.activeLayerId = entry.previousActiveLayerId;
      } else if (source) {
        this.layers.splice(this.layers.indexOf(source), 0, ...entry.layers);
        source.visible = false;
        this.activeLayerId = entry.layers[0].id;
      }
    }
    if (entry.kind === "panoramaCamera") {
      if (this.panorama) {
        Object.assign(this.panorama.settings, direction === "undo" ? entry.before : entry.after);
        this.panorama.pendingCamera = null;
        this.updatePanoramaControls();
      }
    }
    if (entry.kind === "bbox") {
      this.bbox = { ...(direction === "undo" ? entry.before : entry.after) };
      this.syncInferenceControls();
    }
    if (entry.kind === "addLayer") {
      if (direction === "undo") {
        this.layers = this.layers.filter((layer) => layer.id !== entry.layer.id);
        this.activeLayerId = entry.previousActiveLayerId || this.layers[0]?.id || null;
      } else {
        if (!this.layers.some((layer) => layer.id === entry.layer.id)) this.insertLayerByType(entry.layer);
        this.activeLayerId = entry.layer.id;
      }
      this.invalidateLayerCaches(entry.layer);
    }
    if (entry.kind === "layerPixels") {
      const layer = this.layers.find((item) => item.id === entry.layerId);
      this.restoreLayerPixelSnapshot(layer, direction === "undo" ? entry.before : entry.after);
      this.activeLayerId = layer?.id || this.activeLayerId;
    }
    this.historyRestoring = false;
    this.syncPoseToolToActiveLayer();
    this.panorama?.project();
    if (this.panorama) this.panorama.settings.contentRevision++;
    this.syncActiveLayerControls();
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
  }

  updateHistoryButtons() {
    trimPanoramaHistory(this.undoStack, this.redoStack);
    if (this.historyGestureActive) {
      if (this.undoBtn) this.undoBtn.disabled = true;
      if (this.redoBtn) this.redoBtn.disabled = true;
      return;
    }
    if (this.tool === "sam" && this.sam) {
      if (this.undoBtn) this.undoBtn.disabled = this.sam.busy || (!this.sam.maskCanvas && !this.sam.points.length && !this.undoStack.length);
      if (this.redoBtn) this.redoBtn.disabled = this.sam.busy || (!this.sam.redoMask && !this.sam.redoPoints.length && !this.redoStack.length);
      return;
    }
    if (this.tool === "pose" && this.poseEditSession && this.poseEditor) {
      // The buttons drive Pose Studio's history during a pose edit; they stay enabled because
      // mannequin edits are recorded inside Pose Studio without notifying the canvas.
      if (this.undoBtn) this.undoBtn.disabled = false;
      if (this.redoBtn) this.redoBtn.disabled = false;
      return;
    }
    if (this.undoBtn) this.undoBtn.disabled = !this.undoStack.length;
    if (this.redoBtn) this.redoBtn.disabled = !this.redoStack.length;
  }

  recordInputHistory(target) {
    if (!target || target._vnccsHistoryRecorded) return;
    this.recordHistoryBefore();
    target._vnccsHistoryRecorded = true;
  }

  clearInputHistoryMarker(target) {
    if (target) target._vnccsHistoryRecorded = false;
  }

  getLayerWorldBounds(layer = this.activeLayer) {
    if (!layer) return null;
    if (layer.hiresCanvas && layer.hiresRect) return this.normalizeLayerWorldRect(layer.hiresRect);
    const crop = this.getLayerAlphaBounds(layer);
    if (!crop) return null;
    return {
      x: this.origin.x + crop.x,
      y: this.origin.y + crop.y,
      width: crop.width,
      height: crop.height,
    };
  }

  // ---------------------------------------------------------------------------
  // Free Transform (Photoshop style). The draft keeps the layer's ORIGINAL pixels
  // (sourceCanvas over sourceBounds) plus a frame: quad (4 world corners) and, once Warp
  // was used, a 4x4 Bezier mesh. Gestures edit the frame from its state at gesture start;
  // pixels are resampled once, on Apply. Math lives in unicanvas/transform.mjs.
  // ---------------------------------------------------------------------------

  transformHitOptions() {
    return {
      threshold: Math.max(8, 11 / this.view.scale),
      rotateOffset: Math.max(28, 40 / this.view.scale),
      mode: this.resizeTransformMode,
    };
  }

  // The frame a hover/press on the active layer would grab: the open draft, or the layer bounds.
  getTransformFrame(layer = this.activeLayer) {
    const draft = this.getLayerTransformDraft(layer);
    if (draft) return draft;
    const bounds = layer && !layer.locked ? this.getLayerWorldBounds(layer) : null;
    return bounds ? { quad: rectToQuad(bounds), mesh: null } : null;
  }

  beginTransformDraft(layer) {
    if (!layer || layer.locked) return null;
    const existing = this.getLayerTransformDraft(layer);
    if (existing) return existing;
    if (this.transformDraft) return null; // another layer's transform is still open
    const source = this.createTransformSource(layer);
    if (!source?.canvas || !source.bounds) return null;
    this.transformDraft = {
      layerId: layer.id,
      before: source.before,
      sourceCanvas: source.canvas,
      sourceBounds: { ...source.bounds },
      // Crop mode trims sourceCanvas out of this untouched full image (crop = pixels cut per side).
      full: { canvas: source.canvas, bounds: { ...source.bounds } },
      crop: { ...EMPTY_CROP },
      quad: rectToQuad(source.bounds),
      mesh: null,
      sliders: null,
      kind: this.resizeTransformMode,
      opacity: layer.opacity ?? 1,
    };
    this.transformDraft.bounds = transformDraftBounds(this.transformDraft);
    this.updateTransformControls();
    return this.transformDraft;
  }

  // Sets a new frame on the draft; a warp mesh follows the frame projectively.
  setTransformFrame(draft, quad, { mesh = undefined, fromQuad = null, fromMesh = null, keepSliders = false } = {}) {
    if (!draft || !quad) return;
    if (mesh !== undefined) {
      draft.mesh = mesh;
    } else if (fromMesh) {
      const map = homographyBetweenQuads(fromQuad, quad);
      draft.mesh = map ? fromMesh.map((p) => applyHomography(map, p.x, p.y)) : fromMesh;
    }
    draft.quad = quad;
    draft.kind = this.resizeTransformMode;
    draft.bounds = transformDraftBounds(draft);
    if (!keepSliders) draft.sliders = null;
  }

  startTransformGesture(point, event) {
    const layer = this.activeLayer;
    const frame = this.getTransformFrame(layer);
    const hit = frame ? hitTransform(frame, point, this.transformHitOptions()) : null;
    if (!layer || layer.locked || !hit) return false;
    const draft = this.beginTransformDraft(layer);
    if (!draft) return false;
    if (this.resizeTransformMode === "warp" && !draft.mesh) draft.mesh = meshFromQuad(draft.quad);
    const center = quadCenter(draft.quad);
    this.dragStart.layerId = layer.id;
    this.dragStart.layerBefore = draft.before;
    this.dragStart.transform = {
      hit,
      point: { ...point },
      quad: cloneQuad(draft.quad),
      mesh: draft.mesh ? draft.mesh.map((p) => ({ ...p })) : null,
      crop: { ...draft.crop },
      center,
      startAngle: Math.atan2(point.y - center.y, point.x - center.x),
    };
    this.pointerMode = "layer-transform";
    this.updateTransformDraft(point, event);
    return true;
  }

  updateTransformDraft(point, event = null) {
    const start = this.dragStart?.transform;
    const draft = this.transformDraft;
    if (!start || !draft || draft.layerId !== this.dragStart.layerId) return;
    const { hit } = start;
    const delta = { x: point.x - start.point.x, y: point.y - start.point.y };
    const mode = this.resizeTransformMode;
    const modifier = Boolean(event?.ctrlKey || event?.metaKey);
    const alt = Boolean(event?.altKey);
    const shift = Boolean(event?.shiftKey);
    const carry = { fromQuad: start.quad, fromMesh: start.mesh };
    if (hit.kind === "mesh-point") {
      const mesh = moveMeshPoint(start.mesh, hit.index, delta);
      this.setTransformFrame(draft, meshCornersToQuad(mesh), { mesh });
      return;
    }
    if (hit.kind === "mesh-surface") {
      const mesh = dragMeshSurface(start.mesh, hit.u, hit.v, delta);
      this.setTransformFrame(draft, meshCornersToQuad(mesh), { mesh });
      return;
    }
    if (hit.kind === "move") {
      let { x: dx, y: dy } = delta;
      if (shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      this.setTransformFrame(draft, translateQuad(start.quad, dx, dy), carry);
      return;
    }
    if (hit.kind === "rotate") {
      let angle = Math.atan2(point.y - start.center.y, point.x - start.center.x) - start.startAngle;
      if (shift) angle = snapAngle(angle, 15);
      this.setTransformFrame(draft, rotateQuad(start.quad, start.center, angle), carry);
      return;
    }
    const handle = hit.handle;
    if (mode === "crop") {
      const result = cropQuadFromHandle(start.quad, handle, point, { full: draft.full.bounds, crop: start.crop });
      this.setDraftCrop(draft, result.crop);
      this.setTransformFrame(draft, result.quad, { mesh: null });
      return;
    }
    const corner = isCornerHandle(handle);
    let quad;
    if (corner && (mode === "distort" || (mode === "free" && modifier && !(alt && shift)))) {
      quad = distortQuadCorner(start.quad, handle, { x: start.quad[handle].x + delta.x, y: start.quad[handle].y + delta.y });
    } else if (corner && (mode === "perspective" || (mode === "free" && modifier && alt && shift))) {
      quad = perspectiveQuadCorner(start.quad, handle, delta);
    } else if (corner && mode === "skew") {
      quad = skewQuadCorner(start.quad, handle, delta);
    } else if (!corner && (mode === "skew" || mode === "distort" || mode === "perspective" || modifier)) {
      quad = skewQuadEdge(start.quad, handle, delta, { symmetric: alt });
    } else {
      quad = scaleQuadFromHandle(start.quad, handle, point, {
        width: draft.sourceBounds.width,
        height: draft.sourceBounds.height,
        keepRatio: Boolean(this.resizeKeepAspect) !== shift,
        fromCenter: alt,
      });
    }
    this.setTransformFrame(draft, quad, carry);
  }

  // Crop mode: the draft shows only the part of the full image left after trimming `crop`
  // (world units of full.bounds); the pixels are cut out of the untouched full canvas each time.
  setDraftCrop(draft, crop) {
    const { canvas, bounds } = draft.full;
    const kx = canvas.width / Math.max(1e-6, bounds.width), ky = canvas.height / Math.max(1e-6, bounds.height);
    const width = Math.max(1, bounds.width - crop.left - crop.right), height = Math.max(1, bounds.height - crop.top - crop.bottom);
    const cut = document.createElement("canvas");
    cut.width = Math.max(1, Math.round(width * kx));
    cut.height = Math.max(1, Math.round(height * ky));
    cut.getContext("2d").drawImage(canvas, crop.left * kx, crop.top * ky, cut.width, cut.height, 0, 0, cut.width, cut.height);
    draft.crop = { ...crop };
    draft.sourceCanvas = cut;
    draft.sourceBounds = { x: bounds.x + crop.left, y: bounds.y + crop.top, width, height };
  }

  // Numeric sliders (Rotate / 3D tilt): absolute values over the frame they started from, so the
  // slider always shows the applied amount; any other gesture starts a new base.
  applyTransformSliders(values) {
    const draft = this.beginTransformDraft(this.activeLayer);
    if (!draft) return;
    if (!draft.sliders) {
      draft.sliders = { base: cloneQuad(draft.quad), baseMesh: draft.mesh ? draft.mesh.map((p) => ({ ...p })) : null, rotate: 0, tiltX: 0, tiltY: 0 };
    }
    Object.assign(draft.sliders, values);
    const { base, baseMesh, rotate, tiltX, tiltY } = draft.sliders;
    const tilted = rotateQuad3d(base, tiltX, tiltY);
    const quad = rotateQuad(tilted, quadCenter(base), rotate * Math.PI / 180);
    this.setTransformFrame(draft, quad, { fromQuad: base, fromMesh: baseMesh, keepSliders: true });
    this.requestRender();
  }

  runTransformAction(action) {
    const draft = this.beginTransformDraft(this.activeLayer);
    if (!draft) {
      this.setStatus("Select an unlocked layer with pixels to transform", true);
      return;
    }
    const quad = draft.quad;
    const mesh = draft.mesh;
    if (action === "flip-h" || action === "flip-v") {
      const axis = action === "flip-h" ? "horizontal" : "vertical";
      this.setTransformFrame(draft, flipQuad(quad, axis), { mesh: mesh ? flipMesh(mesh, axis) : null });
    } else if (action === "rotate-cw" || action === "rotate-ccw" || action === "rotate-180") {
      const angle = action === "rotate-180" ? Math.PI : (action === "rotate-cw" ? Math.PI / 2 : -Math.PI / 2);
      this.setTransformFrame(draft, rotateQuad(quad, quadCenter(quad), angle), { fromQuad: quad, fromMesh: mesh });
    } else if (action === "reset") {
      this.setDraftCrop(draft, { ...EMPTY_CROP });
      this.setTransformFrame(draft, rectToQuad(draft.sourceBounds), { mesh: null });
    }
    this.renderToolSettings();
    this.updateContextCursor();
    this.requestRender();
  }

  getLayerTransformDraft(layer) {
    return layer && this.transformDraft?.layerId === layer.id ? this.transformDraft : null;
  }

  // Draws the draft's source pixels through its frame. A parallelogram frame is one exact affine
  // draw; perspective and warp frames are drawn as a textured triangle mesh.
  drawTransformDraft(ctx, draft, segments = 20) {
    if (!draft?.sourceCanvas || !draft.quad) return;
    const source = draft.sourceCanvas;
    const width = source.width, height = source.height;
    ctx.save();
    this.configureImageContext(ctx, true);
    const affine = !draft.mesh && homographyFromUnitSquare(draft.quad);
    if (affine && Math.abs(affine[6]) < 1e-9 && Math.abs(affine[7]) < 1e-9) {
      ctx.transform(affine[0] / width, affine[3] / width, affine[1] / height, affine[4] / height, affine[2], affine[5]);
      ctx.drawImage(source, 0, 0);
      ctx.restore();
      return;
    }
    const grid = sampleTransformGrid(draft, segments);
    if (grid) {
      for (let row = 0; row < segments; row += 1) {
        const v0 = row / segments * height, v1 = (row + 1) / segments * height;
        for (let col = 0; col < segments; col += 1) {
          const u0 = col / segments * width, u1 = (col + 1) / segments * width;
          const p00 = grid[row][col], p10 = grid[row][col + 1], p11 = grid[row + 1][col + 1], p01 = grid[row + 1][col];
          this.drawWarpedTriangle(ctx, source, { x: u0, y: v0 }, { x: u1, y: v0 }, { x: u1, y: v1 }, p00, p10, p11);
          this.drawWarpedTriangle(ctx, source, { x: u0, y: v0 }, { x: u1, y: v1 }, { x: u0, y: v1 }, p00, p11, p01);
        }
      }
    }
    ctx.restore();
  }

  cancelTransformDraft() {
    if (!this.transformDraft) return;
    this.transformDraft = null;
    this.setStatus("Transform canceled");
    this.renderToolSettings();
    this.updateTransformControls();
    this.requestRender();
  }

  applyTransformDraft() {
    const draft = this.transformDraft;
    if (!draft?.sourceCanvas || !draft.quad) return;
    const layer = this.layers.find((item) => item.id === draft.layerId);
    if (!layer || layer.locked) {
      this.cancelTransformDraft();
      return;
    }
    const bounds = transformDraftBounds(draft, 32);
    if (!bounds) return;
    if (!this.ensureWorldBounds(bounds.x, bounds.y, 256, false)) return;
    if (!this.ensureWorldBounds(bounds.x + bounds.width, bounds.y + bounds.height, 256, false)) return;
    const ctx = this.configureImageContext(layer.canvas.getContext("2d"), true);
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    ctx.save();
    ctx.translate(-this.origin.x, -this.origin.y);
    this.drawTransformDraft(ctx, draft, 48);
    ctx.restore();
    layer.hiresCanvas = null;
    layer.hiresRect = null;
    this.invalidateLayerRenderCaches(layer);
    layer._boundsCache = this.clampCanvasBounds({
      x: Math.floor(bounds.x - this.origin.x),
      y: Math.floor(bounds.y - this.origin.y),
      width: Math.ceil(bounds.width) + 1,
      height: Math.ceil(bounds.height) + 1,
    }, layer.canvas);
    this.transformDraft = null;
    this.activeLayerId = layer.id;
    this.pushHistoryEntry({
      kind: "layerPixels",
      layerId: layer.id,
      before: draft.before,
      after: this.createLayerPixelSnapshot(layer),
    });
    this.refreshLayerRow(layer.id);
    this.renderToolSettings();
    this.updateTransformControls();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    this.requestRender();
  }

  drawWarpedTriangle(ctx, sourceCanvas, s0, s1, s2, d0, d1, d2) {
    const denom = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y);
    if (Math.abs(denom) < 1e-6) return;
    const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) / denom;
    const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) / denom;
    const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) / denom;
    const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) / denom;
    const e = (d0.x * (s1.x * s2.y - s2.x * s1.y) + d1.x * (s2.x * s0.y - s0.x * s2.y) + d2.x * (s0.x * s1.y - s1.x * s0.y)) / denom;
    const f = (d0.y * (s1.x * s2.y - s2.x * s1.y) + d1.y * (s2.x * s0.y - s0.x * s2.y) + d2.y * (s0.x * s1.y - s1.x * s0.y)) / denom;
    const centroid = { x: (d0.x + d1.x + d2.x) / 3, y: (d0.y + d1.y + d2.y) / 3 };
    const expand = (p) => {
      const dx = p.x - centroid.x;
      const dy = p.y - centroid.y;
      const len = Math.hypot(dx, dy) || 1;
      const pad = 0.35;
      return { x: p.x + (dx / len) * pad, y: p.y + (dy / len) * pad };
    };
    const c0 = expand(d0);
    const c1 = expand(d1);
    const c2 = expand(d2);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(c0.x, c0.y);
    ctx.lineTo(c1.x, c1.y);
    ctx.lineTo(c2.x, c2.y);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(sourceCanvas, 0, 0);
    ctx.restore();
  }

  toggleSnapToGrid() {
    this.snapToGrid = !this.snapToGrid;
    this.updateSnapButton();
    this.syncLightStateToWidget();
  }

  updateSnapButton() {
    if (!this.snapBtn) return;
    this.snapBtn.classList.toggle("active", this.snapToGrid);
    this.snapBtn.setAttribute("aria-pressed", this.snapToGrid ? "true" : "false");
  }

  canSnapMovedLayer(layer, crop) {
    if (!this.snapToGrid || !layer || layer.type !== "raster" || !crop) return false;
    const width = Math.round(crop.width);
    const height = Math.round(crop.height);
    if (Math.min(width, height) < MOVE_SNAP_GRID_SIZE) return false;
    return Math.abs(width - height) <= 1;
  }

  snapMovedLayerDelta(dx, dy, crop, sourceOrigin) {
    if (!crop) return { dx, dy };
    const left = sourceOrigin.x + crop.x + dx;
    const top = sourceOrigin.y + crop.y + dy;
    const right = left + crop.width;
    const bottom = top + crop.height;
    const snapAxis = (start, end, targets) => {
      const candidates = [
        { delta: this.roundToMultiple(start, MOVE_SNAP_GRID_SIZE) - start },
        { delta: this.roundToMultiple(end, MOVE_SNAP_GRID_SIZE) - end },
        ...targets.map((target) => ({ delta: target - start })),
        ...targets.map((target) => ({ delta: target - end })),
      ];
      candidates.sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta));
      return candidates[0]?.delta || 0;
    };
    const bboxXTargets = [this.bbox.x, this.bbox.x + this.bbox.width];
    const bboxYTargets = [this.bbox.y, this.bbox.y + this.bbox.height];
    return {
      dx: dx + snapAxis(left, right, bboxXTargets),
      dy: dy + snapAxis(top, bottom, bboxYTargets),
    };
  }

  moveActiveLayerPixels(dx, dy) {
    return this.commitActiveLayerMove(dx, dy, true);
  }

  updateLayerMovePreview(point) {
    const layer = this.activeLayer;
    const start = this.dragStart;
    if (!layer || !start) return;
    let dx = point.x - start.point.x;
    let dy = point.y - start.point.y;
    const crop = start.layerBounds;
    const sourceOrigin = start.layerOrigin || this.origin;
    if (this.canSnapMovedLayer(layer, crop)) {
      ({ dx, dy } = this.snapMovedLayerDelta(dx, dy, crop, sourceOrigin));
    }
    // Layer pixels and hi-res world rectangles both render at integer placement.
    dx = Math.round(dx);
    dy = Math.round(dy);
    start.previewDx = dx;
    start.previewDy = dy;
  }

  getLayerMovePreview(layer) {
    if (this.pointerMode !== "layer-move" || !this.dragStart || layer?.id !== this.dragStart.layerId) return null;
    return {
      dx: this.dragStart.previewDx || 0,
      dy: this.dragStart.previewDy || 0,
    };
  }

  captureLayerMove(layer) {
    const layerBefore = this.createLayerPixelSnapshot(layer);
    const layerBounds = layerBefore?.crop || null;
    return {
      layerId: layer.id, layerBefore, layerBounds,
      layerCanvas: layerBounds ? this.cloneCanvasCrop(layer.canvas, layerBounds) : null,
      hiresRect: layer.hiresRect ? { ...layer.hiresRect } : null, layerOrigin: { ...this.origin },
    };
  }

  commitActiveLayerMove(dx, dy, allowExpand = true, start = this.dragStart) {
    const layer = this.activeLayer;
    const nativeOnly = layer?.hiresCanvas && start?.hiresRect && !start.layerCanvas;
    if (!layer || (!start?.layerCanvas && !nativeOnly)) return;
    const sourceOrigin = start.layerOrigin || this.origin;
    const crop = start.layerBounds;
    if (this.canSnapMovedLayer(layer, crop)) {
      ({ dx, dy } = this.snapMovedLayerDelta(dx, dy, crop, sourceOrigin));
    }
    if (crop) {
      if (!this.ensureWorldBounds(sourceOrigin.x + crop.x + dx, sourceOrigin.y + crop.y + dy, 256, allowExpand)) return;
      if (!this.ensureWorldBounds(sourceOrigin.x + crop.x + crop.width + dx, sourceOrigin.y + crop.y + crop.height + dy, 256, allowExpand)) return;
    }
    const ctx = this.configureImageContext(layer.canvas.getContext("2d"));
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    const cropX = crop?.x || 0;
    const cropY = crop?.y || 0;
    if (start.layerCanvas) {
      ctx.drawImage(
        start.layerCanvas,
        Math.round(sourceOrigin.x + cropX - this.origin.x + dx),
        Math.round(sourceOrigin.y + cropY - this.origin.y + dy)
      );
    }
    if (layer.hiresRect && start.hiresRect) {
      layer.hiresRect = {
        ...start.hiresRect,
        x: start.hiresRect.x + dx,
        y: start.hiresRect.y + dy,
      };
    }
    if (nativeOnly) {
      const rect = this.normalizeLayerWorldRect(layer.hiresRect);
      ctx.drawImage(layer.hiresCanvas, rect.x - this.origin.x, rect.y - this.origin.y, rect.width, rect.height);
    }
    if (layer.pose) { layer.pose.rect.x += dx; layer.pose.rect.y += dy; }
    this.invalidateLayerRenderCaches(layer);
    layer._boundsCache = nativeOnly ? undefined : crop ? this.clampCanvasBounds({
      x: Math.round(sourceOrigin.x + cropX - this.origin.x + dx),
      y: Math.round(sourceOrigin.y + cropY - this.origin.y + dy),
      width: Math.round(crop.width),
      height: Math.round(crop.height),
    }, layer.canvas) : null;
    return true;
  }

  alignCoordForTool(point, width) {
    const roundedX = Math.round(point.x);
    const roundedY = Math.round(point.y);
    const offset = (width / 2) % 1;
    return {
      x: roundedX + Math.sign(point.x - roundedX) * offset,
      y: roundedY + Math.sign(point.y - roundedY) * offset,
    };
  }

  hitBboxHandle(point) {
    const threshold = Math.max(10, 12 / this.view.scale);
    const left = this.bbox.x;
    const right = this.bbox.x + this.bbox.width;
    const top = this.bbox.y;
    const bottom = this.bbox.y + this.bbox.height;
    const nearX = Math.abs(point.x - left) <= threshold ? "w" : Math.abs(point.x - right) <= threshold ? "e" : "";
    const nearY = Math.abs(point.y - top) <= threshold ? "n" : Math.abs(point.y - bottom) <= threshold ? "s" : "";
    if (nearX && point.y >= top - threshold && point.y <= bottom + threshold) return `${nearY}${nearX}` || nearX;
    if (nearY && point.x >= left - threshold && point.x <= right + threshold) return nearY;
    return null;
  }

  bboxGridStep(event) {
    if (!this.snapToGrid) return 1;
    if (event?.ctrlKey || event?.metaKey) return 8;
    return MOVE_SNAP_GRID_SIZE;
  }

  resizeBbox(point, event) {
    const box = { ...this.dragStart.bbox };
    const handle = this.dragStart.bboxHandle || "";
    const grid = this.bboxGridStep(event);
    const resizeWidth = handle.includes("w") || handle.includes("e");
    const resizeHeight = handle.includes("n") || handle.includes("s");
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    let left = box.x;
    let right = box.x + box.width;
    let top = box.y;
    let bottom = box.y + box.height;
    if (event?.altKey) {
      if (resizeWidth) {
        const halfWidth = Math.abs(point.x - center.x);
        left = center.x - halfWidth;
        right = center.x + halfWidth;
      }
      if (resizeHeight) {
        const halfHeight = Math.abs(point.y - center.y);
        top = center.y - halfHeight;
        bottom = center.y + halfHeight;
      }
    } else {
      if (handle.includes("w")) left = point.x;
      if (handle.includes("e")) right = point.x;
      if (handle.includes("n")) top = point.y;
      if (handle.includes("s")) bottom = point.y;
    }
    let width = resizeWidth ? this.roundToMultiple(Math.max(64, right - left), grid) : box.width;
    let height = resizeHeight ? this.roundToMultiple(Math.max(64, bottom - top), grid) : box.height;
    if (event?.shiftKey && !event?.altKey) {
      const ratio = box.width / box.height;
      if (width / height > ratio) width = this.roundToMultiple(height * ratio, grid);
      else height = this.roundToMultiple(width / ratio, grid);
      width = Math.max(64, width);
      height = Math.max(64, height);
    }
    if (handle.includes("w")) left = right - width;
    else right = left + width;
    if (handle.includes("n")) top = bottom - height;
    else bottom = top + height;
    if (event?.altKey) {
      left = center.x - width / 2;
      top = center.y - height / 2;
      right = center.x + width / 2;
      bottom = center.y + height / 2;
    }
    this.bbox = {
      x: Math.round(left),
      y: Math.round(top),
      width: Math.round(width),
      height: Math.round(height),
    };
  }

  roundToMultiple(value, multiple) {
    if (multiple <= 1) return Math.round(value);
    return Math.round(value / multiple) * multiple;
  }

  onWheel(e) {
    if (this._canvasOperation) { e.preventDefault(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) return;
    const screen = this.canvasPointFromEvent(e);
    const now = window.performance.now();
    const deltaT = this.lastScrollEventTimestamp === null ? Infinity : now - this.lastScrollEventTimestamp;
    this.lastScrollEventTimestamp = now;
    let dynamicScaleFactor = STAGE_SCALE_FACTOR;
    if (deltaT > 300) {
      dynamicScaleFactor = STAGE_SCALE_FACTOR + (1 - STAGE_SCALE_FACTOR) / 2;
    } else if (deltaT < 300) {
      dynamicScaleFactor = Math.min(STAGE_SCALE_FACTOR + (1 - STAGE_SCALE_FACTOR) * (deltaT / 200), 0.9999);
    }
    const scaleFactor = e.deltaY > 0
      ? dynamicScaleFactor ** Math.abs(e.deltaY)
      : (1 / dynamicScaleFactor) ** Math.abs(e.deltaY);
    this.intendedScale = this.constrainStageScale(this.intendedScale * scaleFactor);
    this.updateScaleWithSnapping(screen);
    if (this.snapTimeout !== null) window.clearTimeout(this.snapTimeout);
    this.snapTimeout = window.setTimeout(() => {
      this.intendedScale = this.view.scale;
    }, 300);
    // Wheels and trackpads send several events per frame: draw the newest view once per frame.
    this.requestRender();
  }

  constrainStageScale(scale) {
    return Math.min(STAGE_MAX_SCALE, Math.max(STAGE_MIN_SCALE, scale));
  }

  setStageScale(scale, center = null) {
    const nextScale = this.constrainStageScale(scale);
    this.intendedScale = nextScale;
    this.activeSnapPoint = null;
    this.applyStageScale(nextScale, center);
  }

  applyStageScale(newScale, center = null) {
    const oldScale = this.view.scale;
    const size = this.getStageViewportSize();
    const zoomCenter = center || {
      x: size.width / 2,
      y: size.height / 2,
    };
    const deltaX = (zoomCenter.x - this.view.x) / oldScale;
    const deltaY = (zoomCenter.y - this.view.y) / oldScale;
    this.view.x = zoomCenter.x - deltaX * newScale;
    this.view.y = zoomCenter.y - deltaY * newScale;
    this.view.scale = newScale;
  }

  updateScaleWithSnapping(center) {
    if (this.activeSnapPoint !== null) {
      const threshold = this.activeSnapPoint * STAGE_SNAP_TOLERANCE;
      if (Math.abs(this.intendedScale - this.activeSnapPoint) > threshold) {
        this.activeSnapPoint = null;
        this.applyStageScale(this.intendedScale, center);
      }
      return;
    }
    for (const snapPoint of STAGE_SNAP_POINTS) {
      const threshold = snapPoint * STAGE_SNAP_TOLERANCE;
      if (Math.abs(this.intendedScale - snapPoint) < threshold) {
        this.activeSnapPoint = snapPoint;
        this.applyStageScale(snapPoint, center);
        return;
      }
    }
    this.applyStageScale(this.intendedScale, center);
  }

  ensureWorldBounds(x, y, padding = 256, allowExpand = true) {
    if (this.panorama) return true;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    let left = this.origin.x;
    let top = this.origin.y;
    let right = this.origin.x + this.size.width;
    let bottom = this.origin.y + this.size.height;
    let changed = false;
    if (x < left + padding) { left = x - padding; changed = true; }
    if (y < top + padding) { top = y - padding; changed = true; }
    if (x > right - padding) { right = x + padding; changed = true; }
    if (y > bottom - padding) { bottom = y + padding; changed = true; }
    if (!changed) return true;
    if (!allowExpand) return false;
    const newW = Math.ceil(right - left);
    const newH = Math.ceil(bottom - top);
    const nextCanvases = [];
    try {
      for (const layer of this.layers) {
        const next = document.createElement("canvas");
        next.width = newW;
        next.height = newH;
        const nextCtx = this.configureImageContext(next.getContext("2d"));
        if (!nextCtx || next.width !== newW || next.height !== newH) throw new Error("browser refused canvas allocation");
        nextCtx.drawImage(layer.canvas, this.origin.x - left, this.origin.y - top);
        nextCanvases.push({ layer, canvas: next });
      }
    } catch (err) {
      console.warn("[VNCCS UniCanvas] Browser refused canvas backing expansion", { width: newW, height: newH, err });
      this.setStatus(`Browser refused canvas expansion (${newW}×${newH})`, true);
      return false;
    }
    // Growing the canvas only moves the pixels by (dx, dy): carry each layer's known alpha bounds
    // (or search region) over instead of rescanning every layer afterwards.
    const dx = this.origin.x - left, dy = this.origin.y - top;
    const shift = (rect, canvas) => {
      const x = Math.floor(rect.x + dx), y = Math.floor(rect.y + dy);
      return this.clampCanvasBounds({ x, y, width: Math.ceil(rect.x + rect.width + dx) - x, height: Math.ceil(rect.y + rect.height + dy) - y }, canvas);
    };
    for (const { layer, canvas } of nextCanvases) {
      const previous = layer.canvas, bounds = layer._boundsCache, hint = layer._boundsHint;
      layer.canvas = canvas;
      this.invalidateLayerCaches(layer);
      if (bounds !== undefined) layer._boundsCache = bounds && shift(bounds, canvas);
      else if (hint?.canvas === previous) layer._boundsHint = { canvas, rect: shift(hint.rect, canvas) };
    }
    this.origin = { x: left, y: top };
    this.size = { width: newW, height: newH };
    return true;
  }

  ensureWorldRectBounds(rect, padding = 256, allowExpand = true) {
    if (!rect) return false;
    if (!this.ensureWorldBounds(rect.x, rect.y, padding, allowExpand)) return false;
    if (!this.ensureWorldBounds(rect.x + rect.width, rect.y + rect.height, padding, allowExpand)) return false;
    return true;
  }

  ensureVisibleWorldBounds(padding = 256) {
    return this.ensureWorldRectBounds(this.visibleWorldRect(), padding, true);
  }

  drawStroke(a, b) {
    const layer = this.tool === "mask" ? this.getOrCreateMaskLayer() : this.activeLayer;
    if (!layer || layer.locked) return;
    if (!this.ensureVisibleWorldBounds(Math.max(128, this.brushSize * 2))) return;
    const start = this.alignCoordForTool(a, this.brushSize);
    const end = this.alignCoordForTool(b, this.brushSize);
    if (!this.ensureStrokeWorldBounds(start, end, this.brushSize)) return;
    if (this.materializeRasterLayerForEditing(layer) === false) return;
    const strokeBounds = this.getStrokeCanvasBounds(layer, start, end, this.brushSize);
    const ctx = layer.canvas.getContext("2d");
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = this.brushSize;
    ctx.globalAlpha = this.opacity;
    if (this.tool === "eraser") {
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "#000";
    } else if (layer.type === "mask" || this.tool === "mask") {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = "rgba(255,255,255,1)";
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = this.fg;
    }
    ctx.beginPath();
    ctx.moveTo(start.x - this.origin.x, start.y - this.origin.y);
    ctx.lineTo(end.x - this.origin.x, end.y - this.origin.y);
    ctx.stroke();
    ctx.restore();
    this.markLayerPixelsChanged(layer, strokeBounds, this.tool !== "eraser");
    if (this.tool in this.lastDrawPointByTool) this.lastDrawPointByTool[this.tool] = { x: b.x, y: b.y };
  }

  ensureStrokeWorldBounds(start, end, width) {
    const pad = width / 2 + 4;
    const left = Math.min(start.x, end.x) - pad;
    const top = Math.min(start.y, end.y) - pad;
    const right = Math.max(start.x, end.x) + pad;
    const bottom = Math.max(start.y, end.y) + pad;
    if (!this.ensureWorldBounds(left, top, Math.max(128, width * 2), true)) return false;
    if (!this.ensureWorldBounds(right, bottom, Math.max(128, width * 2), true)) return false;
    return true;
  }

  getStrokeCanvasBounds(layer, start, end, width) {
    const pad = width / 2 + 2;
    const x = Math.min(start.x, end.x) - this.origin.x - pad;
    const y = Math.min(start.y, end.y) - this.origin.y - pad;
    const right = Math.max(start.x, end.x) - this.origin.x + pad;
    const bottom = Math.max(start.y, end.y) - this.origin.y + pad;
    return this.clampCanvasBounds({ x, y, width: right - x, height: bottom - y }, layer.canvas);
  }

  getOrCreateMaskLayer() {
    let layer = this.activeLayer?.type === "mask" ? this.activeLayer : this.layers.find((l) => l.type === "mask");
    if (!layer) layer = this.addLayer("mask", null, false);
    return layer;
  }

  render() {
    this.poseEditor?.layout();
    const ctx = this.canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.drawBackground(ctx, w, h);
    ctx.save();
    ctx.translate(this.view.x, this.view.y);
    ctx.scale(this.view.scale, this.view.scale);
    this.configureImageContext(ctx, false);
    if (this.panorama) {
      ctx.save(); ctx.beginPath(); ctx.rect(this.bbox.x, this.bbox.y, this.bbox.width, this.bbox.height); ctx.clip();
    }
    this._visibleWorldRectForRender = this.visibleWorldRect();
    const hideMaskOverlays = this.hasOpenStagingPanel();
    for (const layer of [...this.layers].reverse()) {
      if (!layer.visible) continue;
      // While the pose editor is open, its live viewport draws the mannequin from the
      // inspection camera; the baked capture-framing pixels must not ghost underneath.
      if (this.poseEditor?.hidesLayerPixels(layer)) continue;
      if (hideMaskOverlays && layer.type === "mask") continue;
      ctx.save();
      const transformDraft = this.getLayerTransformDraft(layer);
      const movePreview = transformDraft ? null : this.getLayerMovePreview(layer);
      const visibleWorldRect = this._visibleWorldRectForRender;
      if (movePreview) {
        ctx.translate(movePreview.dx, movePreview.dy);
        this._visibleWorldRectForRender = {
          ...visibleWorldRect,
          x: visibleWorldRect.x - movePreview.dx,
          y: visibleWorldRect.y - movePreview.dy,
        };
      }
      if (layer.type === "mask") {
        if (transformDraft) {
          ctx.globalAlpha = layer.opacity;
          this.drawMaskTransformDraft(ctx, transformDraft);
        } else {
          this.drawMaskLayer(ctx, layer);
        }
      } else {
        ctx.globalAlpha = layer.opacity;
        ctx.globalCompositeOperation = layer.blendMode || "source-over";
        if (transformDraft) this.drawTransformDraft(ctx, transformDraft);
        else this.drawRasterLayerVisible(ctx, layer);
      }
      if (movePreview) this._visibleWorldRectForRender = visibleWorldRect;
      ctx.restore();
    }
    this._visibleWorldRectForRender = null;
    this.drawStagingOverlay(ctx);
    this.drawShapeDraft(ctx);
    this.drawLassoDraft(ctx);
    this.drawResizeOverlay(ctx);
    if (this.panorama) ctx.restore();
    // Standalone pose editing draws the frame on the preview canvas above the 3D view.
    if (!this.poseEditor?.hidesBbox()) this.drawBbox(ctx);
    ctx.restore();
    this.updateHud();
    this.updateStagingControls();
    this.updateTransformControls();
    this.updateSamControls();
    this.updateToolPreviewOverlay();
  }

  drawBackground(ctx, w, h) {
    const theme = this.standalone ? getComputedStyle(this.canvas) : null;
    ctx.fillStyle = theme?.backgroundColor || "#07070c";
    ctx.fillRect(0, 0, w, h);
    const step = Math.max(8, 64 * this.view.scale);
    ctx.strokeStyle = theme?.color || "rgba(255,255,255,.045)";
    ctx.lineWidth = 1;
    const ox = this.view.x % step;
    const oy = this.view.y % step;
    // One path for the whole grid: zoomed out it has hundreds of lines, one stroke call each before.
    ctx.beginPath();
    for (let x = ox; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = oy; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }

  drawMaskLayer(ctx, layer) {
    if (this.hasOpenStagingPanel()) return;
    const crop = this.getVisibleLayerCrop(layer.canvas, this.getLayerRenderBounds(layer));
    if (!crop) return;
    const lod = this.shouldUseLayerLod(layer) ? this.getRenderLodCanvas(layer, layer.canvas, "_renderLodCache") : null;
    const source = lod?.canvas || layer.canvas;
    const scaleX = lod?.scaleX || lod?.scale || 1;
    const scaleY = lod?.scaleY || lod?.scale || 1;
    const tintWidth = Math.max(1, Math.round(crop.sw * scaleX));
    const tintHeight = Math.max(1, Math.round(crop.sh * scaleY));
    const tint = this.getMaskTintScratch(tintWidth, tintHeight);
    const tintCtx = tint.getContext("2d");
    tintCtx.clearRect(0, 0, tint.width, tint.height);
    tintCtx.globalCompositeOperation = "source-over";
    tintCtx.drawImage(source, crop.sx * scaleX, crop.sy * scaleY, crop.sw * scaleX, crop.sh * scaleY, 0, 0, tintWidth, tintHeight);
    tintCtx.globalCompositeOperation = "source-in";
    tintCtx.fillStyle = MASK_OVERLAY_COLOR;
    tintCtx.fillRect(0, 0, tintWidth, tintHeight);
    tintCtx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(tint, 0, 0, tintWidth, tintHeight, crop.dx, crop.dy, crop.sw, crop.sh);
    ctx.restore();
  }

  drawMaskTransformDraft(ctx, draft) {
    if (!draft?.bounds) return;
    const bounds = {
      x: Math.floor(draft.bounds.x),
      y: Math.floor(draft.bounds.y),
      width: Math.max(1, Math.ceil(draft.bounds.width)),
      height: Math.max(1, Math.ceil(draft.bounds.height)),
    };
    if (!this._maskDraftScratch) this._maskDraftScratch = document.createElement("canvas");
    const scratch = this._maskDraftScratch;
    if (scratch.width !== bounds.width) scratch.width = bounds.width;
    if (scratch.height !== bounds.height) scratch.height = bounds.height;
    const scratchCtx = scratch.getContext("2d");
    scratchCtx.clearRect(0, 0, scratch.width, scratch.height);
    scratchCtx.save();
    scratchCtx.translate(-bounds.x, -bounds.y);
    this.drawTransformDraft(scratchCtx, draft);
    scratchCtx.restore();

    const tint = this.getMaskTintScratch(bounds.width, bounds.height);
    const tintCtx = tint.getContext("2d");
    tintCtx.clearRect(0, 0, tint.width, tint.height);
    tintCtx.drawImage(scratch, 0, 0);
    tintCtx.globalCompositeOperation = "source-in";
    tintCtx.fillStyle = MASK_OVERLAY_COLOR;
    tintCtx.fillRect(0, 0, tint.width, tint.height);
    tintCtx.globalCompositeOperation = "source-over";
    ctx.drawImage(tint, bounds.x, bounds.y, bounds.width, bounds.height);
  }

  getMaskTintScratch(width, height) {
    if (!this._maskTintScratch) this._maskTintScratch = document.createElement("canvas");
    if (this._maskTintScratch.width !== width) this._maskTintScratch.width = width;
    if (this._maskTintScratch.height !== height) this._maskTintScratch.height = height;
    return this._maskTintScratch;
  }

  drawLayerCanvasVisible(ctx, canvas, contentBounds = null) {
    const crop = this.getVisibleLayerCrop(canvas, contentBounds);
    if (!crop) return;
    ctx.drawImage(canvas, crop.sx, crop.sy, crop.sw, crop.sh, crop.dx, crop.dy, crop.sw, crop.sh);
  }

  drawLayerCanvasVisibleWithLod(ctx, layer, canvas, contentBounds = null, cacheKey = "_renderLodCache") {
    const crop = this.getVisibleLayerCrop(canvas, contentBounds);
    if (!crop) return;
    const lod = this.getRenderLodCanvas(layer, canvas, cacheKey);
    if (!lod) {
      ctx.drawImage(canvas, crop.sx, crop.sy, crop.sw, crop.sh, crop.dx, crop.dy, crop.sw, crop.sh);
      return;
    }
    const scaleX = lod.scaleX || lod.scale || 1;
    const scaleY = lod.scaleY || lod.scale || 1;
    ctx.drawImage(
      lod.canvas,
      crop.sx * scaleX,
      crop.sy * scaleY,
      crop.sw * scaleX,
      crop.sh * scaleY,
      crop.dx,
      crop.dy,
      crop.sw,
      crop.sh
    );
  }

  drawRasterLayerVisible(ctx, layer) {
    if (layer.hiresCanvas && layer.hiresRect) {
      const visible = this._visibleWorldRectForRender || this.visibleWorldRect();
      this.drawRasterLayerToWorldRect(ctx, layer, visible, visible, false, this.shouldUseLayerLod(layer));
      return;
    }
    if (this.shouldUseLayerLod(layer)) this.drawLayerCanvasVisibleWithLod(ctx, layer, layer.canvas, this.getLayerRenderBounds(layer));
    else this.drawLayerCanvasVisible(ctx, layer.canvas, this.getLayerRenderBounds(layer));
  }

  shouldUseLayerLod(layer) {
    return Boolean(layer && layer.id !== this.activeLayerId && !this.getLayerMovePreview(layer) && !this.getLayerTransformDraft(layer));
  }

  drawRasterLayerToWorldRect(ctx, layer, worldRect, destRect, smoothing = true, useLod = false) {
    if (layer.hiresCanvas && layer.hiresRect) {
      const rect = this.normalizeLayerWorldRect(layer.hiresRect);
      const left = Math.max(worldRect.x, rect.x);
      const top = Math.max(worldRect.y, rect.y);
      const right = Math.min(worldRect.x + worldRect.width, rect.x + rect.width);
      const bottom = Math.min(worldRect.y + worldRect.height, rect.y + rect.height);
      if (right <= left || bottom <= top) return;
      const sx = ((left - rect.x) / rect.width) * layer.hiresCanvas.width;
      const sy = ((top - rect.y) / rect.height) * layer.hiresCanvas.height;
      const sw = ((right - left) / rect.width) * layer.hiresCanvas.width;
      const sh = ((bottom - top) / rect.height) * layer.hiresCanvas.height;
      const dx = destRect.x + ((left - worldRect.x) / worldRect.width) * destRect.width;
      const dy = destRect.y + ((top - worldRect.y) / worldRect.height) * destRect.height;
      const dw = ((right - left) / worldRect.width) * destRect.width;
      const dh = ((bottom - top) / worldRect.height) * destRect.height;
      const lod = useLod ? this.getRenderLodCanvas(layer, layer.hiresCanvas, "_hiresRenderLodCache") : null;
      ctx.save();
      this.configureImageContext(ctx, smoothing);
      if (lod) {
        const scaleX = lod.scaleX || lod.scale || 1;
        const scaleY = lod.scaleY || lod.scale || 1;
        ctx.drawImage(lod.canvas, sx * scaleX, sy * scaleY, sw * scaleX, sh * scaleY, dx, dy, dw, dh);
      } else {
        ctx.drawImage(layer.hiresCanvas, sx, sy, sw, sh, dx, dy, dw, dh);
      }
      ctx.restore();
      return;
    }
    const lod = useLod ? this.getRenderLodCanvas(layer, layer.canvas, "_renderLodCache") : null;
    const sx = worldRect.x - this.origin.x;
    const sy = worldRect.y - this.origin.y;
    const source = lod?.canvas || layer.canvas;
    const scaleX = lod?.scaleX || lod?.scale || 1;
    const scaleY = lod?.scaleY || lod?.scale || 1;
    ctx.drawImage(source, sx * scaleX, sy * scaleY, worldRect.width * scaleX, worldRect.height * scaleY, destRect.x, destRect.y, destRect.width, destRect.height);
  }

  getRenderLodCanvas(layer, sourceCanvas, cacheKey = "_renderLodCache") {
    const scale = this.getRenderLodScale(sourceCanvas);
    if (scale >= 1) return null;
    const cache = layer[cacheKey];
    if (cache?.source === sourceCanvas && cache.scale === scale && cache.width === sourceCanvas.width && cache.height === sourceCanvas.height) {
      return cache;
    }
    this.queueRenderLodBuild(layer, sourceCanvas, cacheKey, scale);
    return null;
  }

  queueRenderLodBuild(layer, sourceCanvas, cacheKey, scale) {
    if (!layer || !sourceCanvas || !scale || scale >= 1) return;
    if (this.lodRenderQueue.some((item) => item.layer === layer && item.sourceCanvas === sourceCanvas && item.cacheKey === cacheKey && item.scale === scale)) return;
    this.lodRenderQueue.push({ layer, sourceCanvas, cacheKey, scale, width: sourceCanvas.width, height: sourceCanvas.height });
    if (this.lodRenderQueued) return;
    this.lodRenderQueued = true;
    const run = () => this.flushRenderLodQueue();
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 800 });
    else window.setTimeout(run, 0);
  }

  flushRenderLodQueue() {
    const started = performance.now();
    while (this.lodRenderQueue.length && performance.now() - started < 10) {
      const item = this.lodRenderQueue.shift();
      if (!item || !this.layers.includes(item.layer) || item.sourceCanvas.width !== item.width || item.sourceCanvas.height !== item.height) continue;
      const cache = item.layer[item.cacheKey];
      if (cache?.source === item.sourceCanvas && cache.scale === item.scale && cache.width === item.width && cache.height === item.height) continue;
      this.buildRenderLodCanvas(item.layer, item.sourceCanvas, item.cacheKey, item.scale);
    }
    if (this.lodRenderQueue.length) {
      const run = () => this.flushRenderLodQueue();
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 800 });
      else window.setTimeout(run, 0);
      return;
    }
    this.lodRenderQueued = false;
  }

  buildRenderLodCanvas(layer, sourceCanvas, cacheKey, scale) {
    const lod = document.createElement("canvas");
    lod.width = Math.max(1, Math.round(sourceCanvas.width * scale));
    lod.height = Math.max(1, Math.round(sourceCanvas.height * scale));
    const lodCtx = this.configureImageContext(lod.getContext("2d"), true);
    lodCtx.clearRect(0, 0, lod.width, lod.height);
    lodCtx.drawImage(sourceCanvas, 0, 0, lod.width, lod.height);
    layer[cacheKey] = {
      source: sourceCanvas,
      scale,
      scaleX: lod.width / sourceCanvas.width,
      scaleY: lod.height / sourceCanvas.height,
      width: sourceCanvas.width,
      height: sourceCanvas.height,
      canvas: lod,
    };
    return layer[cacheKey];
  }

  getRenderLodScale(canvas) {
    if (!canvas || Math.max(canvas.width, canvas.height) < RENDER_LOD_MIN_CANVAS_SIDE) return 1;
    const dpr = window.devicePixelRatio || 1;
    return pickRenderLodScale(this.view.scale * dpr * RENDER_LOD_OVERSAMPLE);
  }

  getLayerRenderBounds(layer) {
    if (!layer) return null;
    if (layer._boundsCache !== undefined) return layer._boundsCache;
    if (layer.hiresCanvas && layer.hiresRect) {
      const rect = this.normalizeLayerWorldRect(layer.hiresRect);
      return this.clampCanvasBounds({
        x: rect.x - this.origin.x,
        y: rect.y - this.origin.y,
        width: rect.width,
        height: rect.height,
      }, layer.canvas);
    }
    return { x: 0, y: 0, width: layer.canvas.width, height: layer.canvas.height };
  }

  getVisibleLayerCrop(canvas, contentBounds = null) {
    const visible = this._visibleWorldRectForRender || this.visibleWorldRect();
    let sx = Math.max(0, Math.floor(visible.x - this.origin.x));
    let sy = Math.max(0, Math.floor(visible.y - this.origin.y));
    let ex = Math.min(canvas.width, Math.ceil(visible.x + visible.width - this.origin.x));
    let ey = Math.min(canvas.height, Math.ceil(visible.y + visible.height - this.origin.y));
    if (contentBounds) {
      sx = Math.max(sx, Math.floor(contentBounds.x));
      sy = Math.max(sy, Math.floor(contentBounds.y));
      ex = Math.min(ex, Math.ceil(contentBounds.x + contentBounds.width));
      ey = Math.min(ey, Math.ceil(contentBounds.y + contentBounds.height));
    }
    const sw = Math.max(0, ex - sx);
    const sh = Math.max(0, ey - sy);
    if (!sw || !sh) return null;
    return { sx, sy, sw, sh, dx: this.origin.x + sx, dy: this.origin.y + sy };
  }

  get activeStaging() {
    if (!this.stagingItems.length) return null;
    if (this.activeStagingIndex < 0 || this.activeStagingIndex >= this.stagingItems.length) {
      this.activeStagingIndex = this.stagingItems.length - 1;
    }
    return this.stagingItems[this.activeStagingIndex] || null;
  }

  isStagingActive() {
    return this.drawInProgress || this.hasOpenStagingPanel();
  }

  hasOpenStagingPanel() {
    return this.stagingItems.length > 0;
  }

  addStagingItem(item) {
    this.stagingItems.push(item);
    this.activeStagingIndex = this.stagingItems.length - 1;
    if (this._mcpRevision !== undefined) this._mcpRevision++;
  }

  selectRelativeStaging(direction) {
    if (this.stagingItems.length < 2) return;
    const count = this.stagingItems.length;
    this.activeStagingIndex = (this.activeStagingIndex + direction + count) % count;
    if (this._mcpRevision !== undefined) this._mcpRevision++;
    this.render();
  }

  removeActiveStagingItem() {
    if (!this.stagingItems.length) return null;
    const index = Math.max(0, Math.min(this.activeStagingIndex, this.stagingItems.length - 1));
    const [removed] = this.stagingItems.splice(index, 1);
    this.activeStagingIndex = this.stagingItems.length ? Math.min(index, this.stagingItems.length - 1) : -1;
    if (this._mcpRevision !== undefined) this._mcpRevision++;
    return removed || null;
  }

  makeMaskedStagingCanvas(staging, img, width, height) {
    const cacheWidth = Math.max(1, Math.round(width));
    const cacheHeight = Math.max(1, Math.round(height));
    if (
      staging._maskedCanvas &&
      staging._maskedCanvas.width === cacheWidth &&
      staging._maskedCanvas.height === cacheHeight &&
      staging._maskedSource === img &&
      staging._maskedMask === staging.maskCanvas
    ) {
      return staging._maskedCanvas;
    }
    const masked = document.createElement("canvas");
    masked.width = cacheWidth;
    masked.height = cacheHeight;
    const maskedCtx = this.configureImageContext(masked.getContext("2d"));
    maskedCtx.drawImage(img, 0, 0, masked.width, masked.height);
    if ((staging.mode === "inpaint" || staging.mode === "outpaint") && staging.maskCanvas) {
      maskedCtx.globalCompositeOperation = "destination-in";
      maskedCtx.drawImage(staging.maskCanvas, 0, 0, masked.width, masked.height);
      maskedCtx.globalCompositeOperation = "source-over";
    }
    staging._maskedCanvas = masked;
    staging._maskedSource = img;
    staging._maskedMask = staging.maskCanvas;
    return masked;
  }

  getPanoramaStagingCanvas(staging) {
    if (staging.panoramaCanvas) return staging.panoramaCanvas;
    const side = Math.min(4096, this.panorama.settings.width, Math.max(staging.img.naturalWidth || staging.img.width, staging.img.naturalHeight || staging.img.height));
    const patch = this.makeMaskedStagingCanvas(staging, staging.img, side, side);
    staging.panoramaCanvas = this.panorama.surfaceFromView(patch, staging.panoramaCamera);
    return staging.panoramaCanvas;
  }

  drawStagingOverlay(ctx) {
    if (this.panorama && this.activeStaging?.panoramaCamera) {
      const staging = this.activeStaging;
      if (!staging.visible) return;
      const source = this.getPanoramaStagingCanvas(staging);
      const view = this.panorama.renderer.render(source, this.panorama.settings, this.bbox.width, this.bbox.height);
      ctx.drawImage(view, this.bbox.x, this.bbox.y, this.bbox.width, this.bbox.height);
      return;
    }
    const staging = this.activeStaging;
    if (!staging?.img || staging.visible === false) return;
    const placement = this.normalizeLayerWorldRect(this.getStagingImageRect());
    const sourceWidth = Math.max(1, staging.img.naturalWidth || staging.img.width || placement.width);
    const sourceHeight = Math.max(1, staging.img.naturalHeight || staging.img.height || placement.height);
    const preview = this.makeMaskedStagingCanvas(staging, staging.img, sourceWidth, sourceHeight);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.drawImage(preview, placement.x, placement.y, placement.width, placement.height);
    ctx.restore();
  }

  updateStagingControls() {
    if (!this.stagingControls) return;
    const staging = this.activeStaging;
    if (!staging?.img) {
      this.stagingControls.classList.remove("visible");
      return;
    }
    this.stagingControls.style.left = "50%";
    this.stagingControls.style.right = "";
    this.stagingControls.style.top = "";
    this.stagingControls.style.bottom = "12px";
    this.stagingControls.style.width = "";
    this.stagingControls.style.transform = "translateX(-50%)";
    if (this.stagingCount) this.stagingCount.textContent = `${this.activeStagingIndex + 1}/${this.stagingItems.length}`;
    if (this.stagingPrevBtn) this.stagingPrevBtn.disabled = this.stagingItems.length < 2;
    if (this.stagingNextBtn) this.stagingNextBtn.disabled = this.stagingItems.length < 2;
    if (this.stagingToggleBtn) {
      const visible = staging.visible !== false;
      this.stagingToggleBtn.classList.toggle("active", visible);
      // Runs on every stage render: rebuild the icon only when it changes.
      const icon = visible ? STAGING_ICONS.show : STAGING_ICONS.hide;
      if (this.stagingToggleIcon !== icon) { this.stagingToggleIcon = icon; this.stagingToggleBtn.innerHTML = icon; }
      this.stagingToggleBtn.title = visible ? "Hide result preview" : "Show result preview";
    }
    this.stagingControls.classList.add("visible");
  }

  updateTransformControls() {
    if (!this.transformControls) return;
    if (!this.transformDraft) {
      this.transformControls.classList.remove("visible");
      return;
    }
    this.transformControls.style.left = "50%";
    this.transformControls.style.right = "";
    this.transformControls.style.top = "";
    this.transformControls.style.bottom = "12px";
    this.transformControls.style.width = "";
    this.transformControls.style.transform = "translateX(-50%)";
    if (this.transformLabel) this.transformLabel.textContent = TRANSFORM_MODE_LABELS[this.transformDraft.kind] || "Transform";
    this.transformControls.classList.add("visible");
  }

  updateSamControls() {
    if (!this.samPanel) return;
    if (this.tool !== "sam" || this.activeStaging || this.transformDraft) {
      this.samPanel.classList.remove("visible");
      return;
    }
    this.samPanel.style.left = "50%";
    this.samPanel.style.right = "";
    this.samPanel.style.top = "";
    this.samPanel.style.bottom = "12px";
    this.samPanel.style.width = "";
    this.samPanel.style.transform = "translateX(-50%)";
    this.renderSamPanel();
    this.samPanel.classList.add("visible");
  }

  getImageFitInRect(img, rect) {
    const imgW = img?.naturalWidth || img?.width || rect.width;
    const imgH = img?.naturalHeight || img?.height || rect.height;
    const scale = Math.min(rect.width / Math.max(1, imgW), rect.height / Math.max(1, imgH));
    const width = Math.max(1, Math.round(imgW * scale));
    const height = Math.max(1, Math.round(imgH * scale));
    return {
      x: Math.round(rect.x + (rect.width - width) / 2),
      y: Math.round(rect.y + (rect.height - height) / 2),
      width,
      height,
    };
  }

  getStagingImageRect(staging = this.activeStaging) {
    const rect = staging?.bbox || this.bbox;
    const img = staging?.img;
    if (staging?.displaySize) {
      return {
        x: rect.x,
        y: rect.y,
        width: staging.displaySize.width,
        height: staging.displaySize.height,
      };
    }
    return {
      x: rect.x,
      y: rect.y,
      width: img?.naturalWidth || img?.width || rect.width,
      height: img?.naturalHeight || img?.height || rect.height,
    };
  }

  drawBbox(ctx) {
    ctx.save();
    const dash = [7 / this.view.scale, 5 / this.view.scale];
    ctx.setLineDash(dash);
    ctx.strokeStyle = "rgba(3,3,8,.92)";
    ctx.lineWidth = 3.5 / this.view.scale;
    ctx.strokeRect(this.bbox.x, this.bbox.y, this.bbox.width, this.bbox.height);
    ctx.strokeStyle = this.tool === "bbox" ? "rgba(255,245,252,1)" : "rgba(255,143,163,1)";
    ctx.lineWidth = 1.6 / this.view.scale;
    ctx.strokeRect(this.bbox.x, this.bbox.y, this.bbox.width, this.bbox.height);
    if (this.tool !== "bbox") {
      ctx.restore();
      return;
    }
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(6,5,12,.94)";
    const size = 12 / this.view.scale;
    for (const point of this.bboxHandlePoints()) {
      this.roundRectPath(ctx, point.x - size / 2, point.y - size / 2, size, size, 3 / this.view.scale);
      ctx.fill();
    }
    ctx.strokeStyle = "rgba(255,245,252,1)";
    ctx.lineWidth = 1.8 / this.view.scale;
    for (const point of this.bboxHandlePoints()) {
      this.roundRectPath(ctx, point.x - size / 2, point.y - size / 2, size, size, 3 / this.view.scale);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawResizeOverlay(ctx) {
    if (this.tool !== "resize" && this.pointerMode !== "layer-transform") return;
    const frame = this.getTransformFrame(this.activeLayer);
    if (!frame?.quad) return;
    const scale = this.view.scale;
    const warp = this.resizeTransformMode === "warp";
    const mesh = frame.mesh || (warp ? meshFromQuad(frame.quad) : null);
    ctx.save();
    ctx.lineWidth = 1.2 / scale;
    ctx.strokeStyle = "rgba(212,216,234,.95)";
    if (mesh) {
      // The warp surface: iso-lines at thirds, like Photoshop's default 3x3 warp grid.
      const draftLike = { mesh };
      const lines = 24;
      const grid = sampleTransformGrid(draftLike, lines);
      ctx.beginPath();
      for (const t of [0, 1 / 3, 2 / 3, 1]) {
        const k = Math.round(t * lines);
        grid[k].forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        grid.forEach((row, i) => (i ? ctx.lineTo(row[k].x, row[k].y) : ctx.moveTo(row[k].x, row[k].y)));
      }
      ctx.setLineDash(warp ? [] : [6 / scale, 4 / scale]);
      ctx.stroke();
    } else {
      ctx.setLineDash([6 / scale, 4 / scale]);
      ctx.beginPath();
      ctx.moveTo(frame.quad.nw.x, frame.quad.nw.y);
      for (const key of ["ne", "se", "sw"]) ctx.lineTo(frame.quad[key].x, frame.quad[key].y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const size = 11 / scale;
    const square = (p, fill, stroke) => {
      this.roundRectPath(ctx, p.x - size / 2, p.y - size / 2, size, size, 3 / scale);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.stroke();
    };
    if (warp) {
      // Tangent handles: lines from each corner/edge point to its neighbours.
      ctx.strokeStyle = "rgba(255,212,92,.6)";
      ctx.beginPath();
      for (const [a, b] of [[0, 1], [0, 4], [3, 2], [3, 7], [12, 8], [12, 13], [15, 11], [15, 14]]) {
        ctx.moveTo(mesh[a].x, mesh[a].y);
        ctx.lineTo(mesh[b].x, mesh[b].y);
      }
      ctx.stroke();
      mesh.forEach((p, index) => {
        const corner = [0, 3, 12, 15].includes(index);
        if (corner) square(p, "rgba(20,16,30,.92)", "rgba(255,143,163,.95)");
        else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, size * 0.4, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(255,212,92,.35)";
          ctx.fill();
          ctx.strokeStyle = "rgba(255,212,92,.95)";
          ctx.stroke();
        }
      });
      ctx.restore();
      return;
    }
    const accent = this.resizeTransformMode !== "free";
    for (const point of frameHandlePoints(frame.quad, this.transformHitOptions().rotateOffset)) {
      if (point.handle === "rotate") {
        ctx.beginPath();
        ctx.moveTo(point.anchor.x, point.anchor.y);
        ctx.lineTo(point.x, point.y);
        ctx.strokeStyle = "rgba(255,212,92,.72)";
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(point.x, point.y, size * 0.55, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,212,92,.20)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,212,92,.95)";
        ctx.stroke();
      } else {
        square(point, accent ? "rgba(255,212,92,.22)" : "rgba(20,16,30,.92)", accent ? "rgba(255,212,92,.95)" : "rgba(255,143,163,.95)");
      }
    }
    // Reference point (rotation / Alt-scale center).
    const center = quadCenter(frame.quad);
    ctx.beginPath();
    ctx.arc(center.x, center.y, size * 0.35, 0, Math.PI * 2);
    ctx.moveTo(center.x - size * 0.7, center.y);
    ctx.lineTo(center.x + size * 0.7, center.y);
    ctx.moveTo(center.x, center.y - size * 0.7);
    ctx.lineTo(center.x, center.y + size * 0.7);
    ctx.strokeStyle = "rgba(212,216,234,.9)";
    ctx.stroke();
    ctx.restore();
  }

  drawBboxOverlay(ctx) {
    const stage = this.visibleWorldRect();
    ctx.save();
    ctx.fillStyle = "rgba(13,15,23,.62)";
    ctx.beginPath();
    ctx.rect(stage.x, stage.y, stage.width, stage.height);
    ctx.rect(this.bbox.x, this.bbox.y, this.bbox.width, this.bbox.height);
    ctx.fill("evenodd");
    ctx.restore();
  }

  visibleWorldRect() {
    const size = this.getStageViewportSize();
    const x = -this.view.x / this.view.scale;
    const y = -this.view.y / this.view.scale;
    return {
      x,
      y,
      width: size.width / this.view.scale,
      height: size.height / this.view.scale,
    };
  }

  roundRectPath(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  drawShapeDraft(ctx) {
    if (!this.shapeDraft) return;
    ctx.save();
    ctx.globalAlpha = this.opacity;
    ctx.fillStyle = this.activeLayer?.type === "mask" ? MASK_OVERLAY_COLOR : this.shapeComposite === "destination-out" ? "rgba(255,255,255,.75)" : this.fg;
    this.shapePath(ctx, this.shapeDraft);
    ctx.fill();
    ctx.restore();
  }

  drawLassoDraft(ctx) {
    if (this.lassoPoints.length < 2) return;
    ctx.save();
    ctx.fillStyle = "rgba(90,175,255,.2)";
    ctx.strokeStyle = "rgba(90,175,255,1)";
    ctx.lineWidth = 1.5 / this.view.scale;
    ctx.beginPath();
    this.lassoPoints.forEach((p, index) => {
      if (index === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    if (this.lassoPoints.length > 2) {
      ctx.closePath();
      ctx.fill();
    }
    ctx.stroke();
    ctx.restore();
  }

  drawToolPreview(ctx) {
    if (!this.hoverPoint || this.hoverPointerType !== "mouse" || !["brush", "eraser", "mask"].includes(this.tool)) return;
    const radius = this.brushSize / 2;
    const point = this.hoverPoint;
    ctx.save();
    ctx.globalAlpha = this.isPointerDown ? 0 : 0.22;
    ctx.fillStyle = this.tool === "eraser" ? "rgba(255,71,87,.65)" : this.tool === "mask" || this.activeLayer?.type === "mask" ? "#ff8fa3" : this.fg;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1 / this.view.scale;
    ctx.strokeStyle = "rgba(0,0,0,1)";
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,.82)";
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius + 1 / this.view.scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  bboxHandlePoints() {
    const x = this.bbox.x;
    const y = this.bbox.y;
    const w = this.bbox.width;
    const h = this.bbox.height;
    return [
      { x, y },
      { x: x + w / 2, y },
      { x: x + w, y },
      { x, y: y + h / 2 },
      { x: x + w, y: y + h / 2 },
      { x, y: y + h },
      { x: x + w / 2, y: y + h },
      { x: x + w, y: y + h },
    ];
  }

  renderLayerList() {
    const scrollTop = this.layerList?.scrollTop || 0, scrollLeft = this.layerList?.scrollLeft || 0;
    this.thumbnailRenderQueue = [];
    this.normalizeLayerOrder();
    if (!this.maskLayerList || !this.rasterLayerList) {
      this.layerList.innerHTML = "";
      this.maskLayerList = document.createElement("div");
      this.maskLayerList.className = "vnccs-uc-layer-group";
      this.rasterLayerList = document.createElement("div");
      this.rasterLayerList.className = "vnccs-uc-layer-group";
      this.layerList.append(this.maskLayerList, this.rasterLayerList);
    }
    this.maskLayerList.innerHTML = "";
    this.rasterLayerList.innerHTML = "";
    const masks = this.layers.filter((layer) => layer.type === "mask");
    const rasters = this.layers.filter((layer) => layer.type !== "mask");
    this.maskLayerList.append(this.createLayerGroupHead("Masks", masks.length, "mask"));
    for (const layer of masks) this.maskLayerList.append(this.createLayerRow(layer));
    this.rasterLayerList.append(this.createLayerGroupHead("Image Layers", rasters.length, "raster"));
    for (const layer of rasters) this.rasterLayerList.append(this.createLayerRow(layer));
    if (!rasters.length) this.rasterLayerList.append(this.createLayerGroupEmpty("No raster layers"));
    this.attachLayerGroupDrop(this.maskLayerList, "mask");
    this.attachLayerGroupDrop(this.rasterLayerList, "raster");
    this.syncActiveLayerControls();
    this.layerList.scrollTop = scrollTop; this.layerList.scrollLeft = scrollLeft;
  }

  createLayerGroupHead(label, count, type) {
    const head = document.createElement("div");
    head.className = `vnccs-uc-layer-group-head ${type === "mask" ? "mask" : ""}`;
    head.innerHTML = `<span>${this._escape(label)}</span>`;
    if (type === "mask") {
      const add = this._button(UI_ICONS.plus, "vnccs-uc-icon", () => {
        if (!this.editingBlocked && !this._disposed) this.addLayer("mask");
      }, "Add mask layer");
      add.setAttribute("aria-label", "Add mask layer");
      head.append(add);
    } else {
      const badge = document.createElement("span");
      badge.textContent = count;
      head.append(badge);
    }
    return head;
  }

  createLayerGroupEmpty(label) {
    const empty = document.createElement("div");
    empty.className = "vnccs-uc-layer-group-empty";
    empty.textContent = label;
    return empty;
  }

  attachLayerGroupDrop(group, type) {
    group.ondragover = (e) => {
      const source = this.layers.find((layer) => layer.id === (this.dragLayerId || e.dataTransfer.getData("text/plain")));
      if (!source || (source.type === "mask") !== (type === "mask")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    };
    group.ondrop = (e) => {
      const sourceId = this.dragLayerId || e.dataTransfer.getData("text/plain");
      const source = this.layers.find((layer) => layer.id === sourceId);
      if (!source || (source.type === "mask") !== (type === "mask")) return;
      if (e.target !== group && e.target.closest?.(".vnccs-uc-layer")) return;
      e.preventDefault();
      const sameTypeLayers = this.layers.filter((layer) => (layer.type === "mask") === (type === "mask"));
      this.reorderLayer(sourceId, sameTypeLayers[sameTypeLayers.length - 1]?.id, "after");
    };
  }

  createLayerRow(layer) {
    const row = document.createElement("div");
    row.className = `vnccs-uc-layer ${layer.id === this.activeLayerId ? "active" : ""} ${layer.locked ? "locked" : ""} ${layer.visible ? "" : "hidden-layer"}`;
    row.draggable = true;
    row.dataset.layerId = layer.id;
    row.dataset.layerType = layer.type;
    const thumb = document.createElement("canvas");
    thumb.className = "vnccs-uc-thumb";
    thumb.title = layer.visible ? "Hide layer" : "Show layer";
    thumb.width = 68;
    thumb.height = 68;
    this.drawLayerThumbnailPlaceholder(thumb, layer);
    this.queueLayerThumbnailRender(thumb, layer);
    const label = document.createElement("div");
    label.innerHTML = `<div class="vnccs-uc-layer-name">${this._escape(layer.name)}</div><div class="vnccs-uc-layer-type">${layer.type}${layer.visible ? "" : " hidden"}</div>`;
    const lock = this._button(layer.locked ? UI_ICONS.lock : UI_ICONS.unlock, "vnccs-uc-icon", null, layer.locked ? "Unlock layer" : "Lock layer");
    lock.dataset.layerLock = "";
    const del = this._button(UI_ICONS.trash, "vnccs-uc-icon danger", null, "Delete layer");
    if (layer.type === "pose") {
      const edit = this._button(POSE_ICON, "vnccs-uc-icon vnccs-uc-layer-edit-pose", null, "Edit pose");
      edit.addEventListener("click", (e) => { e.stopPropagation(); this.editPoseLayer(layer); });
      edit.addEventListener("dblclick", (e) => e.stopPropagation());
      row.append(thumb, label, edit, lock, del);
    } else row.append(thumb, label, lock, del);
    row.addEventListener("click", () => this.setActiveLayer(layer.id));
    row.addEventListener("dragstart", (e) => {
      this.activeLayerId = layer.id;
      this.dragLayerId = layer.id;
      row.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", layer.id);
    });
    row.addEventListener("dragend", () => {
      this.dragLayerId = null;
      row.classList.remove("dragging", "drop-before", "drop-after");
      this.clearLayerDropMarkers();
    });
    row.addEventListener("dragover", (e) => {
      const source = this.layers.find((item) => item.id === (this.dragLayerId || e.dataTransfer.getData("text/plain")));
      if (!source || source.type !== layer.type) {
        e.dataTransfer.dropEffect = "none";
        return;
      }
      e.preventDefault();
      const placement = this.getLayerDropPlacement(row, e.clientY);
      this.markLayerDropTarget(row, placement);
      e.dataTransfer.dropEffect = "move";
    });
    row.addEventListener("dragleave", () => row.classList.remove("drop-before", "drop-after"));
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      const sourceId = this.dragLayerId || e.dataTransfer.getData("text/plain");
      const placement = this.getLayerDropPlacement(row, e.clientY);
      this.reorderLayer(sourceId, layer.id, placement);
    });
    label.addEventListener("dblclick", async (e) => {
      e.stopPropagation();
      const next = await this.promptInWidget("Rename Layer", "Layer name", layer.name);
      if (next !== null && !this.editingBlocked && !this._disposed && this.layers.includes(layer)) {
        layer.name = String(next).trim() || layer.name;
        layer.nameSource = "user"; // auto naming never replaces a name the user typed
        this.updateLayerRow(row, layer);
        this.syncLightStateToWidget();
      }
    });
    thumb.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.transformDraft) {
        this.setStatus("Apply or cancel the active transform first", true);
        return;
      }
      layer.visible = !layer.visible;
      if (this.tool === "pose" && layer.id === this.activeLayerId) void this.activatePoseTool(false);
      this.updateLayerRow(row, layer);
      this.requestRender();
      this.syncLightStateToWidget();
    });
    thumb.addEventListener("dblclick", (e) => e.stopPropagation());
    lock.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.transformDraft) {
        this.setStatus("Apply or cancel the active transform first", true);
        return;
      }
      layer.locked = !layer.locked;
      if (this.tool === "pose" && layer.id === this.activeLayerId) void this.activatePoseTool(false);
      this.requestRender();
      this.updateLayerRow(row, layer);
      this.syncLightStateToWidget();
    });
    lock.addEventListener("dblclick", (e) => e.stopPropagation());
    del.addEventListener("click", (e) => { e.stopPropagation(); this.deleteLayer(layer.id); });
    del.addEventListener("dblclick", (e) => e.stopPropagation());
    return row;
  }

  updateLayerRow(row, layer) {
    if (!row || !layer) return;
    row.classList.toggle("active", layer.id === this.activeLayerId);
    row.classList.toggle("locked", !!layer.locked);
    row.classList.toggle("hidden-layer", !layer.visible);
    const thumb = row.querySelector(".vnccs-uc-thumb");
    if (thumb instanceof HTMLCanvasElement) {
      thumb.title = layer.visible ? "Hide layer" : "Show layer";
      this.drawLayerThumbnailPlaceholder(thumb, layer);
      this.queueLayerThumbnailRender(thumb, layer);
    }
    const name = row.querySelector(".vnccs-uc-layer-name");
    if (name) name.textContent = layer.name;
    const type = row.querySelector(".vnccs-uc-layer-type");
    if (type) type.textContent = `${layer.type}${layer.visible ? "" : " hidden"}`;
    const lock = row.querySelector("[data-layer-lock]") || row.querySelectorAll(".vnccs-uc-icon")[0];
    if (lock) {
      lock.innerHTML = layer.locked ? UI_ICONS.lock : UI_ICONS.unlock;
      lock.title = layer.locked ? "Unlock layer" : "Lock layer";
      lock.classList.toggle("locked", !!layer.locked);
    }
  }

  refreshLayerRow(layerId) {
    if (!layerId) return;
    const layer = this.layers.find((item) => item.id === layerId);
    const row = this.layerList.querySelector(`[data-layer-id="${layerId}"]`);
    if (layer && row) this.updateLayerRow(row, layer);
  }

  drawLayerThumbnailPlaceholder(canvas, layer) {
    const ctx = canvas.getContext("2d");
    const size = canvas.width;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.filter = layer.visible ? "none" : "grayscale(1)";
    this.drawCheckerboard(ctx, size, 5);
    ctx.fillStyle = layer.type === "mask" ? "rgba(255,143,163,.28)" : "rgba(255,255,255,.12)";
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (!layer.visible) this.drawHiddenSlash(ctx, size);
  }

  queueLayerThumbnailRender(canvas, layer) {
    this.thumbnailRenderQueue.push({ canvas, layer, layerId: layer.id });
    if (this.thumbnailRenderQueued) return;
    this.thumbnailRenderQueued = true;
    this.scheduleLayerThumbnailFlush();
  }

  scheduleLayerThumbnailFlush() {
    const run = () => this.flushLayerThumbnailQueue();
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 1000 });
    else window.setTimeout(run, 0);
  }

  flushLayerThumbnailQueue() {
    const started = performance.now();
    while (this.thumbnailRenderQueue.length && performance.now() - started < 6) {
      const item = this.thumbnailRenderQueue.shift();
      if (!item?.canvas?.isConnected || !this.layers.includes(item.layer) || item.layer.id !== item.layerId) continue;
      this.drawLayerThumbnail(item.canvas, item.layer);
    }
    if (this.thumbnailRenderQueue.length) {
      this.scheduleLayerThumbnailFlush();
      return;
    }
    this.thumbnailRenderQueued = false;
  }

  setActiveLayer(layerId) {
    if (!layerId || !this.layers.some(layer => layer.id === layerId)) return;
    if (this.transformDraft && this.transformDraft.layerId !== layerId) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    this.poseEditor?.commit();
    if (this.activeLayerId !== layerId && this._mcpRevision !== undefined) this._mcpRevision++;
    this.activeLayerId = layerId;
    if (this.tool === "sam" && this.sam.error) {
      this.sam.status = "";
      this.sam.error = false;
    }
    this.syncPoseToolToActiveLayer();
    this.updateLayerListActiveState();
    this.syncActiveLayerControls();
    this.requestRender();
  }

  updateLayerListActiveState() {
    this.layerList.querySelectorAll(".vnccs-uc-layer").forEach((row) => {
      row.classList.toggle("active", row.dataset.layerId === this.activeLayerId);
      const layer = this.layers.find((item) => item.id === row.dataset.layerId);
      row.classList.toggle("locked", !!layer?.locked);
    });
  }

  clearLayerDropMarkers() {
    this.layerList.querySelectorAll(".drop-before,.drop-after").forEach((el) => {
      el.classList.remove("drop-before", "drop-after");
    });
  }

  getLayerDropPlacement(row, clientY) {
    const rect = row.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2 ? "before" : "after";
  }

  markLayerDropTarget(row, placement) {
    this.clearLayerDropMarkers();
    row.classList.add(placement === "before" ? "drop-before" : "drop-after");
  }

  reorderLayer(sourceId, targetId, placement = "before") {
    if (!sourceId || !targetId || sourceId === targetId) return;
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    const from = this.layers.findIndex((l) => l.id === sourceId);
    const target = this.layers.findIndex((l) => l.id === targetId);
    if (from < 0 || target < 0) return;
    if ((this.layers[from].type === "mask") !== (this.layers[target].type === "mask")) {
      this.setStatus("Masks and raster layers stay in separate sections", true);
      return;
    }
    const [layer] = this.layers.splice(from, 1);
    let to = this.layers.findIndex((l) => l.id === targetId);
    if (placement === "after") to += 1;
    this.layers.splice(Math.max(0, Math.min(this.layers.length, to)), 0, layer);
    this.activeLayerId = layer.id;
    this.syncPoseToolToActiveLayer();
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
  }

  drawLayerThumbnail(canvas, layer) {
    const ctx = canvas.getContext("2d");
    const size = canvas.width;
    ctx.clearRect(0, 0, size, size);
    const base = this.getLayerThumbnailCanvas(layer, size);
    ctx.save();
    ctx.filter = layer.visible ? "none" : "grayscale(1)";
    ctx.drawImage(base, 0, 0);
    ctx.restore();
    if (!layer.visible) this.drawHiddenSlash(ctx, size);
  }

  getLayerThumbnailCanvas(layer, size) {
    if (layer._thumbCache && layer._thumbCache.width === size && layer._thumbCache.height === size) {
      return layer._thumbCache;
    }
    const thumb = document.createElement("canvas");
    thumb.width = size;
    thumb.height = size;
    const ctx = thumb.getContext("2d");
    this.drawCheckerboard(ctx, size, 5);
    const worldRect = this.getLayerWorldBounds(layer);
    const crop = worldRect ? { ...worldRect, x: worldRect.x - this.origin.x, y: worldRect.y - this.origin.y } : null;
    if (!crop) {
      ctx.fillStyle = layer.type === "mask" ? "rgba(255,143,163,.38)" : "rgba(255,255,255,.18)";
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size * 0.17, 0, Math.PI * 2);
      ctx.fill();
      layer._thumbCache = thumb;
      return thumb;
    }
    const scale = Math.max(size / crop.width, size / crop.height);
    const w = Math.max(1, crop.width * scale);
    const h = Math.max(1, crop.height * scale);
    const x = (size - w) / 2;
    const y = (size - h) / 2;
    if (layer.type === "mask") {
      const tint = document.createElement("canvas");
      tint.width = crop.width;
      tint.height = crop.height;
      const tintCtx = tint.getContext("2d");
      tintCtx.drawImage(layer.canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      tintCtx.globalCompositeOperation = "source-in";
      tintCtx.fillStyle = MASK_OVERLAY_COLOR;
      tintCtx.fillRect(0, 0, crop.width, crop.height);
      ctx.drawImage(tint, x, y, w, h);
    } else {
      ctx.globalAlpha = layer.opacity;
      this.drawRasterLayerToWorldRect(ctx, layer, worldRect, { x, y, width: w, height: h });
      ctx.globalAlpha = 1;
    }
    layer._thumbCache = thumb;
    return thumb;
  }

  drawHiddenSlash(ctx, size) {
    ctx.save();
    ctx.strokeStyle = "#ff4757";
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(size * 0.16, size * 0.84);
    ctx.lineTo(size * 0.84, size * 0.16);
    ctx.stroke();
    ctx.restore();
  }

  drawCheckerboard(ctx, size, cell = 5) {
    ctx.fillStyle = "hsl(220 12% 10%)";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "hsl(220 12% 16%)";
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        if (((x / cell) + (y / cell)) % 2 === 0) ctx.fillRect(x, y, cell, cell);
      }
    }
  }

  syncActiveLayerControls() {
    if (this.panorama) this.updatePanoramaControls();
    this.renderToolSettings();
    const layer = this.activeLayer;
    if (!this.layerSubhead || !layer) return;
    const blend = this.layerSubhead.querySelector('[data-layer-control="blendMode"]');
    const opacity = this.layerSubhead.querySelector('[data-layer-control="opacity"]');
    const opacityValue = this.layerSubhead.querySelector(".vnccs-uc-layer-opacity-value");
    if (blend) blend.value = layer.blendMode || "source-over";
    if (opacity) opacity.value = layer.opacity;
    if (opacityValue) opacityValue.textContent = `${Math.round(layer.opacity * 100)}%`;
  }

  deleteLayer(id, options) {
    if (this.editingBlocked || this._disposed) return;
    if (this.panorama?.settings.baseLayerId === id) {
      return this.deletePanoramaLayer(id, options);
    }
    const layer = this.layers.find(layer => layer.id === id);
    if (!layer || (this.layers.length <= 1 && layer.type !== "mask")) return;
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    this.poseEditor?.commit();
    // Every delete is undoable: the snapshot clones pixels, so undo restores
    // the removed layer exactly (raster and mask layers included).
    this.recordHistoryBefore();
    if (this.poseEditor?.layer?.id === id) this.poseEditor.release();
    this.layers = this.layers.filter((l) => l.id !== id);
    this.normalizeLayerOrder();
    if (this.activeLayerId === id) {
      this.activeLayerId = this.layers[0]?.id || null;
      this.syncPoseToolToActiveLayer();
    }
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
  }

  duplicateActiveLayer() {
    return this.duplicateLayer(this.activeLayer);
  }

  // Duplicates any layer (context-menu target or the active one); still exactly
  // ONE addLayer history entry per duplicated layer.
  duplicateLayer(layer) {
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    if (!layer) return;
    this.panorama?.commitLayer(layer);
    const previousActiveLayerId = this.activeLayerId;
    this.poseEditor?.commit();
    const copy = {
      id: uid(),
      name: `${layer.name} Copy`,
      type: layer.type,
      pose: serializePose(layer.pose),
      visible: layer.visible,
      locked: false,
      opacity: layer.opacity,
      blendMode: layer.blendMode || "source-over",
      canvas: this._createCanvas(),
    };
    this.configureImageContext(copy.canvas.getContext("2d")).drawImage(layer.canvas, 0, 0);
    if (this.panorama) {
      copy.panoramaCanvas = this.cloneCanvas(layer.panoramaCanvas);
      copy._panoramaBefore = this.cloneCanvas(layer._panoramaBefore);
    }
    if (layer.hiresCanvas && layer.hiresRect) {
      copy.hiresCanvas = this.cloneCanvas(layer.hiresCanvas);
      copy.hiresRect = { ...layer.hiresRect };
    }
    this.invalidateLayerCaches(copy);
    if (this.panorama) copy._panoramaDirty = false;
    const index = this.layers.findIndex((l) => l.id === layer.id);
    this.layers.splice(Math.max(0, index), 0, copy);
    this.activeLayerId = copy.id;
    this.syncPoseToolToActiveLayer();
    this.pushHistoryEntry({ kind: "addLayer", layer: copy, previousActiveLayerId });
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
  }

  moveActiveLayer(direction) {
    // Strict active-id lookup, exactly as before the refactor (no layers[0] fallback).
    const layer = this.layers.find((l) => l.id === this.activeLayerId);
    if (!layer) return;
    return this.moveLayerOrder(layer, direction);
  }

  // Moves any layer within its same-type (raster vs mask) section; deliberately
  // NO history entry, same as the header icon buttons always behaved.
  moveLayerOrder(layer, direction) {
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    if (!layer) return;
    const index = this.layers.findIndex((l) => l.id === layer.id);
    if (index < 0) return;
    const sameType = this.layers
      .map((item, itemIndex) => ({ item, itemIndex }))
      .filter((entry) => (entry.item.type === "mask") === (layer.type === "mask"));
    const localIndex = sameType.findIndex((entry) => entry.itemIndex === index);
    const nextLocalIndex = Math.max(0, Math.min(sameType.length - 1, localIndex + direction));
    const nextIndex = sameType[nextLocalIndex]?.itemIndex ?? index;
    if (nextIndex === index) return;
    const [moved] = this.layers.splice(index, 1);
    this.layers.splice(nextIndex, 0, moved);
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
  }

  async confirmFlattenLayers() {
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    if (this.layers.length <= 1) {
      this.setStatus("There is only one layer");
      return;
    }
    const documentRevision = this._documentRevision;
    const confirmed = await this.confirmInWidget(
      "Flatten Layers",
      "All visible raster layers will be flattened into one master layer. All other layers will be removed and an empty mask layer will be created. Undo (Ctrl+Z) brings them back.",
      "Flatten"
    );
    if (!confirmed || this.editingBlocked || this._disposed || this._isRestoring || documentRevision !== this._documentRevision) return;
    this.flattenLayersToMaster();
  }

  drawFlattenedLayers(ctx, layers = this.layers) {
    // Shared per-layer draw semantics for flattenLayersToMaster and for the
    // Save to output composite (hi-res layers included).
    const worldRect = { x: this.origin.x, y: this.origin.y, width: this.size.width, height: this.size.height };
    const destRect = { x: 0, y: 0, width: this.size.width, height: this.size.height };
    for (const layer of [...layers].reverse()) {
      if (!layer.visible || !isImageLayer(layer)) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.blendMode || "source-over";
      if (layer.hiresCanvas && layer.hiresRect) {
        this.drawRasterLayerToWorldRect(ctx, layer, worldRect, destRect, false);
      } else {
        ctx.drawImage(layer.canvas, 0, 0);
      }
      ctx.restore();
    }
  }

  flattenLayersToMaster() {
    // shortcut: the master uses the backing bounds; widen them before supporting off-canvas native layers.
    if (!this.panorama && this.layers.some(layer => {
      if (!layer.visible || !isImageLayer(layer) || !layer.hiresCanvas || !layer.hiresRect) return false;
      const rect = this.normalizeLayerWorldRect(layer.hiresRect);
      return rect.x < this.origin.x || rect.y < this.origin.y || rect.x + rect.width > this.origin.x + this.size.width
        || rect.y + rect.height > this.origin.y + this.size.height;
    })) {
      this.setStatus("Cannot flatten layers outside the current canvas area. Move those layers inside it first.", true);
      return;
    }
    this.poseEditor?.release();
    this.recordHistoryBefore();
    const panoramaComposite = this.panorama?.composite();
    const panoramaBase = this.panorama && this.layers.find(layer => layer.id === this.panorama.settings.baseLayerId);
    const master = {
      id: uid(),
      name: "Master Layer",
      type: "raster",
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: "source-over",
      canvas: this._createCanvas(),
    };
    const ctx = this.configureImageContext(master.canvas.getContext("2d"), false);
    this.drawFlattenedLayers(ctx);
    this.invalidateLayerCaches(master);
    this.layers = [master];
    if (panoramaComposite) {
      master.panoramaCanvas = panoramaComposite;
      if (panoramaBase) { panoramaBase.visible = false; this.layers.push(panoramaBase); }
      this.panorama.project();
    }
    this.activeLayerId = master.id;
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    this.setStatus("Layers flattened to Master Layer");
  }

  async importFile(file, { panorama, expectedRevision } = {}) {
    if (this.editingBlocked || this._isRestoring || this._disposed) return;
    if (!file) return;
    const importRevision = this._importRevision = (this._importRevision || 0) + 1;
    this._panoramaImportClose?.();
    if (this.transformDraft) {
      this.setStatus("Apply or cancel the active transform first", true);
      return;
    }
    const url = URL.createObjectURL(file);
    let img;
    try { img = await this.loadImage(url); }
    catch (error) {
      if (!this._disposed && !this._isRestoring && importRevision === this._importRevision) this.setStatus(`Image import failed: ${error.message || error}`, true);
      return;
    }
    finally { URL.revokeObjectURL(url); this.fileInput.value = ""; }
    if (expectedRevision !== undefined && expectedRevision !== this._mcpRevision) return;
    if (this._disposed || this._isRestoring || this.editingBlocked || importRevision !== this._importRevision) return;
    if (!this.panorama && (panorama === true || isPanoramaCandidate(img.width, img.height))) {
      const choice = panorama === undefined ? await this.choosePanoramaImport(img) : panorama ? "panorama" : "image";
      if (choice === "cancel" || this._disposed || this._isRestoring || this.editingBlocked || importRevision !== this._importRevision) return;
      if (choice === "panorama") {
        if (this.isStagingActive() || this.sam.busy) { this.setStatus("Finish generation and segmentation before entering panorama mode", true); return; }
        try { await this.importPanorama(img, file.name.replace(/\.[^.]+$/, "")); }
        catch (error) { this.setStatus(`Panorama import failed: ${error.message || error}`, true); }
        return;
      }
    }
    if (!this.ensureWorldBounds(this.bbox.x + img.width, this.bbox.y + img.height, 128)) return;
    if (!this.ensureWorldBounds(this.bbox.x, this.bbox.y, 128)) return;
    const layer = this.addLayer("raster", file.name.replace(/\.[^.]+$/, ""), true, true);
    const ctx = this.configureImageContext(layer.canvas.getContext("2d"));
    if (this.panorama) {
      const side = Math.min(4096, this.panorama.settings.width, Math.max(img.width, img.height));
      const patch = this._createCanvas(side, side);
      const fit = this.getImageFitInRect(img, { x: 0, y: 0, width: side, height: side });
      patch.getContext("2d").drawImage(img, fit.x, fit.y, fit.width, fit.height);
      layer.panoramaCanvas = this.panorama.surfaceFromView(patch);
      this.panorama.projectLayer(layer);
    } else ctx.drawImage(img, this.bbox.x - this.origin.x, this.bbox.y - this.origin.y);
    this.invalidateLayerCaches(layer);
    if (this.panorama) layer._panoramaDirty = false;
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    maybeAutoNameLayer(this, layer);
  }

  loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  fitView() {
    this.centerBbox(true);
    this.render();
  }

  // 100% zoom around the middle of the stage.
  resetZoom() {
    const size = this.getStageViewportSize();
    const cx = size.width / 2;
    const cy = size.height / 2;
    const worldX = (cx - this.view.x) / this.view.scale;
    const worldY = (cy - this.view.y) / this.view.scale;
    this.view.scale = 1;
    this.intendedScale = 1;
    this.activeSnapPoint = null;
    this.view.x = cx - worldX;
    this.view.y = cy - worldY;
    this.render();
  }

  updateZoomResetButton() {
    if (this.zoomResetBtn) this.zoomResetBtn.hidden = Math.abs(this.view.scale - 1) < 0.005;
  }

  centerBbox(allowZoomOut = false, rect = this.bbox, maxScale = 1) {
    const size = this.getStageViewportSize();
    if (!size.width || !size.height) return;
    let safeLeft = STAGE_FIT_PADDING_PX;
    const safeRight = STAGE_FIT_PADDING_PX;
    const safeTop = STAGE_FIT_PADDING_PX;
    const safeBottom = STAGE_FIT_PADDING_PX;
    const stageRect = this.stageWrap?.getBoundingClientRect?.();
    const toolsRect = this.tools?.getBoundingClientRect?.();
    if (stageRect?.width && toolsRect?.width) {
      const stageScaleX = size.width / stageRect.width;
      const toolsRight = (toolsRect.right - stageRect.left) * stageScaleX;
      safeLeft = Math.max(safeLeft, toolsRight + STAGE_FIT_PADDING_PX);
    }
    const safeWidth = Math.max(1, size.width - safeLeft - safeRight);
    const safeHeight = Math.max(1, size.height - safeTop - safeBottom);
    if (allowZoomOut) {
      const fitScale = Math.min(
        safeWidth / rect.width,
        safeHeight / rect.height,
        maxScale
      );
      this.view.scale = this.constrainStageScale(fitScale);
      this.intendedScale = this.view.scale;
      this.activeSnapPoint = null;
    }
    this.view.x = safeLeft + safeWidth / 2 - (rect.x + rect.width / 2) * this.view.scale;
    this.view.y = safeTop + safeHeight / 2 - (rect.y + rect.height / 2) * this.view.scale;
  }

  makeExportCanvas(type, inferenceSize = this.getInferenceSize(), options = {}) {
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(inferenceSize.width));
    out.height = Math.max(1, Math.round(inferenceSize.height));
    const ctx = this.getReadbackContext(out);
    if (type === "image" && options.fillBackground) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, out.width, out.height);
    }
    for (const layer of [...this.layers].reverse()) {
      if (!layer.visible) continue;
      if (type === "image" && !isImageLayer(layer)) continue;
      if (type === "mask" && layer.type !== "mask") continue;
      ctx.save();
      ctx.globalAlpha = type === "image" ? layer.opacity : 1;
      ctx.globalCompositeOperation = type === "image" ? (layer.blendMode || "source-over") : "source-over";
      if (type === "image" && layer === options.replaceLayer) {
        // Composite a temporary pose (or the scene without it) in the real layer stack.
        if (options.replacement) ctx.drawImage(options.replacement, 0, 0, out.width, out.height);
      } else if (type === "image") {
        this.drawRasterLayerToWorldRect(ctx, layer, this.bbox, { x: 0, y: 0, width: out.width, height: out.height });
      } else {
        ctx.drawImage(
          layer.canvas,
          this.bbox.x - this.origin.x,
          this.bbox.y - this.origin.y,
          Math.max(1, Math.round(this.bbox.width)),
          Math.max(1, Math.round(this.bbox.height)),
          0,
          0,
          out.width,
          out.height
        );
      }
      ctx.restore();
    }
    if (type === "image" && options.forceOpaqueContentAlpha) {
      const imageData = ctx.getImageData(0, 0, out.width, out.height);
      const data = imageData.data;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 8) data[i + 3] = 255;
      }
      ctx.putImageData(imageData, 0, 0);
    }
    if (type === "mask") this.sanitizeMaskCanvas(out);
    return out;
  }

  sanitizeMaskCanvas(canvas) {
    const ctx = this.getReadbackContext(canvas);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      data[i] = alpha > 0 ? 255 : 0;
      data[i + 1] = alpha > 0 ? 255 : 0;
      data[i + 2] = alpha > 0 ? 255 : 0;
      data[i + 3] = alpha;
    }
    ctx.putImageData(imageData, 0, 0);
  }

  makeAlphaMaskCanvasFromImage(img, width, height, options = {}) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = this.getReadbackContext(canvas);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      const luminance = Math.max(data[i], data[i + 1], data[i + 2]);
      const maskAlpha = alpha < 255 ? alpha : luminance;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = maskAlpha > 8 ? maskAlpha : 0;
    }
    ctx.putImageData(imageData, 0, 0);
    if (options.clearEdgeConnected) this.clearEdgeConnectedMaskAlpha(canvas, options.preserveCanvas || null);
    return canvas;
  }

  clearEdgeConnectedMaskAlpha(canvas, preserveCanvas = null) {
    const ctx = this.getReadbackContext(canvas, false);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { data, width, height } = imageData;
    const total = width * height;
    const visited = new Uint8Array(total);
    let preserveData = null;
    if (preserveCanvas) {
      const preserve = document.createElement("canvas");
      preserve.width = width;
      preserve.height = height;
      const preserveCtx = this.getReadbackContext(preserve);
      preserveCtx.drawImage(preserveCanvas, 0, 0, width, height);
      preserveData = preserveCtx.getImageData(0, 0, width, height).data;
    }
    const seeds = [];
    const alphaAt = (index) => data[index * 4 + 3];
    const preserveAlphaAt = (index) => preserveData ? preserveData[index * 4 + 3] : 0;
    const pushSeed = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const index = y * width + x;
      if (alphaAt(index) > 8) seeds.push(index);
    };

    for (let x = 0; x < width; x += 1) {
      pushSeed(x, 0);
      pushSeed(x, height - 1);
    }
    for (let y = 1; y < height - 1; y += 1) {
      pushSeed(0, y);
      pushSeed(width - 1, y);
    }

    while (seeds.length) {
      const component = [];
      let hasPreservedPixels = false;
      const start = seeds.pop();
      if (visited[start] || alphaAt(start) <= 8) continue;
      visited[start] = 1;
      const componentStack = [start];
      while (componentStack.length) {
        const index = componentStack.pop();
        component.push(index);
        if (preserveAlphaAt(index) > 8) hasPreservedPixels = true;
        const x = index % width;
        const y = Math.floor(index / width);
        const pushNeighbor = (nx, ny) => {
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
          const next = ny * width + nx;
          if (visited[next] || alphaAt(next) <= 8) return;
          visited[next] = 1;
          componentStack.push(next);
        };
        pushNeighbor(x + 1, y);
        pushNeighbor(x - 1, y);
        pushNeighbor(x, y + 1);
        pushNeighbor(x, y - 1);
      }
      if (!hasPreservedPixels) {
        for (const index of component) data[index * 4 + 3] = 0;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  }

  sanitizeMaskLayer(layer) {
    if (!layer || layer.type !== "mask") return;
    this.sanitizeMaskCanvas(layer.canvas);
  }

  exportCanvas(type, inferenceSize = this.getInferenceSize()) {
    if (this.panorama) return this.panorama.composite(type === "mask" ? "mask" : "raster").toDataURL("image/png");
    return this.makeExportCanvas(type, inferenceSize).toDataURL("image/png");
  }

  makeRasterAlphaCanvas(inferenceSize = this.getInferenceSize()) {
    const out = document.createElement("canvas");
    out.width = Math.max(64, Math.round(inferenceSize.width));
    out.height = Math.max(64, Math.round(inferenceSize.height));
    const ctx = this.getReadbackContext(out);
    for (const layer of [...this.layers].reverse()) {
      if (!layer.visible || !isImageLayer(layer)) continue;
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      this.drawRasterLayerToWorldRect(ctx, layer, this.bbox, { x: 0, y: 0, width: out.width, height: out.height });
      ctx.restore();
    }
    return out;
  }

  makeOutpaintMaskCanvas(userMaskCanvas, inferenceSize = this.getInferenceSize(), settings = this.settings) {
    const out = document.createElement("canvas");
    out.width = Math.max(64, Math.round(inferenceSize.width));
    out.height = Math.max(64, Math.round(inferenceSize.height));
    const ctx = this.getReadbackContext(out);
    if (userMaskCanvas) ctx.drawImage(userMaskCanvas, 0, 0, out.width, out.height);
    this.sanitizeMaskCanvas(out);

    const rasterAlpha = this.makeRasterAlphaCanvas(inferenceSize);
    const maskData = ctx.getImageData(0, 0, out.width, out.height);
    const rasterData = this.getReadbackContext(rasterAlpha, false).getImageData(0, 0, out.width, out.height).data;
    const data = maskData.data;
    for (let i = 0; i < data.length; i += 4) {
      const rasterA = rasterData[i + 3];
      if (rasterA <= 8) {
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = 255;
        data[i + 3] = 255;
      }
    }

    const overlap = Math.max(
      32,
      Math.round((Number(settings.mask_blur) || 0) * 2),
      Math.round((Number(settings.canvas_coherence_edge_size) || 0) * 2)
    );
    if (overlap > 0) {
      const transparent = new Uint8Array(out.width * out.height);
      for (let y = 0; y < out.height; y++) {
        for (let x = 0; x < out.width; x++) {
          const index = y * out.width + x;
          transparent[index] = rasterData[index * 4 + 3] <= 8 ? 1 : 0;
        }
      }
      for (let y = 0; y < out.height; y++) {
        let leftDistance = Infinity;
        for (let x = 0; x < out.width; x++) {
          const index = y * out.width + x;
          if (transparent[index]) leftDistance = 0;
          else if (leftDistance !== Infinity) leftDistance++;
          if (leftDistance > 0 && leftDistance <= overlap) {
            data[index * 4] = 255;
            data[index * 4 + 1] = 255;
            data[index * 4 + 2] = 255;
            data[index * 4 + 3] = 255;
          }
        }
        let rightDistance = Infinity;
        for (let x = out.width - 1; x >= 0; x--) {
          const index = y * out.width + x;
          if (transparent[index]) rightDistance = 0;
          else if (rightDistance !== Infinity) rightDistance++;
          if (rightDistance > 0 && rightDistance <= overlap) {
            data[index * 4] = 255;
            data[index * 4 + 1] = 255;
            data[index * 4 + 2] = 255;
            data[index * 4 + 3] = 255;
          }
        }
      }
      for (let x = 0; x < out.width; x++) {
        let topDistance = Infinity;
        for (let y = 0; y < out.height; y++) {
          const index = y * out.width + x;
          if (transparent[index]) topDistance = 0;
          else if (topDistance !== Infinity) topDistance++;
          if (topDistance > 0 && topDistance <= overlap) {
            data[index * 4] = 255;
            data[index * 4 + 1] = 255;
            data[index * 4 + 2] = 255;
            data[index * 4 + 3] = 255;
          }
        }
        let bottomDistance = Infinity;
        for (let y = out.height - 1; y >= 0; y--) {
          const index = y * out.width + x;
          if (transparent[index]) bottomDistance = 0;
          else if (bottomDistance !== Infinity) bottomDistance++;
          if (bottomDistance > 0 && bottomDistance <= overlap) {
            data[index * 4] = 255;
            data[index * 4 + 1] = 255;
            data[index * 4 + 2] = 255;
            data[index * 4 + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(maskData, 0, 0);
    return out;
  }

  captureGenerationSettings() {
    if (this._isConfigLinked()) this.syncConfigFamily();
    const { loader } = this.normalizeGenerationSettings();
    if ((this.settings.seed_mode || DEFAULT_SEED_MODE) === "randomize") {
      this.settings.seed = this.generateRandomSeed();
      this.syncPromptControls();
    }
    this.flushSettingsToWidget();
    return { settings: this.makeSettingsPayload(), loader, modelBase: this.getModelBase(),
      inferenceSize: this.getInferenceSize(),
      config: this._isConfigLinked() ? resolveConfigDrawSettings(this.node?.graph || app.graph, this.node) : null };
  }

  async draw({ useUploadedReferences = false } = {}) {
    if (this.editingBlocked || this._isRestoring || this._disposed) return;
    if (this.isPointerDown || this.historyGestureActive || this.transformDraft || this.poseEditor?.isGestureActive?.()) {
      this.setStatus("Finish the current edit before generating.", true);
      return;
    }
    this.closeColorMatchPreview?.(true);
    this.poseEditor?.studio?.animationTimeline?.stopPlayback?.();
    if (this.poseEditor?.studio) this.poseEditor.studio._libraryLoadToken = (this.poseEditor.studio._libraryLoadToken || 0) + 1;
    this.poseEditor?.commit();
    clearTimeout(this.poseEditor?.commitTimer);
    this.poseEditor?.flushBackdropSync?.();
    this.panorama?.endCamera();
    this._documentRevision = (this._documentRevision || 0) + 1;
    this._importRevision = (this._importRevision || 0) + 1;
    this._stopRequested = false;
    this._drawDebugId = null;
    this._generationPreparing = true;
    if (this._mcpRevision !== undefined) {
      this._mcpJobId = String((this._mcpJobSequence = (this._mcpJobSequence || 0) + 1));
      this._mcpGenerationProgress = { stage: "preparing", progress: 0, message: "Preparing generation." };
    }
    this.syncInteractionLock();
    try {
      const request = this.captureGenerationSettings();
      if (useUploadedReferences) {
        request.editReferenceOverride = {
          images: this.editReferenceImages(),
          use_layers: this.settings.edit_use_layers_as_reference !== false,
        };
      }
      const preparation = { cancelled: false };
      preparation.stopped = new Promise(resolve => {
        this._cancelGenerationPreparation = () => { preparation.cancelled = true; resolve(); };
      });
      await Promise.race([Promise.all([this.stateUploadPromise, this._assetsReady]), preparation.stopped]);
      if (!this._disposed && !this._stopRequested) {
        this._generationLocked = true;
        this._generationPreparing = false;
        await this.runGeneration({ ...request, preparation });
      }
    } catch (error) {
      this.setStatus(`Generation failed: ${error.message || error}`, true);
    } finally {
      if (this._stopRequested && this._mcpGenerationProgress?.stage !== "cancelled") {
        this._mcpGenerationProgress = { stage: "cancelled", progress: 1, message: "Generation stopped." };
      }
      this._cancelGenerationPreparation = null;
      this._generationPreparing = false;
      this._generationLocked = false;
      this.drawInProgress = false;
      if (this.drawBtn) this.drawBtn.disabled = false;
      this.syncInteractionLock();
    }
  }

  async runGeneration({ settings: requestSettings, loader, modelBase, inferenceSize, config, preparation, editReferenceOverride } = this.captureGenerationSettings()) {
    if (this.drawInProgress) return;
    const prepare = work => preparation ? Promise.race([work, preparation.stopped]) : work;
    const requestDocumentRevision = this._documentRevision || 0;
    const poseLayer = poseGenerationLayer(this);
    let poseRequest = null;
    if (poseLayer) {
      const characterIssue = poseCharacterIssue(this, poseLayer);
      if (characterIssue) {
        // The character reference lives in the pose editor's sidebar: open it there.
        if (!poseLayer.locked) {
          this.editPoseLayer(poseLayer);
          this.poseEditor?.setCharacterOpen(true);
        } else this.setActiveLayer(poseLayer.id);
        this.setStatus(poseLayer.locked ? "Unlock the pose layer to choose a character image." : characterIssue, true);
        return;
      }
      if (!["flux_klein", "qwen_image21"].includes(modelBase)) {
        this.setStatus("Pose layers require Flux Klein or Qwen Edit 2.1. Select a compatible model or hide the pose layer.", true);
        return;
      }
      const preparationKey = () => JSON.stringify([this.bbox,
        this.panorama && [this.panorama.settings.yaw, this.panorama.settings.pitch, this.panorama.settings.roll, this.panorama.settings.fov]]);
      const beforePreparation = preparationKey();
      const preparationDocument = this.panorama;
      this.drawInProgress = true;
      this.drawBtn.disabled = true;
      try {
        this.poseEditor ||= new UniCanvasPoseEditor(this);
        poseRequest = await prepare(this.poseEditor.generation(poseLayer, inferenceSize, requestSettings.positive, preparation));
        if (preparation?.cancelled || this._stopRequested) return;
        if (this._disposed || preparationDocument !== this.panorama || requestDocumentRevision !== (this._documentRevision || 0) || preparationKey() !== beforePreparation) throw new Error("The canvas changed while preparing the pose. Generate again.");
      } catch (error) { this.setStatus(`Pose generation: ${error.message || error}`, true); return; }
      finally { this.drawInProgress = false; this.drawBtn.disabled = false; }
    }
    this.panorama?.commit();
    const requestPanorama = this.panorama;
    const panoramaCamera = this.panorama ? { ...this.panorama.settings } : null;
    // A linked VNCSS Config whose models come from plain loader nodes runs inside UniCanvas with
    // the same files (no ComfyUI queue); anything else still queues the workflow.
    let configOverrides = null;
    if (config) {
      const resolved = config;
      if (resolved.unsupported) {
        this.setStatus(`VNCSS Config: ${resolved.unsupported} - queueing the workflow for this draw.`);
      } else {
        this.drawInProgress = true;
        this.drawBtn.disabled = true;
        try {
          const refs = editReferenceOverride?.images ?? await prepare(loadConfigReferences(resolved.references));
          if (preparation?.cancelled || this._stopRequested) return;
          configOverrides = { ...resolved.settings, edit_reference_images: refs, edit_use_layers_as_reference: editReferenceOverride?.use_layers ?? true };
        } catch (err) {
          this.setStatus(`VNCSS Config references: ${err.message || err} - queueing the workflow for this draw.`);
        } finally {
          this.drawInProgress = false;
          this.drawBtn.disabled = false;
        }
      }
    }
    if (this._disposed || this._stopRequested || requestDocumentRevision !== (this._documentRevision || 0)) return;
    const configLinked = Boolean(config && !configOverrides);
    // A linked config forwards the model/clip/vae tensors through the graph, so the node's own loader
    // asset rules do not apply to this draw and must not block it.
    const validationError = configLinked ? null : loader.validate?.(requestSettings);
    if (validationError) {
      this.setStatus(validationError, true);
      return;
    }
    this.drawInProgress = true;
    const debugId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const requestBbox = { ...this.bbox };
    const outputSize = {
      width: Math.max(64, Math.round(requestBbox.width)),
      height: Math.max(64, Math.round(requestBbox.height)),
    };
    const rasterStats = this.getRasterContentInBboxStats();
    const maskStats = this.getMaskContentInBboxStats();
    const bboxPixels = Math.max(1, Math.round(this.bbox.width) * Math.round(this.bbox.height));
    const hasRaster = rasterStats.nonzeroAlphaPixels > 0;
    const rasterCoversBbox = rasterStats.nonzeroAlphaPixels >= bboxPixels;
    if (!hasRaster && modelBase === "krea2_edit") {
      this.drawInProgress = false;
      this.setStatus("Krea2 Edit requires an image inside the bbox. Import an image and describe the edit.", true);
      return;
    }
    const mode = poseRequest ? "img2img" : !hasRaster ? "txt2img" : rasterCoversBbox ? "inpaint" : "outpaint";
    const qwenInpaint = modelBase === "qwen_image21" && mode === "inpaint";
    const imageCanvas = this.makeExportCanvas("image", inferenceSize, {
      fillBackground: mode === "img2img",
      forceOpaqueContentAlpha: mode === "outpaint" && modelBase !== "qwen_image21",
    });
    const userMaskCanvas = this.makeExportCanvas("mask", qwenInpaint ? outputSize : inferenceSize);
    const maskCanvas = mode === "outpaint" ? this.makeOutpaintMaskCanvas(userMaskCanvas, inferenceSize, requestSettings) : userMaskCanvas;
    const batchSize = Math.max(1, Math.min(99, Math.round(Number(requestSettings.batch_size) || 1)));
    requestSettings.batch_size = batchSize;
    this.setStatus(`Generating ${mode} ${inferenceSize.width}×${inferenceSize.height}${batchSize > 1 ? ` ×${batchSize}` : ""}...`);
    this.updateGenerationProgress({ progress: 0.01, message: "Starting generation", step: 0, steps: Number(requestSettings.steps) || 0 }, true);
    const drawContext = { settings: requestSettings, mode, imageCanvas, maskCanvas, bbox: requestBbox, inferenceSize, outputSize, poseRequest, panoramaCamera, requestPanorama, requestDocumentRevision };
    const drawId = configLinked ? `uc_${Date.now().toString(36)}` : debugId;
    if (configLinked) {
      // External model/clip/vae tensors only exist during graph execution, so the composition is
      // handed to the node as settings.queued_draw and the draw is queued as a normal prompt.
      requestSettings.draw_id = drawId;
      this.settings.draw_id = drawId;
      // Held outside settings: the composition carries MBs of base64 images and must never reach
      // widget.value, which ComfyUI persists in the workflow draft (localStorage quota).
      // stateWidget.serializeValue adds it to the queued prompt only.
      this._queuedDraw = this._buildDrawPayload(drawContext);
      if (editReferenceOverride) this._queuedDraw.edit_reference_override = editReferenceOverride;
      this._queuedDrawSettings = requestSettings;
      // The widget value has to be current before queuePrompt serializes the graph, so the
      // debounced settings sync is flushed synchronously here.
      this.flushSettingsToWidget();
      this.startDrawProgressPolling(drawId);
    } else {
      this.startDrawProgressPolling(debugId);
    }
    this.drawBtn.disabled = true;
    this._stopRequested = false;
    this._drawViaQueue = configLinked;
    this._drawDebugId = drawId;
    this._queuedDrawPromptId = null;
    this.showStopButton(true);
    let performance = "";
    try {
      if (configLinked) {
        let result = null;
        try {
          const queueResponse = await app.queuePrompt(0, 1);
          // The queued prompt id scopes both the failure events and the queue-membership check to
          // this draw, so an unrelated node failure in the same prompt cannot abort it.
          const promptId = await this._queuedPromptId(queueResponse);
          this._queuedDrawPromptId = promptId;
          if (this._stopRequested && promptId) {
            await fetch("/queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ delete: [promptId] }) });
          }
          result = await this._pollForResult(drawId, promptId);
        } finally {
          // The composition is one-shot: once the poll settles (success or failure) the payload must
          // stop travelling with the workflow, otherwise it would re-run the stale draw under the old
          // draw_id on the next plain Queue Prompt.
          this.releaseQueuedDraw();
        }
        await this._stageGeneratedImages(result, maskCanvas, mode, drawContext);
      } else {
        const res = await fetch("/vnccs/unicanvas/draw", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(this._buildDrawPayload({ ...drawContext, includeDebugId: true, debugId, configOverrides })),
        });
        const data = await res.json();
        if (data.cancelled) throw Object.assign(new Error("Generation stopped"), { cancelled: true });
        if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
        performance = data.performance || "";
        await this._stageGeneratedImages(data, maskCanvas, mode, drawContext);
      }
      this.render();
      this.setStatus(`GENERATE complete (${this.stagingItems.length} staged)${performance ? ` - ${performance}` : ""}`);
      this.updateGenerationProgress({ progress: 1, stage: "complete", message: "Complete", step: Number(requestSettings.steps) || 0, steps: Number(requestSettings.steps) || 0 }, true);
    } catch (err) {
      if (err?.cancelled || this._stopRequested) {
        this.setStatus("Generation stopped - VRAM freed");
        this.updateGenerationProgress({ progress: 1, message: "Stopped - VRAM freed", stage: "cancelled" }, true);
      } else {
        this.setStatus(`GENERATE failed: ${err.message || err}`, true);
        this.updateGenerationProgress({ progress: 1, message: `Failed: ${err.message || err}`, stage: "error" }, true);
      }
    } finally {
      this._queuedDrawPromptId = null;
      this.showStopButton(false);
      this.stopDrawProgressPolling();
      this.drawInProgress = false;
      this.drawBtn.disabled = false;
      window.setTimeout(() => {
        if (!this.drawInProgress) this.generationProgress?.classList.remove("visible");
      }, 1800);
    }
  }

  showStopButton(visible) {
    if (!this.stopBtn) return;
    this.stopBtn.hidden = !visible;
    this.stopBtn.disabled = false;
    this.drawControl?.classList.toggle("generating", visible);
  }

  // Stop only this draw; queued graph prompts are removed by their own prompt id.
  async stopDraw() {
    if ((!this.drawInProgress && !this._generationLocked && !this._generationPreparing) || this._stopRequested) return;
    if (!this._drawDebugId) {
      this._stopRequested = true;
      this._cancelGenerationPreparation?.();
      this.setStatus("Stopping request preparation…");
      return;
    }
    this._stopRequested = true;
    this.stopBtn.disabled = true;
    this.setStatus("Stopping...");
    this.updateGenerationProgress({ message: "Stopping...", stage: "status" }, false);
    const queuedPromptId = this._drawViaQueue ? this._queuedDrawPromptId : null;
    const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    try {
      const response = await post("/vnccs/unicanvas/interrupt", { draw_id: this._drawDebugId });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (queuedPromptId) {
        await post("/queue", { delete: [queuedPromptId] });
      }
    } catch (err) {
      this.setStatus(`Stop failed: ${err.message || err}`, true);
      this._stopRequested = false;
      this.stopBtn.disabled = false;
    }
  }

  imageResultToURL(image) {
    const params = new URLSearchParams({
      filename: image.filename,
      type: image.type || "temp",
      subfolder: image.subfolder || "",
      t: Date.now().toString(),
    });
    return `/view?${params.toString()}`;
  }

  async acceptStaging() {
    if (this.editingBlocked) return;
    const staging = this.activeStaging;
    if (!staging) return;
    const previousStagingItems = this.stagingItems;
    const previousActiveStagingIndex = this.activeStagingIndex;
    const previousActiveLayerId = this.activeLayerId;
    const img = staging.img || await this.loadImage(staging.url);
    if (this.editingBlocked || this._disposed || staging !== this.activeStaging) return;
    const placement = this.normalizeLayerWorldRect(this.getStagingImageRect());
    if (!this.ensureWorldBounds(placement.x + placement.width, placement.y + placement.height, 128)) return;
    if (!this.ensureWorldBounds(placement.x, placement.y, 128)) return;
    const layer = this.addLayer("raster", null, false, true);
    const ctx = this.configureImageContext(layer.canvas.getContext("2d"));
    const hiresWidth = Math.max(1, img.naturalWidth || img.width || placement.width);
    const hiresHeight = Math.max(1, img.naturalHeight || img.height || placement.height);
    const masked = this.makeMaskedStagingCanvas(staging, img, hiresWidth, hiresHeight);
    layer.hiresCanvas = masked;
    layer.hiresRect = { ...placement };
    ctx.drawImage(masked, placement.x - this.origin.x, placement.y - this.origin.y, placement.width, placement.height);
    this.invalidateLayerCaches(layer);
    if (this.panorama && staging.panoramaCamera) {
      layer.panoramaCanvas = this.cloneCanvas(this.getPanoramaStagingCanvas(staging));
      layer.hiresCanvas = null; layer.hiresRect = null;
      this.panorama.projectLayer(layer);
    }
    this.stagingItems = [];
    this.activeStagingIndex = -1;
    this.pushHistoryEntry({
      kind: "acceptStaging",
      layer,
      stagingItems: previousStagingItems,
      activeStagingIndex: previousActiveStagingIndex,
      previousActiveLayerId,
    });
    this.requestRender();
    this.renderLayerList();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    this.setStatus("Staging accepted; remaining results discarded");
    maybeAutoNameLayer(this, layer);
  }

  applyDecomposition({ sourceId, pixelRevision, bounds: rect, parts }) {
    const source = this.layers.find(layer => layer.id === sourceId);
    const bounds = source && this.getLayerWorldBounds(source);
    if (!bounds || source._pixelRevision !== pixelRevision || Object.keys(rect).some(key => rect[key] !== bounds[key])) {
      throw new Error("The source layer changed. Run decomposition again.");
    }
    if (this.transformDraft || this.historyGestureActive || this.poseEditor?.isGestureActive?.()) {
      throw new Error("The canvas is being edited. Run decomposition again.");
    }
    const layers = parts.map(({ name, img }) => {
      const hiresCanvas = this._createCanvas(img.naturalWidth, img.naturalHeight);
      hiresCanvas.getContext("2d").drawImage(img, 0, 0);
      const canvas = this._createCanvas();
      this.configureImageContext(canvas.getContext("2d")).drawImage(hiresCanvas,
        rect.x - this.origin.x, rect.y - this.origin.y, rect.width, rect.height);
      return { id: uid(), name, type: "raster", visible: true, locked: false, opacity: 1,
        blendMode: "source-over", canvas, hiresCanvas, hiresRect: { ...rect } };
    });
    const previousActiveLayerId = this.activeLayerId;
    const sourceVisible = source.visible;
    this.layers.splice(this.layers.indexOf(source), 0, ...layers);
    source.visible = false;
    this.activeLayerId = layers[0].id;
    this.pushHistoryEntry({ kind: "decomposeLayers", sourceId, sourceVisible, previousActiveLayerId, layers });
    this.syncPoseToolToActiveLayer();
    this.syncActiveLayerControls();
    this.renderLayerList();
    this.requestRender();
    this.syncLightStateToWidget();
    this.scheduleFullSync();
    return layers.map(layer => layer.id);
  }

  discardStaging() {
    this.removeActiveStagingItem();
    this.requestRender();
    this.setStatus(this.stagingItems.length ? `Staging discarded (${this.stagingItems.length} left)` : "Staging discarded");
  }

  toggleStagingVisibility() {
    const staging = this.activeStaging;
    if (!staging) return;
    staging.visible = staging.visible === false;
    this.requestRender();
  }

  async loadAgPsd() {
    if (this.agPsd) return this.agPsd;
    if (window.agPsd?.writePsd) {
      this.agPsd = window.agPsd;
      return this.agPsd;
    }
    try {
      this.agPsd = await import("./vendor/ag-psd.bundle.mjs");
      return this.agPsd;
    } catch (localErr) {
      console.warn("[VNCCS UniCanvas] local ag-psd load failed, trying CDN", localErr);
    }
    try {
      this.agPsd = await import("https://esm.sh/ag-psd@28.2.2?bundle");
      return this.agPsd;
    } catch (err) {
      throw new Error(`ag-psd load failed: ${err.message || err}`);
    }
  }

  async exportPSD() {
    try {
      await this.poseEditor?.flush();
      this.setStatus("Preparing PSD...");
      const { writePsd } = await this.loadAgPsd();
      if (typeof writePsd !== "function") throw new Error("ag-psd writePsd is not available");
      if (this.panorama) {
        this.panorama.commit();
        const { width, height } = this.panorama.settings;
        const children = [...this.layers].reverse().filter(layer => isImageLayer(layer)).map(layer => ({
          name: layer.name, left: 0, top: 0, right: width, bottom: height,
          hidden: layer.visible === false,
          opacity: Math.max(0, Math.min(1, layer.opacity)),
          blendMode: compositeBlendModeToPsd(layer.blendMode),
          canvas: layer.panoramaCanvas,
        }));
        const buffer = writePsd({ width, height, channels: 3, bitsPerChannel: 8, colorMode: 3, children });
        this.downloadBlob(new Blob([buffer], { type: "application/octet-stream" }), "unicanvas-panorama.psd");
        this.setStatus(`Panorama PSD exported: ${width} × ${height}`); return;
      }
      const rasterLayers = this.layers.filter((layer) => isImageLayer(layer) && this.getLayerWorldBounds(layer));
      if (!rasterLayers.length) {
        this.setStatus("No raster layers to export", true);
        return;
      }
      const visibleRect = this.getLayersVisibleWorldRect(rasterLayers);
      const maxDimension = 8192;
      const maxArea = maxDimension * maxDimension;
      if (visibleRect.width <= 0 || visibleRect.height <= 0) throw new Error("Invalid PSD bounds");
      if (visibleRect.width > maxDimension || visibleRect.height > maxDimension || visibleRect.width * visibleRect.height > maxArea) {
        throw new Error("Canvas is too large for PSD export");
      }
      const psdLayers = [...rasterLayers].reverse();
      const children = psdLayers.map((layer, index) => {
        const rect = this.getLayerWorldBounds(layer);
        const canvas = document.createElement("canvas");
        canvas.width = rect.width;
        canvas.height = rect.height;
        this.drawRasterLayerToWorldRect(this.configureImageContext(canvas.getContext("2d")), layer, rect,
          { x: 0, y: 0, width: canvas.width, height: canvas.height });
        return {
          name: layer.name || `Layer ${index + 1}`,
          left: Math.floor(rect.x - visibleRect.x),
          top: Math.floor(rect.y - visibleRect.y),
          right: Math.floor(rect.x - visibleRect.x + canvas.width),
          bottom: Math.floor(rect.y - visibleRect.y + canvas.height),
          opacity: Math.max(0, Math.min(1, layer.opacity)),
          hidden: layer.visible === false,
          blendMode: compositeBlendModeToPsd(layer.blendMode),
          canvas,
        };
      });
      const psd = {
        width: visibleRect.width,
        height: visibleRect.height,
        channels: 3,
        bitsPerChannel: 8,
        colorMode: 3,
        children,
      };
      const buffer = writePsd(psd);
      const blob = new Blob([buffer], { type: "application/octet-stream" });
      this.downloadBlob(blob, `unicanvas-layers-${new Date().toISOString().slice(0, 10)}.psd`);
      this.setStatus(`PSD exported: ${children.length} layers`);
    } catch (err) {
      this.setStatus(`PSD failed: ${err.message || err}`, true);
    }
  }

  getLayersVisibleWorldRect(layers) {
    const rects = layers.map((layer) => this.getLayerWorldBounds(layer));
    const left = Math.floor(Math.min(...rects.map((rect) => rect.x)));
    const top = Math.floor(Math.min(...rects.map((rect) => rect.y)));
    const right = Math.ceil(Math.max(...rects.map((rect) => rect.x + rect.width)));
    const bottom = Math.ceil(Math.max(...rects.map((rect) => rect.y + rect.height)));
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  showToast(title, detail = "", kind = "success") {
    return showUniCanvasToast(this, title, detail, kind);
  }

  setStatus(text, isError = false) {
    if (this.settings?.debug_mode) (isError ? console.warn : console.info)("[VNCCS UniCanvas][debug]", text);
    if (!this.drawInProgress) this.updateGenerationProgress({ message: text, progress: isError ? 1 : 0, stage: isError ? "error" : "status" }, isError);
  }

  updateGenerationProgress(progress, visible = this.drawInProgress) {
    if (this._mcpRevision !== undefined) {
      this._mcpProgress = { stage: progress?.stage ?? "running", progress: progress?.progress ?? 0,
        message: progress?.message ?? "", step: progress?.step ?? 0, steps: progress?.steps ?? 0 };
      if (this._generationPreparing || this._generationLocked || this.drawInProgress) {
        this._mcpGenerationProgress = this._mcpProgress;
      }
    }
    if (!this.generationProgress) return;
    const value = Math.max(0, Math.min(1, Number(progress?.progress) || 0));
    const step = Number(progress?.step) || 0;
    const steps = Number(progress?.steps) || 0;
    const message = progress?.message || progress?.stage || "Working";
    const detail = steps > 0 ? `${message} (${step}/${steps})` : message;
    this.generationProgress.querySelector(".vnccs-uc-progress-label").textContent = detail;
    this.generationProgress.querySelector(".vnccs-uc-progress-percent").textContent = `${Math.round(value * 100)}%`;
    this.generationProgress.querySelector(".vnccs-uc-progress-fill").style.transform = `scaleX(${value})`;
    const track = this.generationProgress.querySelector(".vnccs-uc-progress-track");
    track.setAttribute("aria-valuenow", String(Math.round(value * 100)));
    track.setAttribute("aria-valuetext", detail);
    this.generationProgress.classList.toggle("visible", Boolean(visible));
  }

  startDrawProgressPolling(drawId) {
    if (this._disposed) return;
    this.stopDrawProgressPolling();
    const revision = this._drawProgressRevision;
    let pending = false;
    const poll = async () => {
      if (pending || this._disposed || revision !== this._drawProgressRevision) return;
      pending = true;
      try {
        const res = await fetch(`/vnccs/unicanvas/progress/${encodeURIComponent(drawId)}?t=${Date.now()}`);
        if (!res.ok) return;
        const progress = await res.json();
        if (this._disposed || revision !== this._drawProgressRevision) return;
        this.updateGenerationProgress(progress, true);
      } catch (_err) {
        // Keep the draw running; progress polling is best-effort.
      } finally {
        pending = false;
      }
    };
    poll();
    this.drawProgressTimer = window.setInterval(poll, 350);
  }

  stopDrawProgressPolling() {
    this._drawProgressRevision = (this._drawProgressRevision || 0) + 1;
    if (this.drawProgressTimer) {
      window.clearInterval(this.drawProgressTimer);
      this.drawProgressTimer = null;
    }
  }

  // The HTTP path consumes this payload as the POST body; the queued path stores it in
  // settings.queued_draw of the queued prompt (see serializeStateForPrompt), where the node forwards exactly the composition keys to _run_unicanvas_draw.
  _buildDrawPayload({ includeDebugId = false, debugId = "", mode, imageCanvas, maskCanvas, bbox, inferenceSize, outputSize, poseRequest = null, configOverrides = null, settings = null }) {
    const payload = {
      mode,
      image: poseRequest ? undefined : imageCanvas.toDataURL("image/png"),
      pose_edit: poseRequest?.pose_edit,
      positive: poseRequest?.positive,
      mask: poseRequest ? undefined : maskCanvas.toDataURL("image/png"),
      source_empty: mode === "txt2img",
      bbox,
      inference_size: inferenceSize,
      output_size: outputSize,
    };
    if (includeDebugId) {
      payload.debug_id = debugId;
      // A pose edit writes its own prompt, so automatic enhance stays out of it.
      payload.settings = { ...(settings || this.makeSettingsPayload()), ...(configOverrides || {}), ...(poseRequest ? { positive: poseRequest.positive, denoise: 1, prompt_enhance: undefined } : {}) };
    }
    return payload;
  }

  // A draw result is either the POST /vnccs/unicanvas/draw response or the queued
  // GET /vnccs/unicanvas/result/{draw_id} response: both carry ComfyUI temp-file descriptors
  // ({filename, subfolder, type}) for "images" and "mask". Data URLs are accepted as well so a
  // result can be staged without going through /view.
  resultImageURL(image) {
    return typeof image === "string" ? image : this.imageResultToURL(image);
  }

  // Single staging hand-off for both draw paths. context carries the composition values captured
  // by draw() (bbox, inferenceSize, outputSize) so staged items match the request that produced them.
  async _stageGeneratedImages(result, maskCanvas, mode, context) {
    const resultImages = Array.isArray(result.images) && result.images.length ? result.images : [result.image].filter(Boolean);
    if (!resultImages.length) throw new Error("Generation returned no images");
    const bbox = { ...context.bbox };
    const inferenceSize = context.inferenceSize;
    const outputSize = context.outputSize;
    const hasResultMask = Boolean(result.mask);
    const stagingMode = hasResultMask ? mode : (mode === "inpaint" || mode === "outpaint" ? "img2img" : mode);
    const stagingMaskCanvas = hasResultMask && (mode === "inpaint" || mode === "outpaint") ? maskCanvas : null;
    let resultMaskCanvas = null;
    if (result.mask) {
      const maskImg = await this.loadImage(this.resultImageURL(result.mask));
      if (this._stopRequested) throw Object.assign(new Error("Generation stopped"), { cancelled: true });
      resultMaskCanvas = this.makeAlphaMaskCanvasFromImage(maskImg, outputSize.width, outputSize.height, {
        clearEdgeConnected: mode === "inpaint",
        preserveCanvas: stagingMaskCanvas,
      });
    }
    const acceptMaskCanvas = resultMaskCanvas || stagingMaskCanvas;
    for (const image of resultImages) {
      const url = this.resultImageURL(image);
      const img = await this.loadImage(url);
      if (this._stopRequested) throw Object.assign(new Error("Generation stopped"), { cancelled: true });
      // A replaced document makes the result stale, including flat-to-flat resets.
      if (this._disposed || context.requestPanorama !== this.panorama || (context.requestDocumentRevision || 0) !== (this._documentRevision || 0)) return;
      this.addStagingItem({
        panoramaCamera: context.panoramaCamera ?? null,
        url,
        bbox,
        displaySize: outputSize,
        inferenceSize,
        image,
        img,
        visible: true,
        mode: stagingMode,
        maskCanvas: acceptMaskCanvas,
        userMaskCanvas: stagingMaskCanvas,
        resultMaskCanvas,
      });
    }
  }

  // The composition handed to the node is one-shot: dropping it keeps the two PNG data URLs out of
  // every saved workflow and stops a later plain Queue Prompt from re-running the stale draw under
  // the old draw_id. export_state falls back to the canvas render when it is absent.
  releaseQueuedDraw() {
    if (!this.settings) return;
    this._queuedDraw = null;
    this._queuedDrawSettings = null;
    if (this.settings.queued_draw === undefined && !this.settings.draw_id) return;
    delete this.settings.queued_draw;
    this.settings.draw_id = "";
    this.flushSettingsToWidget();
  }

  // app.queuePrompt resolves with the POST /prompt payload (or with the Response itself on some
  // ComfyUI builds); both are accepted so the queued prompt id is always available when it exists.
  async _queuedPromptId(queueResponse) {
    try {
      const payload = queueResponse && typeof queueResponse.json === "function" ? await queueResponse.json() : queueResponse;
      return payload?.prompt_id ? String(payload.prompt_id) : null;
    } catch (_err) {
      return null;
    }
  }

  // An event without a prompt id, or one for a different prompt, belongs to some other node in the
  // same prompt: it must not end this draw.
  _eventMatchesQueuedPrompt(event, promptId) {
    if (!promptId) return false;
    const eventPromptId = event?.detail?.prompt_id;
    return eventPromptId != null && String(eventPromptId) === String(promptId);
  }

  // A prompt that is neither running nor pending can never store a result for us (cancelled,
  // aborted, or finished without one), so polling ends instead of holding GENERATE for 600 s.
  async _queuedPromptIsLive(promptId) {
    if (!promptId) return true;
    let data = null;
    try {
      const res = await fetch(`/queue?t=${Date.now()}`);
      if (!res.ok) return true;
      data = await res.json();
    } catch (_err) {
      return true;
    }
    if (!data || (!Array.isArray(data.queue_running) && !Array.isArray(data.queue_pending))) return true;
    return [...data.queue_running, ...data.queue_pending].some((entry) => {
      const entryPromptId = Array.isArray(entry) ? entry[1] : entry?.prompt_id;
      return entryPromptId != null && String(entryPromptId) === String(promptId);
    });
  }

  async _pollForResult(drawId, promptId = null, timeoutMs = 600000) {
    const started = Date.now();
    let executionFailure = null;
    // Prompt failures surface as execution_error and a queue Cancel as execution_interrupted; both
    // carry the prompt id, so only events for the queued prompt may end this draw.
    const onExecutionError = (event) => {
      if (!this._eventMatchesQueuedPrompt(event, promptId)) return;
      const detail = event?.detail || {};
      executionFailure = new Error(`Queued generation failed: ${detail.exception_message || detail.error || "prompt execution failed"}`);
    };
    const onExecutionInterrupted = (event) => {
      if (!this._eventMatchesQueuedPrompt(event, promptId)) return;
      executionFailure = new Error("Queued generation was cancelled");
    };
    api.addEventListener("execution_error", onExecutionError);
    api.addEventListener("execution_interrupted", onExecutionInterrupted);
    try {
      while (Date.now() - started < timeoutMs) {
        if (this._stopRequested) throw Object.assign(new Error("Generation stopped"), { cancelled: true });
        if (executionFailure) throw executionFailure;
        const res = await fetch(`/vnccs/unicanvas/result/${encodeURIComponent(drawId)}?t=${Date.now()}`);
        if (!res.ok) throw new Error(`Queued result request failed: HTTP ${res.status}`);
        const data = await res.json();
        if (data.present) return data;
        if (!(await this._queuedPromptIsLive(promptId))) {
          throw new Error("Queued generation left the queue without a result");
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error("Timed out waiting for the queued generation result");
    } finally {
      api.removeEventListener("execution_error", onExecutionError);
      api.removeEventListener("execution_interrupted", onExecutionInterrupted);
    }
  }

  syncPromptControls() {
    const { loader } = this.normalizeGenerationSettings();
    const negativeInput = this.container.querySelector('[data-setting="negative"]');
    if (negativeInput) {
      negativeInput.closest(".vnccs-uc-field").hidden = Boolean(this.standalone && this.isPresetTurboEnabled(this.getActivePreset()));
      const groundedEdit = this.getModelBase() === "krea2_edit";
      negativeInput.disabled = groundedEdit;
      negativeInput.title = groundedEdit ? "Krea2 Edit uses the same source image with an empty instruction for negative conditioning." : "";
    }
    this.syncInferenceControls();
    this.container.querySelectorAll("[data-loader-field]").forEach((el) => {
      el.style.display = el.dataset.loaderField === loader.key ? "" : "none";
    });
    // Family-specific model files (Krea2 Edit's mandatory edit LoRA), as important as CLIP/VAE.
    this.container.querySelectorAll("[data-family-field]").forEach((el) => {
      const active = el.dataset.familyField === this.getModelBase();
      el.style.display = active ? "" : "none";
      const select = el.querySelector("select");
      if (!active || !select) return;
      const key = select.dataset.setting;
      const loras = this.assets.loras || [];
      // Match the default by file name so a copy in any loras subfolder is picked.
      const base = (name) => String(name || "").replaceAll("\\", "/").split("/").pop().toLowerCase();
      if (this.settings[key] && !loras.includes(this.settings[key])) {
        const match = loras.find((name) => base(name) === base(this.settings[key]));
        if (match) this.settings[key] = match;
      }
      const wanted = ["", ...loras];
      if (select.options.length !== wanted.length || [...select.options].some((option, index) => option.value !== wanted[index])) {
        select.replaceChildren(...wanted.map((name) => new Option(name || "None", name)));
      }
    });
    const modeSelect = this.container.querySelector('[data-setting="generation_mode"]');
    if (modeSelect) {
      // A linked config takes its model assets from the graph, so the local loader cannot pin the
      // generation family and the Mode list has to stay selectable (e.g. to pick "MiniMax H3").
      const modePinnedByLoader = Boolean(loader.forcedMode) && !this._isConfigLinked();
      modeSelect.disabled = modePinnedByLoader;
      modeSelect.title = modePinnedByLoader ? "Checkpoint loader always uses SDXL" : "";
    }
    this.container.querySelectorAll("[data-setting]").forEach((el) => {
      const key = el.dataset.setting;
      if (!(key in this.settings)) return;
      if (el instanceof HTMLInputElement && el.type === "checkbox") {
        el.checked = this.settings[key] !== false;
      } else if (el instanceof HTMLInputElement && NUMERIC_SETTINGS.has(key)) {
        el.value = this.formatSettingNumber(this.settings[key], key === "inference_scale" ? 3 : 2);
      } else if (el instanceof HTMLSelectElement) {
        if (key !== "scheduler") this.ensureSelectOption(el, this.settings[key]);
        // Empty options mean the assets are still loading; never erase the saved scheduler then.
        if (key === "scheduler" && el.options.length && !Array.from(el.options).some((option) => option.value === String(this.settings[key]))) {
          this.settings[key] = Array.from(el.options).some((option) => option.value === "simple") ? "simple" : (el.options[0]?.value || "");
        }
        el.value = this.settings[key];
      } else {
        el.value = this.settings[key];
      }
    });
    this.syncInferenceControls();
    this.syncDenoiseControls();
    this.syncSeedModeControl();
    this.renderModelSelectionControls();
    this.renderLoraStackControls();
    this.syncPromptGuide();
    this.autoResizePromptTextareas();
  }

  // The "?" guide opens over the canvas area only: the canvas dims behind it while the
  // prompt in the left sidebar stays editable, so the guide can be read while typing.
  buildPromptGuideOverlay() {
    const overlay = document.createElement("div");
    overlay.className = "vnccs-uc-prompt-guide";
    overlay.dataset.promptGuide = "";
    overlay.hidden = true;
    const card = document.createElement("div");
    card.className = "vnccs-uc-prompt-guide-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "How to prompt this model");
    const bar = document.createElement("div");
    bar.className = "vnccs-uc-prompt-guide-bar";
    const title = document.createElement("strong");
    title.textContent = "Prompt guide";
    this.promptGuideCopyBtn = this._button("Copy", "vnccs-uc-btn", () => void this.copyPromptGuide(), "Copy the guide, e.g. to paste it into an LLM that writes the prompt");
    const close = this._button("×", "vnccs-uc-icon", () => this.togglePromptGuide(false), "Close");
    close.setAttribute("aria-label", "Close prompt guide");
    bar.append(title, this.promptGuideCopyBtn, close);
    this.promptGuideBody = document.createElement("div");
    this.promptGuideBody.className = "vnccs-uc-prompt-guide-body";
    card.append(bar, this.promptGuideBody);
    overlay.append(card);
    overlay.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (e.target === overlay) this.togglePromptGuide(false);
    });
    overlay.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });
    overlay.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.togglePromptGuide(false);
    });
    this.promptGuidePanel = overlay;
    this.stageWrap.appendChild(overlay);
  }

  togglePromptGuide(open) {
    const panel = this.promptGuidePanel;
    const button = this.container.querySelector("[data-prompt-help]");
    if (!panel) return;
    const show = typeof open === "boolean" ? open : panel.hidden;
    panel.hidden = !show;
    button?.setAttribute("aria-expanded", String(show));
    if (show) {
      this.syncPromptGuide();
      this.promptGuideBody.scrollTop = 0;
    }
  }

  async copyPromptGuide() {
    const text = promptGuideText(resolvePromptGuide(this.modelDescriptors, this.settings.generation_mode));
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (_) {
      // Clipboard API needs a secure context; fall back to a hidden textarea copy.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      this.container.appendChild(area);
      area.select();
      try { copied = document.execCommand("copy"); } catch (_) { copied = false; }
      area.remove();
    }
    const button = this.promptGuideCopyBtn;
    if (!button) return;
    button.textContent = copied ? "Copied" : "Copy failed";
    clearTimeout(this._promptGuideCopyTimer);
    this._promptGuideCopyTimer = setTimeout(() => { button.textContent = "Copy"; }, 1400);
  }

  // Prompt help comes from the active family's backend descriptor (capabilities.prompt_guide).
  syncPromptGuide() {
    const guide = resolvePromptGuide(this.modelDescriptors, this.settings.generation_mode);
    const positive = this.container.querySelector('[data-setting="positive"]');
    if (positive) positive.placeholder = guide?.hint || "positive prompt";
    const button = this.container.querySelector("[data-prompt-help]");
    if (button) button.title = guide ? `How to prompt ${guide.label}` : "How to prompt this model";
    if (this.promptGuidePanel && !this.promptGuidePanel.hidden) renderPromptGuide(this.promptGuideBody, guide);
    syncPromptEnhance(this);
  }

  resizeTextareaToContent(textarea) {
    if (!(textarea instanceof HTMLTextAreaElement)) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.max(54, textarea.scrollHeight)}px`;
  }

  autoResizePromptTextareas() {
    this.container.querySelectorAll(".vnccs-uc-textarea").forEach((textarea) => this.resizeTextareaToContent(textarea));
  }

  // Canvases saved before the random-by-default change carry the old "fixed"
  // default although the dice was never clicked: only an explicit choice
  // (seed_mode_user_set, written by the dice) pins the mode across restores.
  applySeedModeDefault() {
    if (this.settings.seed_mode_user_set === true) return;
    this.settings.seed_mode = DEFAULT_SEED_MODE;
  }

  syncSeedModeControl() {
    const btn = this.container.querySelector('[data-action="seed-mode"]');
    if (!btn) return;
    const randomMode = (this.settings.seed_mode || DEFAULT_SEED_MODE) === "randomize";
    btn.classList.toggle("active", randomMode);
    btn.title = randomMode ? "Random seed" : "Fixed seed";
    btn.setAttribute("aria-pressed", randomMode ? "true" : "false");
  }

  syncToNode(snapshot = null) {
    if (this._disposed || this._isRestoring || this._stateRestoreFailed) return;
    if (this._pendingStateCacheId && !snapshot) {
      this.scheduleStateUpload();
      return;
    }
    // Publishing a saved snapshot must preserve timers for newer edits.
    if (!snapshot) {
      clearTimeout(this.settingsSyncTimer);
      this.settingsSyncTimer = null;
      clearTimeout(this.fullSyncTimer);
      this.fullSyncTimer = null;
    }
    const widget = this.node.widgets?.find((w) => w.name === "unicanvas_state");
    if (!widget) return;
    const state = snapshot || this.buildSerializedState(false);
    const compactState = {
      ...state,
      settings: widgetSettings(state.settings),
      layers: state.layers.map((layer) => ({ ...layer, dataURL: null, hiresDataURL: null,
        pose: serializePose(layer.pose, false), cached: layer.crop !== null || Boolean(layer.hiresRect) })),
    };
    widget.value = JSON.stringify(compactState);
    widget.callback?.(widget.value);
    app.graph?.setDirtyCanvas?.(true, true);
    if (!snapshot) this.scheduleStateUpload();
  }

  snapshotForWorkflow() {
    if (this._disposed || this._isRestoring || this._stateRestoreFailed) return Promise.resolve(false);
    const pending = this.flushStateUpload();
    this.syncToNode();
    const output = this.standalone ? pending.then(saved => saved && this.uploadOutputSnapshot()) : this.uploadOutputSnapshot();
    // A serialized workflow owns this snapshot; later edits must copy it before writing.
    if (!this.standalone && !this.canvasId) this._frozenStateJSON = this._capturedStateJSON;
    return Promise.all([pending, output]).then(([saved, exported]) => saved && exported);
  }

  // Prompt-only view of the state widget: the widget value stays light (workflow draft), the
  // one-shot queued draw composition is merged in only while a draw is queued.
  // Reference images are kept out of the widget value, so the prompt gets them back here.
  serializeStateForPrompt(value) {
    const refs = this._queuedDrawSettings ? this._queuedDrawSettings.edit_reference_images || [] : this.editReferenceImages();
    if (!this._queuedDraw && !refs.length) return value;
    try {
      const state = JSON.parse(value);
      state.settings = { ...(this._queuedDrawSettings || state.settings || {}) };
      if (this._queuedDraw?.edit_reference_override) delete state.settings.edit_reference_images;
      else if (refs.length) state.settings.edit_reference_images = refs;
      if (this._queuedDraw) state.settings.queued_draw = this._queuedDraw;
      return JSON.stringify(state);
    } catch (_) {
      return value;
    }
  }

  syncSettingsToWidget() {
    if (this._isRestoring) return;
    if (this._mcpRevision !== undefined) this._mcpRevision++;
    clearTimeout(this.settingsSyncTimer);
    this.settingsSyncTimer = window.setTimeout(() => this.writeLightStateToWidget(), 250);
  }

  flushSettingsToWidget() {
    clearTimeout(this.settingsSyncTimer);
    this.settingsSyncTimer = null;
    this.writeLightStateToWidget();
  }

  syncLightStateToWidget() {
    if (this._isRestoring) return;
    if (this._mcpRevision !== undefined) this._mcpRevision++;
    clearTimeout(this.settingsSyncTimer);
    this.settingsSyncTimer = window.setTimeout(() => this.writeLightStateToWidget(), 80);
  }

  writeLightStateToWidget() {
    if (this._isRestoring || this._stateRestoreFailed) return;
    if (this._pendingStateCacheId) {
      this.scheduleStateUpload();
      return;
    }
    const widget = this.node.widgets?.find((w) => w.name === "unicanvas_state");
    if (!widget) return;
    let state = null;
    try {
      state = widget.value ? JSON.parse(widget.value) : null;
    } catch (_) {
      state = null;
    }
    if (!state || typeof state !== "object") {
      state = this.buildSerializedState(false);
    }
    state.version = this.panorama ? 3 : 2;
    state.panorama = this.panorama ? { ...this.panorama.settings } : null;
    state.output_id = this.getOutputCacheId();
    state.storage = "server_cache";
    state.state_id = this.getStateCacheId();
    if (this.canvasId) state.canvas_id = this.canvasId;
    else delete state.canvas_id;
    state.origin = this.origin;
    state.size = this.size;
    state.bbox = this.bbox;
    state.snapToGrid = this.snapToGrid;
    state.resizeTransformMode = this.resizeTransformMode;
    this.normalizeLoraStack();
    state.settings = widgetSettings(this.settings);
    state.activeLayerId = this.activeLayerId;
    const previousById = new Map((Array.isArray(state.layers) ? state.layers : []).map((layer) => [layer?.id, layer]));
    state.layers = this.layers.map((layer) => {
      const previous = previousById.get(layer.id) || {};
      return {
        id: layer.id,
        name: layer.name,
        nameSource: layer.nameSource || null,
        type: layer.type,
        pose: serializePose(layer.pose, false),
        visible: layer.visible,
        locked: layer.locked,
        opacity: layer.opacity,
        blendMode: layer.blendMode || "source-over",
        crop: previous.crop ?? null,
        dataURL: null,
        cached: previous.cached ?? true,
        hiresRect: layer.hiresRect ? { ...layer.hiresRect } : null,
        hiresDataURL: null,
      };
    });
    widget.value = JSON.stringify(state);
  }

  scheduleFullSync(delay = 900) {
    if (this._disposed || this._isRestoring) return;
    clearTimeout(this.fullSyncTimer);
    this.fullSyncTimer = window.setTimeout(() => {
      this.fullSyncTimer = null;
      const run = () => {
        if (this._disposed) return;
        if (this.isPointerDown || this.editingBlocked || this.poseEditor?.isGestureActive?.()) {
          this.scheduleFullSync(delay);
          return;
        }
        this.syncToNode();
      };
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(run, { timeout: 2500 });
      } else {
        window.setTimeout(run, 0);
      }
    }, delay);
  }

  buildSerializedState(includeLayerData) {
    this.poseEditor?.commit();
    this.panorama?.commit();
    const stateId = this.getStateCacheId();
    return {
      version: this.panorama ? 3 : 2,
      panorama: this.panorama ? { ...this.panorama.settings } : null,
      output_id: this.getOutputCacheId(),
      storage: "server_cache",
      state_id: stateId,
      ...(this.canvasId ? { canvas_id: this.canvasId } : {}),
      origin: this.origin,
      size: this.size,
      bbox: this.bbox,
      snapToGrid: this.snapToGrid,
      resizeTransformMode: this.resizeTransformMode,
      settings: this.settings,
      layers: this.layers.map((l) => this.serializeLayer(l, includeLayerData)),
      activeLayerId: this.activeLayerId,
    };
  }

  readStateCacheIdFromWidget() {
    try {
      const widget = this.node.widgets?.find((w) => w.name === "unicanvas_state");
      const state = widget?.value && widget.value !== "{}" ? JSON.parse(widget.value) : null;
      return typeof state?.state_id === "string" && state.state_id ? state.state_id : null;
    } catch (_) {
      return null;
    }
  }

  createStateCacheId() {
    return `vnccs_unicanvas_${this.standalone ? "standalone" : this.node?.id ?? "node"}_${uid()}`;
  }

  isLegacyStateCacheId(id) {
    return /^vnccs_unicanvas_[^_]+$/.test(String(id || ""));
  }

  getStateCacheId() {
    if (!this.stateCacheId) this.stateCacheId = this.readStateCacheIdFromWidget() || this.createStateCacheId();
    return this.stateCacheId;
  }

  getStateBackupKey() {
    if (!this.stateBackupKey) this.stateBackupKey = `vnccs_unicanvas_backup_${this.getStateCacheId()}`;
    return this.stateBackupKey;
  }

  getLegacyStateBackupKey() {
    return `vnccs_unicanvas_backup_${this.node?.id ?? "node"}`;
  }

  stateHasLayerPixels(state) {
    return Array.isArray(state?.layers) && state.layers.some((layer) => Boolean(layer?.dataURL || layer?.hiresDataURL));
  }

  stateHasMissingLayerPixels(state) {
    return state.layers.some(layer => (layer.cached !== false && (layer.cached === true || layer.crop)
      && !layer.dataURL && !(layer.hiresRect && layer.hiresDataURL))
      || (layer.hiresRect && !layer.hiresDataURL));
  }

  // localStorage (~5 MB per origin) is shared with ComfyUI's own workflow drafts: a multi-MB
  // canvas backup there makes every draft save fail ("Failed to save workflow draft"). The server
  // state cache is the real persistence; small unsaved drafts stay until acknowledged.
  pruneLocalStateBackups(keepKey = null) {
    try {
      const storage = window.localStorage;
      if (!storage) return;
      const stale = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key && key.startsWith("vnccs_unicanvas_backup_") && key !== keepKey) {
          try {
            if (JSON.parse(storage.getItem(key))?.confirmed === true) stale.push(key);
          } catch (_) { /* Retain legacy or damaged recovery data. */ }
        }
      }
      for (const key of stale) storage.removeItem(key);
    } catch (_) {
      // Storage can be unavailable (private mode, blocked site data).
    }
  }

  saveLocalStateBackup(state) {
    if (this.localStateBackupDisabled || !this.stateHasLayerPixels(state)) return;
    try {
      const key = state.state_id ? `vnccs_unicanvas_backup_${state.state_id}` : this.getStateBackupKey();
      const payload = JSON.stringify({ saved_at: Date.now(), state, confirmed: false });
      if (payload.length > LOCAL_STATE_BACKUP_MAX_CHARS) {
        this.localStateBackupDisabled = true;
        if (!this.localStateBackupWarned) {
          this.localStateBackupWarned = true;
          console.info("[VNCCS UniCanvas] Local backup skipped: state is too large for browser localStorage; server cache remains active.");
        }
        return;
      }
      this.pruneLocalStateBackups(key);
      window.localStorage?.setItem(key, payload);
      return { key, payload };
    } catch (err) {
      this.localStateBackupDisabled = true;
      if (!this.localStateBackupWarned) {
        this.localStateBackupWarned = true;
        console.info("[VNCCS UniCanvas] Local backup disabled: browser localStorage quota is not enough; server cache remains active.");
      }
    }
  }

  confirmLocalStateBackup(backup) {
    if (!backup) return;
    try {
      const storage = window.localStorage;
      if (storage?.getItem(backup.key) !== backup.payload) return;
      storage.setItem(backup.key, JSON.stringify({ ...JSON.parse(backup.payload), confirmed: true }));
      this.pruneLocalStateBackups(backup.key);
    } catch (_) { /* Retain the draft if browser storage is unavailable. */ }
  }

  loadLocalStateBackup() {
    try {
      for (const key of [this.getStateBackupKey(), this.getLegacyStateBackupKey()]) {
        const raw = window.localStorage?.getItem(key);
        if (!raw) continue;
        const payload = JSON.parse(raw);
        const state = payload?.state;
        if (![1, 2, 3].includes(state?.version) || !Array.isArray(state.layers) || !this.stateHasLayerPixels(state)) continue;
        return state;
      }
      return null;
    } catch (err) {
      console.warn("[VNCCS UniCanvas] Local state backup restore failed", err);
      return null;
    }
  }

  scheduleStateUpload() {
    if (this._disposed) return;
    clearTimeout(this.stateUploadTimer);
    this.pendingStateUpload = true;
    this.stateUploadTimer = window.setTimeout(() => {
      void this.uploadStateSnapshot();
    }, STATE_UPLOAD_DEBOUNCE_MS);
  }

  flushStateUpload(keepalive = false) {
    if (this._isRestoring || this._stateRestoreFailed) return Promise.resolve(false);
    clearTimeout(this.stateUploadTimer);
    const state = this.buildSerializedState(true);
    this.pendingStateUpload = null;
    return this.uploadStatePayload(state, keepalive);
  }

  async uploadStateSnapshot() {
    if (!this.pendingStateUpload || this._isRestoring || this._stateRestoreFailed) return;
    if (this.isPointerDown || this.editingBlocked || this.poseEditor?.isGestureActive?.()) {
      this.scheduleStateUpload();
      return;
    }
    this.pendingStateUpload = null;
    const state = this.buildSerializedState(true);
    return this.uploadStatePayload(state, false);
  }

  async uploadStatePayload(state, keepalive = false) {
    let stateJSON = JSON.stringify(state);
    const previousJSON = (state.canvas_id && this._pendingStateCacheId && this._capturedStateJSON) || this._frozenStateJSON;
    if ((!this.standalone || state.canvas_id) && (!this._pendingStateCacheId || state.canvas_id) && previousJSON && stateJSON !== previousJSON) {
      const confirmed = this._frozenStateJSON && JSON.parse(this._frozenStateJSON);
      this.stateCacheId = this.createStateCacheId();
      this._pendingStateCacheId = this.stateCacheId;
      this.stateCacheRevision = -1;
      if (confirmed) this.syncToNode(confirmed);
      this.stateBackupKey = null;
      if (!state.canvas_id) this._frozenStateJSON = null;
      this.lastUploadedStateJSON = null;
      state = { ...state, state_id: this.stateCacheId, output_id: this.getOutputCacheId() };
      stateJSON = JSON.stringify(state);
      this.setStatus("Saving canvas snapshot; workflows keep the last saved canvas until the upload completes.");
    }
    this._capturedStateJSON = stateJSON;
    // Every snapshot follows the previous upload, including flat raster canvases.
    const revision = this.stateUploadRevision = Math.max(Date.now(), (this.stateUploadRevision || 0) + 1);
    const loadRevision = this._stateLoadRevision;
    const deduplicate = !this.stateUploadsPending;
    const run = async () => {
      if ((this.standalone || state.canvas_id) && loadRevision !== this._stateLoadRevision) return false;
      let captured = JSON.parse(stateJSON);
      if (this.standalone && !captured.canvas_id) captured = { ...captured, state_id: this.getStateCacheId(), output_id: this.getOutputCacheId() };
      let saved = await this.performStateUpload(captured, keepalive, revision, deduplicate);
      if ((this.standalone || captured.canvas_id) && this._stateUploadConflict === revision && loadRevision === this._stateLoadRevision) {
        this._stateUploadConflict = null;
        this.stateCacheId = this.createStateCacheId();
        this.stateCacheRevision = -1;
        this.stateBackupKey = null;
        this.lastUploadedStateJSON = this.lastUploadedOutputJSON = null;
        captured = { ...captured, state_id: this.stateCacheId, output_id: this.getOutputCacheId() };
        const managed = Boolean(captured.canvas_id);
        delete captured.canvas_id;
        this._capturedStateJSON = JSON.stringify(captured);
        saved = await this.performStateUpload(captured, keepalive, revision, false);
        if (saved && managed && loadRevision === this._stateLoadRevision && !this._disposed) {
          let document;
          try { ({ document } = await canvasRequest("", "POST", { state_id: captured.state_id, name: "Recovered canvas" })); }
          catch (error) { this.setStatus(`Canvas save failed: ${error.message || error}`, true); return false; }
          if (loadRevision !== this._stateLoadRevision || this._disposed) return false;
          captured.canvas_id = document.canvas_id;
          this.canvasId = document.canvas_id;
          this._canvasPublishedStateId = captured.state_id;
          this.lastUploadedStateJSON = JSON.stringify({ state_id: captured.state_id, state: captured });
          this._capturedStateJSON = JSON.stringify(captured);
          if (this.standalone) {
            try { await canvasRequest("/active", "POST", { canvas_id: document.canvas_id }); }
            catch (_) { /* The acknowledged canvas and browser pointer still retain this draft. */ }
            if (loadRevision !== this._stateLoadRevision || this._disposed) return false;
          }
          this._pendingStateCacheId = captured.state_id;
        }
        if (saved && loadRevision === this._stateLoadRevision && !this._disposed && !this._isRestoring) {
          this.syncToNode(captured);
          this.setStatus("Another tab changed the canvas. Your edits were saved as a separate canvas draft.");
        }
      }
      if (saved && this._pendingStateCacheId && this._pendingStateCacheId === captured.state_id && revision === this.stateUploadRevision
          && loadRevision === this._stateLoadRevision && !this._disposed && !this._isRestoring) {
        this._pendingStateCacheId = null;
        if (!captured.canvas_id) this.syncToNode(captured);
        this.setStatus("Canvas snapshot saved.");
      }
      if (saved && captured.canvas_id && loadRevision === this._stateLoadRevision && !this._disposed) {
        this._frozenStateJSON = JSON.stringify(captured);
        if (!this._isRestoring) this.syncToNode(captured);
      }
      return saved;
    };
    this.stateUploadsPending = (this.stateUploadsPending || 0) + 1;
    try {
      // Standalone saves must use the preceding acknowledgement's base revision.
      if (keepalive && !this.standalone && !state.canvas_id) return await run();
      const pending = (this.stateUploadPromise || Promise.resolve()).then(run, run);
      this.stateUploadPromise = pending;
      return await pending;
    } finally {
      this.stateUploadsPending--;
    }
  }

  async clearStateCache() {
    clearTimeout(this.stateUploadTimer);
    clearTimeout(this.fullSyncTimer);
    clearTimeout(this.settingsSyncTimer);
    this.pendingStateUpload = null;
    await this.stateUploadPromise;
    const revision = Math.max(Date.now(), (this.stateUploadRevision || 0) + 1, (this.outputUploadRevision || 0) + 1);
    const res = await fetch("/vnccs/unicanvas_state_delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state_id: this.getStateCacheId(), revision,
        ...(this.standalone ? { base_revision: this.stateCacheRevision ?? -1 } : {}) }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    if ((await res.json?.())?.status === "stale_ignored") throw new Error("A newer canvas is already saved. Reload before clearing it.");
    this.stateUploadRevision = this.outputUploadRevision = revision;
    if (this.standalone) this.stateCacheRevision = revision;
    this.lastUploadedStateJSON = this.lastUploadedOutputJSON = null;
    this._frozenStateJSON = this._capturedStateJSON = null;
    this._pendingStateCacheId = null;
    try {
      window.localStorage?.removeItem(this.getStateBackupKey());
      window.localStorage?.removeItem(this.getLegacyStateBackupKey());
    } catch (_) { /* Browser storage may be unavailable; server deletion still succeeded. */ }
  }

  async preparePanoramaForQueue() {
    if (this._isRestoring || this.isPointerDown || this.historyGestureActive || this.transformDraft) throw new Error("Finish the UniCanvas edit before queueing");
    const loadRevision = this._stateLoadRevision;
    const checkDocument = () => {
      if (this._disposed || this._isRestoring || loadRevision !== this._stateLoadRevision) {
        throw new Error("The UniCanvas document changed while preparing the queue. Queue again.");
      }
    };
    if (this.layers.some(layer => layer.type === "pose")) await this.poseEditor?.flush();
    checkDocument();
    this.panorama?.commit();
    this.panorama?.endCamera();
    // Copy a frozen document before naming its flattened output, and refresh raster bounds.
    const saved = await this.flushStateUpload();
    checkDocument();
    this.syncToNode();
    if (!this.panorama && saved === false) throw new Error("UniCanvas state could not be saved; queue stopped to protect the latest edits");
    // Both document modes export the bbox composite; large source layers never need server decoding.
    if (await this.uploadOutputSnapshot() === false) throw new Error("The canvas output could not be sent; queue stopped");
    checkDocument();
    if (saved === false) this.setStatus("The panorama layers are too large to save on the server; the output was sent, but reopening this workflow may lose edits", true);
  }

  getOutputCacheId() {
    return `${this.getStateCacheId()}_out`;
  }

  /** Uploads every visible layer flattened and cropped to the generation bbox as one small layer. */
  async uploadOutputSnapshot() {
    const canvas = buildUniCanvasBboxCompositeCanvas(this);
    const layer = {
      id: "output", name: "Output", type: "raster", visible: true, locked: false, opacity: 1, blendMode: "source-over",
      crop: { x: 0, y: 0, width: canvas.width, height: canvas.height }, dataURL: canvas.toDataURL("image/png"),
    };
    const state = {
      version: 2, storage: "server_cache", origin: { x: 0, y: 0 }, size: { width: canvas.width, height: canvas.height },
      bbox: { x: 0, y: 0, width: canvas.width, height: canvas.height }, layers: [layer],
    };
    const payload = JSON.stringify({ state_id: this.getOutputCacheId(), state });
    if (!this.outputUploadsPending && payload === this.lastUploadedOutputJSON) return true;
    const revision = this.outputUploadRevision = Math.max(Date.now(), (this.outputUploadRevision || 0) + 1);
    this.outputUploadsPending = (this.outputUploadsPending || 0) + 1;
    try {
      const res = await fetch("/vnccs/unicanvas_state_upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state_id: this.getOutputCacheId(), state, revision }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      if ((await res.json?.())?.status === "stale_ignored") throw new Error("A newer canvas output is already saved. Reload before queueing.");
      if (revision === this.outputUploadRevision) this.lastUploadedOutputJSON = payload;
      return true;
    } catch (err) {
      this.setStatus(`Output upload failed: ${err.message || err}`, true);
      return false;
    } finally {
      this.outputUploadsPending--;
    }
  }

  async performStateUpload(state, keepalive = false, revision = null, deduplicate = true) {
    const stateId = state.state_id || this.getStateCacheId();
    const payload = JSON.stringify({ state_id: stateId, state });
    if (deduplicate && payload === this.lastUploadedStateJSON) return true;
    const backup = this.saveLocalStateBackup(state);
    if (revision === null) revision = this.stateUploadRevision = Math.max(Date.now(), (this.stateUploadRevision || 0) + 1);
    const loadRevision = this._stateLoadRevision;
    if (backup && revision === this.stateUploadRevision) this._protectedStateJSON = payload;
    const body = JSON.stringify({ state_id: stateId, state, revision,
      ...(this.standalone || state.canvas_id ? { base_revision: this.stateCacheRevision ?? -1 } : {}),
      ...(state.canvas_id ? { canvas_base_state_id: this._canvasPublishedStateId || stateId } : {}) });
    try {
      const safeKeepalive = keepalive && body.length <= 60000;
      const res = await fetch("/vnccs/unicanvas_state_upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: safeKeepalive,
      });
      if (!res.ok) {
        if (res.status === 409 && (this.standalone || state.canvas_id)) {
          this._stateUploadConflict = revision;
          if (revision === this.stateUploadRevision && loadRevision === this._stateLoadRevision) this._stateSaveFailed = !backup;
          return false;
        }
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if ((await res.json?.())?.status === "stale_ignored") throw new Error("A newer canvas snapshot is already saved. Reload before saving.");
      if (stateId === this.getStateCacheId()) this.stateCacheRevision = revision;
      if (state.canvas_id && state.canvas_id === this.canvasId) this._canvasPublishedStateId = stateId;
      this.confirmLocalStateBackup(backup);
      if (revision === this.stateUploadRevision && loadRevision === this._stateLoadRevision) {
        this.lastUploadedStateJSON = payload;
        this._stateSaveFailed = false;
        this._protectedStateJSON = payload;
      }
      return true;
    } catch (err) {
      console.warn("[VNCCS UniCanvas] State cache upload failed", err);
      if (revision === this.stateUploadRevision && loadRevision === this._stateLoadRevision) {
        this._stateSaveFailed = !backup;
        this.setStatus(`State cache failed: ${err.message || err}`, true);
      }
      return false;
    }
  }

  serializeLayer(layer, includeData = true) {
    if (this.panorama) {
      this.panorama.commitLayer(layer);
      return {
        pose: serializePose(layer.pose, includeData),
        id: layer.id, name: layer.name, nameSource: layer.nameSource || null, type: layer.type, visible: layer.visible, locked: layer.locked,
        opacity: layer.opacity, blendMode: layer.blendMode || "source-over",
        crop: { x: 0, y: 0, width: this.panorama.settings.width, height: this.panorama.settings.height },
        dataURL: includeData ? layer.panoramaCanvas.toDataURL("image/png") : null,
        hiresRect: null, hiresDataURL: null,
      };
    }
    const crop = includeData ? this.getLayerAlphaBounds(layer) : (layer._boundsCache === undefined ? null : layer._boundsCache);
    const payload = {
      id: layer.id,
      name: layer.name,
      nameSource: layer.nameSource || null,
      type: layer.type,
      pose: serializePose(layer.pose, includeData),
      visible: layer.visible,
      locked: layer.locked,
      opacity: layer.opacity,
      blendMode: layer.blendMode || "source-over",
      crop,
      dataURL: null,
      hiresRect: layer.hiresRect ? { ...layer.hiresRect } : null,
      hiresDataURL: null,
    };
    if (!includeData || (!crop && !(layer.hiresCanvas && layer.hiresRect))) return payload;
    // Metadata-only saves reuse PNGs; encoding every unchanged layer stalls navigation.
    const pixelKey = [layer._pixelRevision || 0, layer.canvas.width, layer.canvas.height,
      crop?.x, crop?.y, crop?.width, crop?.height, Boolean(layer.hiresRect),
      layer.hiresCanvas?.width || 0, layer.hiresCanvas?.height || 0].join(":");
    const cached = layer._serializedPixels;
    if (cached?.key === pixelKey && cached.canvas === layer.canvas && cached.hiresCanvas === layer.hiresCanvas) {
      payload.dataURL = cached.dataURL;
      payload.hiresDataURL = cached.hiresDataURL;
      return payload;
    }
    if (crop) {
      const out = document.createElement("canvas");
      out.width = crop.width;
      out.height = crop.height;
      this.configureImageContext(out.getContext("2d")).drawImage(layer.canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      payload.dataURL = out.toDataURL("image/png");
    }
    if (layer.hiresCanvas && layer.hiresRect) payload.hiresDataURL = layer.hiresCanvas.toDataURL("image/png");
    layer._serializedPixels = { key: pixelKey, canvas: layer.canvas, hiresCanvas: layer.hiresCanvas,
      dataURL: payload.dataURL, hiresDataURL: payload.hiresDataURL };
    return payload;
  }

  getLayerAlphaBounds(layer) {
    if (layer._boundsCache !== undefined) return layer._boundsCache;
    if (layer.hiresCanvas && layer.hiresRect) {
      const rect = this.normalizeLayerWorldRect(layer.hiresRect);
      layer._boundsCache = this.clampCanvasBounds({
        x: rect.x - this.origin.x,
        y: rect.y - this.origin.y,
        width: rect.width,
        height: rect.height,
      }, layer.canvas);
      return layer._boundsCache;
    }
    const hint = layer._boundsHint?.canvas === layer.canvas ? layer._boundsHint.rect : undefined;
    layer._boundsHint = undefined;
    layer._boundsCache = hint === null ? null : this.getCanvasAlphaBounds(layer.canvas, hint);
    return layer._boundsCache;
  }

  // Alpha bounds of the canvas, searched only inside `region` (canvas pixels) when the content is
  // known to lie there. Rows are scanned from the top and the bottom, and columns only between
  // them, so the scan stops at the content instead of testing every pixel of a large layer.
  getCanvasAlphaBounds(canvas, region = null) {
    const area = region ? this.clampCanvasBounds(region, canvas) : { x: 0, y: 0, width: canvas.width, height: canvas.height };
    if (!area || area.width <= 0 || area.height <= 0) return null;
    const { width, height } = area;
    const data = this.getReadbackContext(canvas, false).getImageData(area.x, area.y, width, height).data;
    const stride = width * 4;
    const rowHasAlpha = (y) => {
      for (let i = y * stride + 3, end = i + stride; i < end; i += 4) if (data[i] > 0) return true;
      return false;
    };
    let top = 0;
    while (top < height && !rowHasAlpha(top)) top++;
    if (top === height) return null;
    let bottom = height - 1;
    while (bottom > top && !rowHasAlpha(bottom)) bottom--;
    const columnHasAlpha = (x) => {
      for (let i = top * stride + x * 4 + 3, end = bottom * stride + x * 4 + 3; i <= end; i += stride) if (data[i] > 0) return true;
      return false;
    };
    let left = 0;
    while (!columnHasAlpha(left)) left++;
    let right = width - 1;
    while (right > left && !columnHasAlpha(right)) right--;
    return { x: area.x + left, y: area.y + top, width: right - left + 1, height: bottom - top + 1 };
  }


  mergeCachedState(state, cached) {
    const cachedById = new Map(cached.layers.map(layer => [layer.id, layer]));
    return { ...cached, ...state,
      settings: { ...(cached.settings || {}), ...(state.settings || {}) },
      layers: state.layers.map(layer => {
        const pixels = layer.cached === false ? null : cachedById.get(layer.id);
        const hiresRect = layer.hiresRect === undefined ? pixels?.hiresRect : layer.hiresRect;
        // Light sync can mark a new empty layer cached before its first full snapshot.
        const emptyCachedLayer = layer.cached === true && layer.crop === null && pixels?.crop === null
          && pixels.cached !== true && !pixels.dataURL && !pixels.hiresRect;
        return { ...layer,
          ...(emptyCachedLayer ? { cached: false } : {}),
          dataURL: layer.dataURL || pixels?.dataURL,
          crop: layer.dataURL ? layer.crop : layer.crop || pixels?.crop,
          hiresRect,
          hiresDataURL: layer.hiresDataURL || (hiresRect ? pixels?.hiresDataURL : null),
          pose: layer.type === "pose" ? mergePoseCache(layer.pose, cachedById.get(layer.id)?.pose) : layer.pose,
        };
      }),
    };
  }

  async _loadFromNode() {
    const loadRevision = this._stateLoadRevision = (this._stateLoadRevision || 0) + 1;
    this._stateRestoreRevision = (this._stateRestoreRevision || 0) + 1;
    this._importRevision = (this._importRevision || 0) + 1;
    this._pendingStateCacheId = null;
    const widget = this.node.widgets?.find((w) => w.name === "unicanvas_state");
    if (!widget?.value || widget.value === "{}") return;
    try {
      let state = JSON.parse(widget.value);
      if (![1, 2, 3].includes(state?.version) || !Array.isArray(state.layers)) throw new Error("Unsupported or invalid canvas state.");
      if (this.standalone && state.server_selection) {
        const catalog = await canvasRequest();
        if (this._disposed || loadRevision !== this._stateLoadRevision) return;
        const selected = catalog.documents.find(item => item.canvas_id === catalog.active_canvas_id);
        if (selected) state = { version: 2, storage: "server_cache", state_id: selected.state_id, canvas_id: selected.canvas_id, layers: [] };
      } else if (this.standalone && state.canvas_id) {
        const { document } = await canvasRequest(`/${state.canvas_id}`);
        if (this._disposed || loadRevision !== this._stateLoadRevision) return;
        state = { ...state, state_id: document.state_id };
      }
      const workflowState = state;
      const workflowSettings = state.settings && typeof state.settings === "object" ? state.settings : null;
      // Workflow metadata wins; caches supply pixels only for the workflow's surviving layers.
      const sharedCache = state.state_id && this.node.graph?._nodes?.some(node =>
        node !== this.node && !node.uniCanvasWidget?._disposed && node.uniCanvasWidget?.stateCacheId === state.state_id);
      if (state.state_id) this.stateCacheId = state.state_id;
      this.stateBackupKey = null;
      this.canvasId = state.canvas_id || null;
      this._canvasPublishedStateId = state.state_id;
      this.stateCacheRevision = -1;
      let cacheRestoreFailed = false;
      if (state.storage === "server_cache" && state.state_id) {
        try {
          const res = await fetch(`/vnccs/unicanvas_state/${encodeURIComponent(state.state_id)}`);
          if (!res.ok) {
            // A first-ever standalone document has no server snapshot yet.
            if (this.standalone && !this.canvasId && res.status === 404) { cacheRestoreFailed = false; }
            else throw new Error(`HTTP ${res.status}`);
          }
          const cached = await res.json();
          if (this._disposed || loadRevision !== this._stateLoadRevision) return;
          this.stateUploadRevision = Math.max(this.stateUploadRevision || 0, Number(cached?.revision) || 0);
          this.stateCacheRevision = Number.isInteger(cached?.revision) ? cached.revision : -1;
          if ([1, 2, 3].includes(cached?.state?.version) && Array.isArray(cached.state.layers)) {
            if (!this.standalone && Boolean(state.panorama) !== Boolean(cached.state.panorama)) throw new Error("Cached document mode does not match the workflow");
            state = this.standalone ? cached.state : this.mergeCachedState(workflowState, cached.state);
            if (this.standalone) this.canvasId = state.canvas_id || workflowState.canvas_id || null;
          } else if (res.ok) {
            throw new Error("Cached canvas state is invalid.");
          }
        } catch (err) {
          if (this._disposed || loadRevision !== this._stateLoadRevision) return;
          cacheRestoreFailed = true;
          console.warn("[VNCCS UniCanvas] State cache restore failed", err);
          this.setStatus("State cache missing; trying local backup", true);
        }
      }
      if (!this.stateHasLayerPixels(state) || this.stateHasMissingLayerPixels(state)) {
        const backup = this.loadLocalStateBackup();
        if (backup) {
          state = this.mergeCachedState(state, backup);
          this.setStatus(cacheRestoreFailed ? "Restored canvas from local backup" : "Restored canvas backup");
        } else if (cacheRestoreFailed) {
          this.setStatus("State cache missing and no local image backup found", true);
          if (!this._disposed && loadRevision === this._stateLoadRevision) {
            this._stateRestoreFailed = true;
            this.setStatus("Canvas restore failed. Reload to recover saved pixels, or start a new canvas before saving.", true);
            if (workflowSettings) this.applySerializedSettings(workflowSettings);
          }
          return;
        }
      }
      if (this.stateHasMissingLayerPixels(state)) {
        this._stateRestoreFailed = true;
        this.setStatus("Canvas restore failed: some saved layer pixels are missing. Reload to recover them, or start a new canvas before saving.", true);
        if (workflowSettings) this.applySerializedSettings(workflowSettings);
        return;
      }
      if (this._disposed || loadRevision !== this._stateLoadRevision) return;
      this._frozenStateJSON = null;
      const forkCache = sharedCache || (this.isLegacyStateCacheId(this.stateCacheId) && this.stateHasLayerPixels(state));
      if (forkCache) {
        this.stateCacheId = this.createStateCacheId();
        this._pendingStateCacheId = this.stateCacheId;
        this.stateBackupKey = null;
        state.state_id = this.stateCacheId;
        if (sharedCache) { this.canvasId = null; delete state.canvas_id; }
        this.stateCacheRevision = -1;
      }
      const restored = await this.applySerializedState(state, { replaceDocument: true });
      if (this._disposed || loadRevision !== this._stateLoadRevision) return;
      if (restored) {
        this._stateRestoreFailed = false;
        this._stateSaveFailed = false;
        clearTimeout(this.deferredCanvasCommitTimer);
        this.deferredCanvasCommitTimer = null;
        this.undoStack = []; this.redoStack = [];
        this.stagingItems = []; this.activeStagingIndex = -1;
        this.transformDraft = this.shapeDraft = this.poseEditSession = this.newPoseLayerId = null;
        this.isPointerDown = false;
        this.pointerMode = this.lastPoint = this.dragStart = this.zoomDragStart = null;
        this.lassoPoints = [];
        this.lastDrawPointByTool = { brush: null, eraser: null, mask: null };
        if (this.sam) this.clearSamPrompt();
        if (this.tool === "pose") this.setTool("move", true);
      }
      if (restored && forkCache && !this._disposed && loadRevision === this._stateLoadRevision) {
        // Copy pixels before changing the workflow reference, so an immediate save can reopen it.
        if (await this.uploadStatePayload(state) && !this._disposed && loadRevision === this._stateLoadRevision) {
          this._pendingStateCacheId = null;
          const compact = { ...workflowState, state_id: this.stateCacheId };
          if (sharedCache) delete compact.canvas_id;
          if (state.panorama && await this.uploadOutputSnapshot()) compact.output_id = this.getOutputCacheId();
          if (!this._disposed && loadRevision === this._stateLoadRevision) widget.value = JSON.stringify(compact);
        }
      }
      if (restored && (!this.standalone || this.canvasId) && !this._disposed && loadRevision === this._stateLoadRevision) {
        this._frozenStateJSON = JSON.stringify(state);
      }
    } catch (err) {
      console.warn("[VNCCS UniCanvas] Failed to restore state", err);
      if (!this._disposed && loadRevision === this._stateLoadRevision) {
        this._stateRestoreFailed = true;
        this.setStatus("Canvas restore failed. Original workflow data preserved; reload or start a new canvas before saving.", true);
      }
    }
  }

  applySerializedSettings(settings) {
    if (!settings || typeof settings !== "object") return;
    this.settings = { ...this.settings, ...settings };
    this.applySeedModeDefault();
    this.syncPromptControls();
  }

  async applySerializedState(state, { replaceDocument = false } = {}) {
    const restoreRevision = this._stateRestoreRevision = (this._stateRestoreRevision || 0) + 1;
    let restoredPanorama = null, previous = null;
    try {
      if (!this.stateHasLayerPixels(state) || this.stateHasMissingLayerPixels(state)) {
        const backup = this.loadLocalStateBackup();
        const merged = backup ? this.mergeCachedState(state, backup) : null;
        if (merged && this.stateHasLayerPixels(merged)) {
          state = merged;
          this.setStatus("Recovered canvas images from local backup");
        } else if (!replaceDocument && !this.stateHasMissingLayerPixels(state) && state.layers.some(layer => layer.cached !== false) && this.layers.some((layer) => this.getLayerAlphaBounds(layer))) {
          this.setStatus("Skipped metadata-only canvas restore to protect existing images", true);
          // The existing pixels are protected, but the saved model/generation settings still apply.
          if (state.settings) this.applySerializedSettings(state.settings);
          return;
        }
      }
      if (this.stateHasMissingLayerPixels(state)) throw new Error("Some saved layer pixels are missing");
      const panoramaSettings = normalizePanorama(state.panorama);
      restoredPanorama = panoramaSettings ? new PanoramaDocument(this, panoramaSettings) : null;
      const nextOrigin = panoramaSettings ? { x: 0, y: 0 } : (state.origin || this.origin);
      const view = panoramaSettings?.view || 1024;
      const nextSize = panoramaSettings ? { width: view, height: view } : (state.size || this.size);
      const nextBbox = panoramaSettings ? { x: 0, y: 0, width: view, height: view } : (state.bbox || this.bbox);
      const layers = [];
      for (const item of state.layers) {
        if (restoredPanorama && !item.dataURL) throw new Error("Panorama layer pixels are missing from the saved document");
        const layer = {
          id: item.id || uid(),
          name: item.name || "Layer",
          nameSource: typeof item.nameSource === "string" ? item.nameSource : undefined,
          type: item.type === "mask" ? "mask" : item.type === "pose" && item.pose ? "pose" : "raster",
          pose: item.type === "pose" ? serializePose(item.pose) : undefined,
          visible: item.visible !== false,
          locked: item.locked === true,
          opacity: Number.isFinite(item.opacity) ? item.opacity : 1,
          blendMode: typeof item.blendMode === "string" ? item.blendMode : "source-over",
          canvas: this._createCanvas(nextSize.width, nextSize.height),
        };
        if (item.dataURL) {
          const img = await this.loadImage(item.dataURL);
          if (restoredPanorama) {
            const surface = restoredPanorama.ensureLayer(layer);
            if (img.width !== surface.width || img.height !== surface.height) throw new Error("Panorama layer dimensions do not match the document");
            surface.getContext("2d").drawImage(img, 0, 0);
          } else if (item.crop) {
            this.configureImageContext(layer.canvas.getContext("2d")).drawImage(img, item.crop.x || 0, item.crop.y || 0);
          } else {
            this.configureImageContext(layer.canvas.getContext("2d")).drawImage(img, 0, 0);
          }
        }
        if (!restoredPanorama && item.hiresDataURL && item.hiresRect) {
          const hiresImg = await this.loadImage(item.hiresDataURL);
          const hires = document.createElement("canvas");
          hires.width = Math.max(1, hiresImg.naturalWidth || hiresImg.width);
          hires.height = Math.max(1, hiresImg.naturalHeight || hiresImg.height);
          this.configureImageContext(hires.getContext("2d")).drawImage(hiresImg, 0, 0);
          layer.hiresCanvas = hires;
          layer.hiresRect = { ...item.hiresRect };
        }
        if (!restoredPanorama) this.sanitizeMaskLayer(layer);
        layers.push(layer);
      }
      if (this._disposed || restoreRevision !== this._stateRestoreRevision) return;
      if (restoredPanorama && !layers.some(layer => layer.id === panoramaSettings.baseLayerId && layer.type === "raster")) throw new Error("The panorama base layer is missing");
      previous = Object.fromEntries(["panorama", "origin", "size", "bbox", "snapToGrid", "resizeTransformMode", "settings", "layers", "activeLayerId"].map(key => [key, this[key]]));
      this._documentRevision = (this._documentRevision || 0) + 1;
      this.poseEditor?.release();
      this.panorama = restoredPanorama; this.origin = nextOrigin; this.size = nextSize; this.bbox = nextBbox;
      this.snapToGrid = state.snapToGrid === true;
      this.resizeTransformMode = normalizeTransformMode(state.resizeTransformMode);
      this.settings = { ...(replaceDocument ? makeDefaultUniCanvasSettings() : this.settings), ...(state.settings || {}) };
      this.applySeedModeDefault();
      if (layers.length || replaceDocument) {
        this.layers = layers;
        this.normalizeLayerOrder();
        this.panorama?.project();
        this.activeLayerId = state.activeLayerId && this.layers.some((layer) => layer.id === state.activeLayerId)
          ? state.activeLayerId
          : this.layers.find((layer) => layer.type !== "mask")?.id || this.layers[0]?.id || null;
      }
      this.syncPromptControls();
      this.updateSnapButton();
      this.updatePanoramaControls();
      this.renderLayerList();
      previous.panorama?.dispose();
      return true;
    } catch (err) {
      if (!this._disposed && restoreRevision === this._stateRestoreRevision) {
        if (previous) Object.assign(this, previous);
        this._stateRestoreFailed = true;
        this.updatePanoramaControls();
        this.setStatus(`Canvas restore failed: ${err.message || err}`, true);
      }
      console.warn("[VNCCS UniCanvas] Failed to restore state", err);
    } finally {
      if (restoredPanorama && restoredPanorama !== this.panorama) restoredPanorama.dispose();
    }
  }

  hasMaskContent() {
    for (const layer of this.layers) {
      if (layer.type !== "mask" || !layer.visible) continue;
      const ctx = this.getReadbackContext(layer.canvas, false);
      const data = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height).data;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] > 8) return true;
      }
    }
    return false;
  }

  hasMaskContentInBbox() {
    return this.getMaskContentInBboxStats().nonzeroAlphaPixels > 0;
  }

  getRasterContentInBboxStats() {
    return this.getLayerTypeContentInBboxStats("raster");
  }

  getMaskContentInBboxStats() {
    return this.getLayerTypeContentInBboxStats("mask");
  }

  getLayerTypeContentInBboxStats(type) {
    const sx = type === "raster" ? Math.floor(this.bbox.x - this.origin.x) : Math.max(0, Math.floor(this.bbox.x - this.origin.x));
    const sy = type === "raster" ? Math.floor(this.bbox.y - this.origin.y) : Math.max(0, Math.floor(this.bbox.y - this.origin.y));
    const ex = type === "raster" ? Math.ceil(this.bbox.x + this.bbox.width - this.origin.x) : Math.min(this.size.width, Math.ceil(this.bbox.x + this.bbox.width - this.origin.x));
    const ey = type === "raster" ? Math.ceil(this.bbox.y + this.bbox.height - this.origin.y) : Math.min(this.size.height, Math.ceil(this.bbox.y + this.bbox.height - this.origin.y));
    const width = Math.max(0, ex - sx);
    const height = Math.max(0, ey - sy);
    const stats = {
      crop: { x: sx, y: sy, width, height },
      alphaSum: 0,
      nonzeroAlphaPixels: 0,
      bboxAlphaGt8: null,
    };
    if (!width || !height) return stats;
    const composite = document.createElement("canvas");
    composite.width = width;
    composite.height = height;
    const compositeCtx = this.getReadbackContext(composite);
    for (const layer of [...this.layers].reverse()) {
      if ((type === "raster" ? !isImageLayer(layer) : layer.type !== type) || !layer.visible) continue;
      compositeCtx.save();
      compositeCtx.globalAlpha = type === "raster" ? layer.opacity : 1;
      compositeCtx.globalCompositeOperation = type === "raster" ? (layer.blendMode || "source-over") : "source-over";
      if (type === "raster") {
        this.drawRasterLayerToWorldRect(
          compositeCtx,
          layer,
          { x: this.origin.x + sx, y: this.origin.y + sy, width, height },
          { x: 0, y: 0, width, height }
        );
      } else {
        compositeCtx.drawImage(layer.canvas, sx, sy, width, height, 0, 0, width, height);
      }
      compositeCtx.restore();
    }
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    const data = compositeCtx.getImageData(0, 0, width, height).data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const alpha = data[(y * width + x) * 4 + 3];
        stats.alphaSum += alpha;
        if (alpha > 8) {
          stats.nonzeroAlphaPixels++;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (stats.nonzeroAlphaPixels) {
      stats.bboxAlphaGt8 = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    }
    return stats;
  }

  // Gear (\u2699) settings: background-removal model choice and the Edit model
  // reference uploads.
  editReferenceImages() {
    const list = Array.isArray(this.settings.edit_reference_images) ? this.settings.edit_reference_images : [];
    return list.filter((item) => typeof item === "string" && item).slice(0, this.maxEditReferenceImages());
  }

  // How many reference pictures the active family reads besides the working area (Krea2 Edit: 1).
  maxEditReferenceImages() {
    const perFamily = { krea2_edit: this.settings.edit_use_layers_as_reference === false ? 2 : 1 };
    return perFamily[this.getModelBase()] ?? 4;
  }

  hasEditModel() {
    return getUniCanvasModelModule(this.getModelBase()).isEditModel === true;
  }

  _generationInFlightForMcp() {
    return this._generationPreparing || this._generationLocked || this.drawInProgress;
  }

  async runMcpSettings({ action, preset_id: presetId, settings: patch = {}, revision }) {
    const defaults = {
      ...makeDefaultUniCanvasSettings(),
      ...getUniCanvasModelModule(this.getModelBase()).defaults,
      ...getUniCanvasModelLoader(this.settings.model_loader).defaults,
    };
    delete defaults.draw_id;
    delete defaults.selected_preset_id;
    delete defaults.edit_reference_images;
    delete defaults.edit_use_layers_as_reference;
    delete defaults.qwen21_turbo_previous_settings;
    const writable = Object.keys(defaults).filter(key => ["string", "boolean", "number"].includes(typeof defaults[key]) || key === "lora_stack");
    const configLinked = this._isConfigLinked();
    const keys = configLinked ? writable.filter(key => !MCP_MODEL_SETTINGS.has(key)) : writable;
    if (action === "get") {
      const resolved = configLinked ? resolveConfigDrawSettings(this.node?.graph || app.graph, this.node) : null;
      const config = resolved ? {
        mode: resolved.unsupported ? "queue" : "direct",
        reason: resolved.unsupported ?? null,
        settings: resolved.settings ?? null,
        reference_slots: resolved.references?.map(reference => reference.slot) ?? null,
      } : null;
      return {
        family: this.getModelBase(), config_linked: configLinked, config,
        preset_id: this.getActivePreset()?.id ?? null, edit_model: this.hasEditModel(), writable: keys,
        settings: Object.fromEntries(keys.map(key => [key, this.settings[key] ?? defaults[key]])),
        defaults: Object.fromEntries(keys.map(key => [key, defaults[key]])),
      };
    }
    if (action === "enhance_prompt") {
      const button = [...this.promptBox.querySelectorAll("[data-enhance=positive]")].find(item => !item.hidden && !item.disabled);
      if (!button || !this.settings.positive?.trim()) throw new Error("Prompt enhancement is unavailable for the current model or prompt.");
      await runEnhance(this, button);
      if (this._mcpProgress?.stage === "error") throw new Error(this._mcpProgress.message);
    } else if (action === "refresh_models") {
      const previousStatus = this._mcpProgress;
      await this._loadAssets();
      if (this._mcpProgress !== previousStatus && this._mcpProgress?.stage === "error") throw new Error(this._mcpProgress.message);
    } else if (action === "select_preset" || action === "turbo") {
      if (configLinked) throw new Error("The linked VNCSS Config owns model selection.");
      const preset = presetId ? this.getPresetById(presetId) : this.getActivePreset();
      if (!preset) throw new Error("Select an installed or registered preset by ID.");
      if (action === "turbo") {
        if (!preset.turbo || preset.id !== this.getActivePreset()?.id) throw new Error("Select a preset with Turbo support first.");
        this.togglePresetTurbo(preset.id);
      } else this.selectPreset(preset.id, { showDependencies: false });
    } else if (action === "update") {
      if (revision !== undefined && revision !== this._mcpRevision) throw new Error("Canvas revision changed. Inspect again.");
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Provide a settings object.");
      const family = patch.generation_mode === undefined ? null : UNICANVAS_MODEL_ALIASES[String(patch.generation_mode).toLowerCase()];
      const loader = patch.model_loader === undefined ? null : UNICANVAS_LOADER_ALIASES[String(patch.model_loader).toLowerCase()];
      if ((patch.generation_mode !== undefined && !family) || (patch.model_loader !== undefined && !loader)) {
        throw new Error("Use a mode and loader from unicanvas_models.");
      }
      const nextDefaults = { ...defaults, ...(family ? getUniCanvasModelModule(family).defaults : {}) };
      const modelEdit = Object.keys(patch).some(key => MCP_MODEL_SELECTION.has(key));
      for (const [key, value] of Object.entries(patch)) {
        if (!Object.hasOwn(nextDefaults, key) || key === "edit_use_layers_as_reference" || (configLinked && MCP_MODEL_SETTINGS.has(key))) {
          throw new Error("Setting is not writable: " + key);
        }
        if (key === "lora_stack") {
          if (!Array.isArray(value) || value.length > LORA_STACK_MAX || value.some(item => !item
            || !this.assets.loras.includes(item.name) || !Number.isFinite(item.strength) || Math.abs(item.strength) > 20)) {
            throw new Error("Provide installed LoRA names with strengths between -20 and 20.");
          }
          continue;
        }
        const type = typeof nextDefaults[key];
        if (!["string", "boolean", "number"].includes(type) || typeof value !== type
            || (type === "string" && value.length > 16384) || (type === "number" && !Number.isFinite(value))) {
          throw new Error("Invalid value for setting: " + key);
        }
        const range = MCP_GENERATION_LIMITS[key];
        if (range && (value < range[0] || value > range[1])) throw new Error("Setting is outside its supported range: " + key);
        const asset = [...Object.values(UNICANVAS_MODEL_LOADERS).flatMap(item => item.fields || []),
          { setting: "sampler_name", asset: "samplers" }, { setting: "scheduler", asset: "schedulers" }].find(field => field.setting === key);
        if (asset && value && this._assetsLoaded && !this.assets[asset.asset]?.includes(value)) throw new Error("Unavailable choice for " + key + ": " + value);
      }
      if (patch.model_selection_mode && patch.model_selection_mode !== "custom") throw new Error("Use select_preset to choose a preset.");
      if (modelEdit) this.settings.model_selection_mode = "custom";
      if (family) this.applyGenerationModeDefaults(family);
      if (loader) this.applyModelLoaderDefaults(loader);
      Object.assign(this.settings, patch);
      if (family) this.settings.generation_mode = family;
      if (loader) this.settings.model_loader = loader;
      if (modelEdit && !family) this.autoDetectGenerationModeFromModel();
      this.normalizeGenerationSettings();
      this.syncPromptControls();
      this.syncSettingsToWidget();
    } else throw new Error("Unknown settings action.");
    return this.runMcpSettings({ action: "get" });
  }

  updateEditRefsBadge() {
    const count = this.editReferenceImages().length;
    this.container.querySelectorAll("[data-edit-refs-badge]").forEach((badge) => {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    });
  }

  setEditReferenceImages(list) {
    this.settings.edit_reference_images = list.slice(0, this.maxEditReferenceImages());
    this.syncSettingsToWidget();
    // The images persist only through the server state cache (see WIDGET_HEAVY_SETTINGS).
    this.scheduleStateUpload();
    this.updateEditRefsBadge();
  }

  closeEditReferenceImages() {
    this._vnccsRefsPopover?.remove();
    this._vnccsRefsPopover = null;
    this._vnccsRefsRender = null;
    if (this._vnccsRefsOutside) document.removeEventListener("pointerdown", this._vnccsRefsOutside, true);
    this._vnccsRefsOutside = null;
  }

  openEditReferenceImages() {
    if (this._vnccsRefsPopover) {
      this.closeEditReferenceImages();
      return;
    }
    const panel = document.createElement("div");
    panel.className = "vnccs-uc-refs-popover";
    panel.dataset.editRefsPopover = "1";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Reference images");
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.stopPropagation(); this.closeEditReferenceImages(); }
    });
    const head = document.createElement("div");
    head.className = "vnccs-uc-refs-head";
    const title = document.createElement("div");
    title.className = "vnccs-uc-refs-title";
    title.textContent = "Reference images";
    const count = document.createElement("span");
    count.className = "vnccs-uc-refs-count";
    const closeBtn = this._button("×", "vnccs-uc-icon", () => this.closeEditReferenceImages(), "Close reference images");
    head.append(title, count, closeBtn);
    const hint = document.createElement("div");
    hint.className = "vnccs-uc-refs-hint";
    // The prompt name of each reference follows the active family (Mode).
    hint.textContent = this.getModelBase() === "krea2_edit"
      ? "The character to put into the working area. Krea2 Edit reads image 1 as the working area and image 2 as this reference; describe them in plain words (\"put the woman from image 2 into image 1\")."
      : referenceConventionHint(this.modelDescriptors, this.settings.generation_mode);
    const grid = document.createElement("div");
    grid.className = "vnccs-uc-refs-grid";
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.multiple = true;
    fileInput.className = "vnccs-uc-file";
    panel.append(head, hint, grid, fileInput);
    const render = () => {
      grid.innerHTML = "";
      const max = this.maxEditReferenceImages();
      const list = this.editReferenceImages();
      let layersFirst = this.settings.edit_use_layers_as_reference !== false;
      let qwenInpaint = false;
      if (this.getModelBase() === "qwen_image21") {
        const imagePixels = this.getRasterContentInBboxStats().nonzeroAlphaPixels;
        const bboxPixels = Math.max(1, Math.round(this.bbox.width) * Math.round(this.bbox.height));
        qwenInpaint = imagePixels >= bboxPixels && this.hasMaskContentInBbox();
        layersFirst = imagePixels > 0 && (imagePixels < bboxPixels || (layersFirst && !qwenInpaint));
      }
      count.textContent = this.standalone
        ? `${list.length + Number(layersFirst)} / ${max + Number(layersFirst)}`
        : `${list.length} / ${max}`;
      if (this.standalone || this.getModelBase() === "qwen_image21") hint.textContent = qwenInpaint
        ? "Uploaded images start at image 1. Use Layers adds the clean canvas after the uploads."
        : layersFirst
          ? "Image 1 uses all visible image layers inside the selection bbox. Uploaded images follow it."
          : "Uploaded images start at image 1. Canvas layers are not used as a reference.";
      list.forEach((data, index) => {
        const label = referenceSlotName(this.modelDescriptors, this.settings.generation_mode, index + (layersFirst ? 2 : 1)).text;
        const cell = document.createElement("div");
        cell.className = "vnccs-uc-refs-cell";
        cell.title = label;
        const marker = document.createElement("div");
        marker.className = "vnccs-uc-refs-label";
        marker.textContent = label;
        const img = document.createElement("img");
        img.src = data;
        img.alt = label;
        const removeBtn = this._button("×", "vnccs-uc-icon", () => {
          const next = this.editReferenceImages();
          next.splice(index, 1);
          this.setEditReferenceImages(next);
          render();
        }, "Remove " + label);
        cell.append(img, marker, removeBtn);
        grid.appendChild(cell);
      });
      if (list.length < max) {
        const add = document.createElement("button");
        add.type = "button";
        add.className = "vnccs-uc-refs-add";
        add.title = "Add reference images";
        add.innerHTML = "<b>+</b><span>Add</span>";
        add.addEventListener("click", () => fileInput.click());
        grid.appendChild(add);
      }
      this.updateEditRefsBadge();
    };
    this._vnccsRefsRender = render;
    render();
    fileInput.addEventListener("change", () => {
      const documentRevision = this._documentRevision;
      const files = [...(fileInput.files || [])];
      fileInput.value = "";
      const max = this.maxEditReferenceImages();
      const room = max - this.editReferenceImages().length;
      if (files.length > room) this.setStatus(`[VNCCS UniCanvas] Reference images: the maximum for this model is ${max}.`, true);
      files.slice(0, Math.max(0, room)).forEach((file) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (this._disposed || this._canvasOperation || documentRevision !== this._documentRevision) return;
          if (typeof reader.result !== "string") return;
          const next = this.editReferenceImages();
          if (next.length >= max) return;
          next.push(reader.result);
          this.setEditReferenceImages(next);
          render();
        };
        reader.readAsDataURL(file);
      });
    });
    (this.standalone ? this.stageWrap : this.container).appendChild(panel);
    const anchor = this.container.querySelector(this.standalone ? "[data-standalone-refs]" : "[data-action='edit-refs']");
    if (this.standalone) {
      panel.style.left = "8px";
      panel.style.bottom = "8px";
      panel.style.maxHeight = "calc(100% - 16px)";
    } else if (anchor) this.anchorPopoverTo(panel, anchor, this.container);
    else {
      panel.style.left = "24px";
      panel.style.top = "48px";
    }
    this._vnccsRefsPopover = panel;
    const controls = anchor?.closest("[data-standalone-refs-row]") || anchor;
    this._vnccsRefsOutside = (event) => {
      if (panel.contains(event.target) || controls?.contains(event.target)) return;
      this.closeEditReferenceImages();
    };
    document.addEventListener("pointerdown", this._vnccsRefsOutside, true);
  }

  // Anchor a popover below `anchorEl`, clamped inside `host` (spec 4.1-4.2).
  anchorPopoverTo(panel, anchorEl, host) {
    const hostRect = host.getBoundingClientRect();
    const rect = anchorEl.getBoundingClientRect();
    // On a graph node the widget is scaled by the canvas zoom: client rects are screen pixels,
    // left/top are the host's own pixels. Convert, or the panel drifts out of the node when zoomed.
    const scale = hostRect.width / (host.offsetWidth || hostRect.width || 1) || 1;
    const hostWidth = host.clientWidth || hostRect.width / scale;
    const hostHeight = host.clientHeight || hostRect.height / scale;
    const local = (value, origin) => (value - origin) / scale;
    const width = panel.offsetWidth || 400;
    let left = Math.max(4, local(rect.right, hostRect.left) - width);
    // The left sidebar starts at the host's left edge, so push the panel clear of it
    // on narrow hosts (spec 4.3).
    left = Math.max(left, local(this.left.getBoundingClientRect().right, hostRect.left) + 4);
    // Host bounds are the last clamp: on a host too narrow for both rules to hold,
    // staying fully inside the host wins.
    left = Math.min(left, Math.max(4, hostWidth - width - 4));
    const top = Math.max(4, Math.min(local(rect.bottom, hostRect.top) + 6, hostHeight - 120));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    // Never taller than the space left inside the widget (70vh alone ignores the node size).
    panel.style.maxHeight = `${Math.max(120, Math.min(hostHeight * 0.9, hostHeight - top - 4))}px`;
  }

  // Global debug mode: the backend logs every request (POST /vnccs/unicanvas/debug) and the
  // browser mirrors status lines to the console.
  applyDebugMode() {
    const enabled = Boolean(this.settings.debug_mode);
    void fetch("/vnccs/unicanvas/debug", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }).catch(() => {});
  }

  openUniCanvasSettings() {
    if (this._vnccsSettingsPopover) {
      this._vnccsSettingsPopover.remove();
      this._vnccsSettingsPopover = null;
      document.removeEventListener("pointerdown", this._vnccsSettingsOutside, true);
      return;
    }
    const s = this.settings;
    const panel = document.createElement("div");
    panel.className = "vnccs-uc-settings-popover";
    const title = document.createElement("div");
    title.style.fontWeight = "600";
    title.textContent = "UniCanvas settings";
    panel.appendChild(title);
    const commit = () => this.flushSettingsToWidget?.();
    // Collapsible sections: new settings go into (or add) a section, the panel stays scannable.
    const openSections = (this._vnccsSettingsOpenSections ||= new Set(["remove_bg"]));
    let target = panel;
    const section = (key, label) => {
      const details = document.createElement("details");
      details.className = "vnccs-uc-settings-section";
      details.open = openSections.has(key);
      details.addEventListener("toggle", () => {
        if (!details.open) return void openSections.delete(key);
        // At most one section stays open: opening one closes the others.
        openSections.clear();
        openSections.add(key);
        panel.querySelectorAll("details.vnccs-uc-settings-section[open]").forEach((other) => { if (other !== details) other.open = false; });
      });
      const summary = document.createElement("summary");
      summary.textContent = label;
      const body = document.createElement("div");
      body.className = "vnccs-uc-settings-section-body";
      details.append(summary, body);
      panel.appendChild(details);
      target = body;
      return body;
    };
    const bind = (label, control) => {
      const wrap = document.createElement("label");
      wrap.style.cssText = "display:grid; gap:4px;";
      wrap.textContent = label;
      wrap.appendChild(control);
      target.appendChild(wrap);
      return wrap;
    };
    const checkboxRow = (label, checked, onChange, title = "") => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = Boolean(checked);
      input.addEventListener("change", () => onChange(input.checked));
      const row = bind(label, input);
      row.style.cssText = "display:flex; gap:8px; align-items:center; flex-direction:row-reverse; justify-content:flex-end;";
      if (title) row.title = title;
      return row;
    };
    const makeSelect = (options, value) => {
      const el = document.createElement("select");
      el.className = "vnccs-uc-select";
      for (const pair of options) {
        const option = document.createElement("option");
        option.value = pair[0];
        option.textContent = pair[1];
        if (pair[0] === value) option.selected = true;
        el.appendChild(option);
      }
      return el;
    };

    // Background removal (spec 10.3): the backend and, for the Edit model backend, its own
    // generation settings (unicanvas/remove_bg.mjs).
    section("remove_bg", "Remove background");
    buildRemoveBgSettings(s, {
      bind,
      makeSelect,
      commit,
      assets: this.assets,
      familyDefaults: (mode) => getUniCanvasModelModule(mode).defaults,
    });

    // Magic wand: on/off, always-enhance on Generate, the wand's encoder; the system prompts open in a dialog.
    section("prompt_enhance", "Prompt enhance");
    buildPromptEnhanceSettings(s, {
      body: target,
      bind,
      makeSelect,
      installed: this.assets?.text_encoders || [],
      checkboxRow,
      commit,
      families: Object.values(UNICANVAS_MODEL_MODULES).map((module) => ({ key: module.key, label: module.label })),
      changed: () => syncPromptEnhance(this),
    });

    // Content-based layer names. "Auto-name" in the layer menu works either way.
    section("panorama", "Panorama");
    checkboxRow("Keep layers at their native resolution when importing a panorama", s.panorama_native_layers === true, (checked) => { s.panorama_native_layers = checked; commit(); },
      "Off: existing layers are scaled into a 1024x1024 editing window. On: the window grows to the largest layer (up to 4096 px) and nothing is scaled, but the generation area grows with it. Applies to the next panorama import.");

    section("layer_names", "Layer names");
    const namingModel = makeSelect(AUTO_NAME_MODELS, resolveAutoNameModel(s));
    namingModel.addEventListener("input", () => { s[AUTO_NAME_MODEL_SETTING] = namingModel.value; commit(); });
    bind("Naming model (downloads on first use)", namingModel);
    checkboxRow("Auto-name new layers from their content", s[AUTO_NAME_SETTING], (checked) => { s[AUTO_NAME_SETTING] = checked; commit(); });

    // Speed and memory for every draw (nodes/unicanvas/performance.py). The attention kernel is
    // ComfyUI's own startup choice (Comfy Kitchen / sage / flash); the progress bar shows it.
    section("performance", "Performance");
    checkboxRow("Step cache (ComfyUI EasyCache: skips near-identical steps, 10+ steps only)", s.step_cache !== false, (checked) => { s.step_cache = checked; commit(); });
    checkboxRow("VAE chunking (tiled encode/decode for low RAM/VRAM, slower)", Boolean(s.vae_chunking), (checked) => { s.vae_chunking = checked; commit(); });

    section("inpaint", "Inpaint");
    checkboxRow("Crop and stitch (non-edit models only)", s.inpaint_crop_to_mask === true, (checked) => { s.inpaint_crop_to_mask = checked; commit(); },
      "Generate around the mask with extra context, then paste the masked pixels back. Off: generate the whole bbox. Edit models always generate the whole bbox and apply only the mask.");

    // Diagnostics for bug reports and AI agents.
    section("debug", "Debug");
    checkboxRow("Debug mode (verbose logs in the ComfyUI console and browser console)", s.debug_mode, (checked) => {
      s.debug_mode = checked;
      this.applyDebugMode();
      commit();
    }, "Logs every UniCanvas request (draw, remove bg, SAM, naming, color match) with sizes and timings, plus draw tensors.");

    // Build identity for bug reports: git commit + web file version.
    const buildInfo = document.createElement("div");
    buildInfo.className = "vnccs-uc-build-info";
    buildInfo.textContent = "UniCanvas build: loading...";
    buildInfo.title = "Commit and web file version - copy this into bug reports";
    fetch("/vnccs/unicanvas/build_info", { cache: "no-store" })
      .then((res) => res.json())
      .then((info) => {
        buildInfo.textContent = "UniCanvas build: " + (info.commit || "unknown") + " - files " + (info.version || "?");
      })
      .catch(() => { buildInfo.textContent = "UniCanvas build: unavailable"; });
    panel.appendChild(buildInfo);
    const closeBtn = this._button("Close", "vnccs-uc-btn", () => {
      panel.remove();
      this._vnccsSettingsPopover = null;
      document.removeEventListener("pointerdown", this._vnccsSettingsOutside, true);
    }, "Close settings");
    panel.appendChild(closeBtn);
    this.container.appendChild(panel);
    this.anchorPopoverTo(panel, this.gearBtn, this.container);
    installCustomSelects(panel);
    this._vnccsSettingsPopover = panel;
    this._vnccsSettingsOutside = (event) => {
      if (panel.contains(event.target) || this.gearBtn.contains(event.target)) return;
      // Custom selects open their option menu on document.body with
      // bubble-phase guards, so a click on a row would reach this capture-phase
      // handler first and dismiss the whole panel mid-edit. The menu belongs to
      // the select inside the panel: choosing an option commits the value and
      // keeps the panel open (spec 4.3/4.4).
      if (event.target?.closest?.(".vnccs-custom-select-menu")) return;
      panel.remove();
      this._vnccsSettingsPopover = null;
      document.removeEventListener("pointerdown", this._vnccsSettingsOutside, true);
    };
    document.addEventListener("pointerdown", this._vnccsSettingsOutside, true);
  }

  dispose() {
    this.poseEditor?.dispose();
    if (this._disposed) return;
    try {
      this.closeColorMatchPreview?.(true);
      if (!this._isRestoring) void this.flushStateUpload(true);
    } catch (err) {
      console.warn("[VNCCS UniCanvas] Final state flush failed during disposal", err);
    }
    this._disposed = true;
    disposeModelDependencies(this);
    this._detachMcp?.();
    this._removeScaleEdit?.();
    this.closeEditReferenceImages();
    teardownUniCanvasWidgetModes(this);
    this._panoramaImportClose?.();
    this.panoramaOrbit?.dispose();
    this.panorama?.dispose();
    this._eventAbortController?.abort();
    this._eventAbortController = null;
    this.stopDrawProgressPolling();
    if (this.presetDownloadTimer) window.clearInterval(this.presetDownloadTimer);
    this.presetDownloadTimer = null;
    for (const timer of [
      this.stateUploadTimer,
      this.settingsSyncTimer,
      this.fullSyncTimer,
      this.deferredCanvasCommitTimer,
      this.snapTimeout,
    ]) window.clearTimeout(timer);
    this.stateUploadTimer = null;
    this.settingsSyncTimer = null;
    this.fullSyncTimer = null;
    this.deferredCanvasCommitTimer = null;
    this.snapTimeout = null;
    this.pendingStateUpload = null;
    this._customSelectController?.disconnect();
    this._customSelectController = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }
}

app.registerExtension({
  name: "VNCCS.UniCanvas",
  settings: [
    ...promptEnhanceSettingDefs(() => Object.values(UNICANVAS_MODEL_MODULES).map((module) => ({ key: module.key, label: module.label }))),
    {
      id: UNICANVAS_STANDALONE_SETTING_ID,
      category: ["VNCCS", "UniCanvas", "Standalone sidebar"],
      name: "Show the standalone UniCanvas sidebar tab",
      tooltip: "Adds a UniCanvas workspace to the ComfyUI sidebar that works without a node or workflow.",
      type: "boolean",
      defaultValue: true,
      onChange(value) {
        // Before setup() the sidebar API may not exist yet; setup() applies the stored value.
        if (app.extensionManager?.registerSidebarTab) syncUniCanvasStandaloneSidebarTab(UniCanvasWidget, value === true);
      },
    },
    uniCanvasMcpSetting,
  ],
  setup() {
    // Help "?" tooltips render in a body-level layer so no sidebar clips them.
    installUniCanvasHelpTooltips();
    // Optional standalone Unicanvas sidebar tab (no node, no workflow), enabled by default.
    fetch("/vnccs/unicanvas/build_info", { cache: "no-store" })
      .then((res) => res.json())
      .then((info) => console.info("[VNCCS UniCanvas] build " + (info.commit || "unknown") + " - files " + (info.version || "?")))
      .catch(() => {});
    syncUniCanvasStandaloneSidebarTab(UniCanvasWidget, readUniCanvasStandaloneSetting());
    if (app._vnccsUniCanvasPanoramaQueueSync) return;
    const queuePrompt = app.queuePrompt;
    if (typeof queuePrompt !== "function") return;
    app._vnccsUniCanvasPanoramaQueueSync = true;
    app.queuePrompt = async function () {
      const widgets = [...new Set((app.graph?._nodes || [])
        .filter(node => node.mode !== 2 && node.mode !== 4)
        .map(node => node.uniCanvasWidget).filter(Boolean))];
      const revisions = new Map(widgets.map(widget => [widget, widget._stateLoadRevision]));
      const draws = widgets.filter(widget => widget.drawInProgress && widget._drawViaQueue);
      const locked = [];
      try {
        for (const widget of widgets) {
          if (widget._disposed || widget._isRestoring || widget._canvasOperation || widget.isPointerDown
              || widget.historyGestureActive || widget.transformDraft || widget.poseEditor?.isGestureActive?.()) {
            throw new Error("Finish the UniCanvas edit before queueing");
          }
        }
        // Hold every document until graph serialization, including while another widget saves.
        for (const widget of widgets) {
          if (!widget._queuePreparing) {
            widget.closeColorMatchPreview?.(true);
            widget.poseEditor?.studio?.animationTimeline?.stopPlayback?.();
            if (widget.poseEditor?.studio) widget.poseEditor.studio._libraryLoadToken = (widget.poseEditor.studio._libraryLoadToken || 0) + 1;
            widget._importRevision = (widget._importRevision || 0) + 1;
          }
          widget._queuePreparing = (widget._queuePreparing || 0) + 1;
          locked.push(widget);
          widget.syncInteractionLock();
        }
        for (const widget of widgets) await widget.preparePanoramaForQueue();
        if (widgets.some(widget => widget._disposed || widget._isRestoring || revisions.get(widget) !== widget._stateLoadRevision)) {
          throw new Error("The UniCanvas document changed while preparing the queue. Queue again.");
        }
        if (draws.some(widget => widget._stopRequested)) {
          throw Object.assign(new Error("Generation stopped"), { cancelled: true });
        }
        return await queuePrompt.apply(this, arguments);
      } finally {
        for (const widget of locked) {
          widget._queuePreparing--;
          widget.syncInteractionLock();
        }
      }
    };
  },
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "VNCCS_UniCanvas") return;

    const syncUniCanvasDOMWidgetWidth = (node) => {
      const widget = node?.widgets?.find((w) => w.name === "unicanvas_ui");
      const nodeWidth = Number(node?.size?.[0]);
      if (widget && Number.isFinite(nodeWidth) && nodeWidth > 0) {
        if (!widget._vnccsWidthBound) {
          Object.defineProperty(widget, "width", {
            configurable: true,
            get() {
              const width = Number(this._node?.size?.[0]);
              return Number.isFinite(width) && width > 0 ? width : undefined;
            },
            set(_value) {
              // Keep this DOM widget tied to the node width, matching Pose Studio.
            },
          });
          widget._vnccsWidthBound = true;
        }
        if (typeof widget.triggerDraw === "function") widget.triggerDraw();
      }
    };

    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onCreated?.apply(this, arguments);
      this.setSize([1280, 1280]);
      this.uniCanvasWidget = new UniCanvasWidget(this);
      installUniCanvasWidgetModes(this.uniCanvasWidget);
      const domWidget = this.addDOMWidget("unicanvas_ui", "ui", this.uniCanvasWidget.container, {
        serialize: false,
        hideOnZoom: false,
      });
      this.uniCanvasDOMWidget = domWidget;
      syncUniCanvasDOMWidgetWidth(this);
      requestAnimationFrame(() => syncUniCanvasDOMWidgetWidth(this));
      const stateWidget = this.widgets?.find((w) => w.name === "unicanvas_state");
      if (stateWidget) {
        stateWidget.type = "hidden";
        stateWidget.hidden = true;
        stateWidget.computeSize = () => [0, -4];
        stateWidget.serializeValue = async () => this.uniCanvasWidget.serializeStateForPrompt(stateWidget.value);
        if (stateWidget.element) stateWidget.element.style.display = "none";
      }
      this._vnccsUniCanvasInitTimer = setTimeout(() => {
        this.uniCanvasWidget?.resize();
        this.uniCanvasWidget?.fitInitialView();
        this.uniCanvasWidget?.render();
      }, 50);
    };

    const onResize = nodeType.prototype.onResize;
    nodeType.prototype.onResize = function () {
      onResize?.apply(this, arguments);
      syncUniCanvasDOMWidgetWidth(this);
      clearTimeout(this._vnccsUniCanvasResizeTimer);
      this._vnccsUniCanvasResizeTimer = setTimeout(() => {
        syncUniCanvasDOMWidgetWidth(this);
        this.uniCanvasWidget?.resize();
      }, 50);
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      onConfigure?.apply(this, arguments);
      clearTimeout(this._vnccsUniCanvasConfigureTimer);
      if (this.uniCanvasWidget) {
        this.uniCanvasWidget._isRestoring = true;
        this.uniCanvasWidget._mcpRevision++;
        this.uniCanvasWidget._stateLoadRevision = (this.uniCanvasWidget._stateLoadRevision || 0) + 1;
        this.uniCanvasWidget._stateRestoreRevision = (this.uniCanvasWidget._stateRestoreRevision || 0) + 1;
        this.uniCanvasWidget._importRevision = (this.uniCanvasWidget._importRevision || 0) + 1;
      }
      this._vnccsUniCanvasConfigureTimer = setTimeout(async () => {
        if (!this.uniCanvasWidget) return;
        syncUniCanvasDOMWidgetWidth(this);
        this.uniCanvasWidget._isRestoring = true;
        const restore = this.uniCanvasWidget._loadFromNode();
        const revision = this.uniCanvasWidget._stateLoadRevision;
        await restore;
        if (!this.uniCanvasWidget || this.uniCanvasWidget._disposed || revision !== this.uniCanvasWidget._stateLoadRevision) return;
        this.uniCanvasWidget._isRestoring = false;
        this.uniCanvasWidget.updateHistoryButtons();
        this.uniCanvasWidget.renderLayerList();
        this.uniCanvasWidget.resize();
        this.uniCanvasWidget.fitInitialView();
        this.uniCanvasWidget.syncPoseToolToActiveLayer();
        // A loaded workflow restores the config link without a connection event.
        this.uniCanvasWidget.syncPromptControls();
        this.uniCanvasWidget.render();
      }, 100);
    };

    const onConnectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function (type, index) {
      onConnectionsChange?.apply(this, arguments);
      // Linking or unlinking `config` changes which model-selection panels are reachable and whether
      // the Mode select is pinned, so the prompt controls follow the link immediately instead of
      // waiting for an unrelated widget event.
      if (this.inputs?.[index]?.name !== "config") return;
      this.uniCanvasWidget?.syncPromptControls();
      this.uniCanvasWidget?.renderModelSelectionControls();
    };

    const onSerialize = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function (o) {
      const canvasWidget = this.uniCanvasWidget;
      if (canvasWidget && !canvasWidget._isRestoring) {
        const stateWidget = this.widgets?.find((w) => w.name === "unicanvas_state");
        const staleValue = stateWidget?.value;
        void canvasWidget.snapshotForWorkflow();
        if (Array.isArray(o?.widgets_values) && stateWidget && stateWidget.value !== staleValue) {
          o.widgets_values = o.widgets_values.map((value) => (value === staleValue ? stateWidget.value : value));
        }
      }
      return onSerialize?.apply(this, arguments);
    };

    const onRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      clearTimeout(this._vnccsUniCanvasInitTimer);
      clearTimeout(this._vnccsUniCanvasResizeTimer);
      clearTimeout(this._vnccsUniCanvasConfigureTimer);
      teardownUniCanvasWidgetModes(this.uniCanvasWidget);
      this.uniCanvasWidget?.dispose();
      onRemoved?.apply(this, arguments);
    };
  },
});

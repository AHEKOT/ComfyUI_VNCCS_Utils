/**
 * VNCCS UniCanvas - fullscreen mode and standalone sidebar mode.
 *
 * The logic lives outside vnccs_unicanvas.js on purpose: parallel feature
 * branches share that file, so everything here hooks in through two small
 * calls (installUniCanvasWidgetModes and registerUniCanvasStandaloneSidebarTab).
 */

import { app } from "../../../scripts/app.js";
import { STANDALONE_STYLES } from "./standalone_theme.mjs?v=1797092400000";

export const UNICANVAS_STANDALONE_STORAGE_KEY = "vnccs-unicanvas-standalone";

const UNICANVAS_STANDALONE_TAB_ID = "vnccs-unicanvas-standalone";
const UNICANVAS_STANDALONE_BODY_CLASS = "vnccs-unicanvas-standalone-mode";
const UNICANVAS_PANELS_HIDDEN_CLASS = "vnccs-uc2-panels-hidden";
const UNICANVAS_SIDEBAR_ICON_CLASS = "vnccs-unicanvas-sidebar-icon";
const UNICANVAS_MODE_STYLE_ID = "vnccs-unicanvas-modes-styles";
const UNICANVAS_FULLSCREEN_CLASS = "vnccs-uc-fullscreen";

const BRUSH_SIZE_MIN = 1;
const BRUSH_SIZE_MAX = 220;
const BRUSH_SIZE_STEP = 4;

// The UniCanvas shortcut map, active whenever the canvas has focus (fullscreen or not).
export const TOOL_SHORTCUTS = Object.freeze({
  b: "brush",
  v: "move",
  e: "eraser",
  m: "brush",
  l: "lasso",
  s: "rect",
});

const FULLSCREEN_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/></svg>';
const EXIT_FULLSCREEN_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>';
const TRUE_FULLSCREEN_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/><path d="M13 7h4a2 2 0 0 1 2 2v4"/><path d="M11 17H7a2 2 0 0 1-2-2v-4"/></svg>';

const UNICANVAS_MODE_STYLES = `
.vnccs-uc2-standalone-shell { position: fixed; top: 0; bottom: 0; display: flex; z-index: 1; visibility: visible; pointer-events: auto; background: var(--base-background, var(--bg-color)); }
.vnccs-uc2-standalone-shell > .vnccs-unicanvas { flex: 1 1 auto; width: 100%; min-width: 0; min-height: 0; }
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) #comfyui-body-top,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .comfyui-body-top,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) #comfy-menu,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .comfyui-menu { display: none !important; }
/* Standalone owns the page from its top edge; workflow chrome belongs to graph mode. */
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) #graph-canvas-container { position: fixed !important; inset: 0 !important; width: 100% !important; height: 100% !important; }
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .workflow-tabs-container,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) [data-testid="topbar-workflow-tabs"],
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) div:has(+ .splitter-overlay-bottom),
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) div:has(+ [data-testid="graph-canvas-gutter"]) { display: none !important; }
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .splitter-overlay-bottom,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) [data-testid="graph-canvas-gutter"] { margin: 0 !important; }
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .graph-canvas-panel { visibility: hidden; }
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .side-bar-panel:has([data-vnccs-unicanvas-mount]),
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .side-bar-panel:has([data-vnccs-unicanvas-mount]) + .p-splitter-gutter { display: none !important; }
/* Share ComfyUI's overlay context; its rail, menus and dock stay above our workspace. */
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .side-tool-bar-container,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .bottom-panel,
body:is(.${UNICANVAS_STANDALONE_BODY_CLASS},.vnccs-flow-standalone-mode) .p-splitter-gutter:has(+ .bottom-panel) { position: relative; z-index: 2; }
.vnccs-uc-stage-wrap { position: relative; }
.vnccs-uc2-fullscreen-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.vnccs-uc2-fullscreen-btn.exit { background: #e5484d; border-color: #e5484d; color: #fff; }
.vnccs-uc2-fullscreen-btn.exit:hover { background: #f2555a; }
.vnccs-uc2-fullscreen-portal { position: fixed; inset: 0; z-index: 2147482000; display: flex; flex-direction: column; background: #0e0b12; }
.vnccs-uc2-fullscreen-portal > .vnccs-unicanvas { flex: 1 1 auto; min-height: 0; min-width: 0; }
.vnccs-uc2-fullscreen-chrome { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: #171320; color: #e8e8f0; border-bottom: 1px solid rgba(255, 255, 255, 0.1); }
.vnccs-uc2-fullscreen-title { flex: 1 1 auto; font: 700 13px/1.2 inherit; letter-spacing: 0.04em; text-transform: uppercase; }
.vnccs-uc2-true-fullscreen { width: 30px; height: 30px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--uc-border, rgba(255, 255, 255, 0.14)); border-radius: 8px; background: var(--uc-surface, rgba(255, 255, 255, 0.045)); color: inherit; cursor: pointer; font: inherit; }
.vnccs-uc2-true-fullscreen svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.vnccs-uc2-true-fullscreen.active { border-color: rgba(255, 143, 163, 0.7); background: rgba(255, 143, 163, 0.18); color: #ffdce5; }
.vnccs-uc2-true-fullscreen:hover { background: var(--uc-hover, rgba(255, 255, 255, 0.1)); }
.vnccs-uc2-toasts { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 60; display: flex; flex-direction: column; gap: 6px; width: min(420px, calc(100% - 24px)); pointer-events: none; }
.vnccs-uc2-toast { display: flex; align-items: flex-start; gap: 10px; padding: 9px 10px 9px 12px; border: 1px solid rgba(80, 200, 140, 0.55); border-left-width: 3px; border-radius: 10px; background: rgba(18, 15, 26, 0.96); color: #e8e8f0; font: 12px/1.35 inherit; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5); pointer-events: auto; }
.vnccs-uc2-toast.error { border-color: rgba(229, 72, 77, 0.75); }
.vnccs-uc2-toast-body { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.vnccs-uc2-toast-title { font-weight: 800; margin-bottom: 2px; }
.vnccs-uc2-toast-close { flex: 0 0 auto; border: 0; background: none; color: inherit; opacity: 0.7; cursor: pointer; font: 700 14px/1 inherit; padding: 0 2px; }
/* Save to output: top-right of the right sidebar, kept visible whatever the sidebar shows (pose editing too). */
.vnccs-uc2-save-actions { display: flex; flex: 0 0 auto; }
.vnccs-uc2-save-actions .vnccs-uc-btn { flex: 1 1 auto; }
.vnccs-unicanvas.vnccs-uc-pose-editing .vnccs-uc-side > .vnccs-uc2-save-actions { display: flex !important; }
.${UNICANVAS_PANELS_HIDDEN_CLASS} .vnccs-uc-left, .${UNICANVAS_PANELS_HIDDEN_CLASS} .vnccs-uc-side { display: none !important; }
.vnccs-uc-fullscreen .vnccs-uc-tools { zoom: calc(var(--vnccs-uc-ui-scale, 1) * 0.5); }
/* The node fullscreen portal still needs to lift ComfyUI dialogs and their scrim. */
body:has(.vnccs-uc2-fullscreen-portal) .p-dialog-mask,
body:has(.vnccs-uc2-fullscreen-portal) .comfy-modal,
body:has(.vnccs-uc2-fullscreen-portal) [role="dialog"],
body:has(.vnccs-uc2-fullscreen-portal) [role="alertdialog"] { z-index: 2147484000 !important; }
`;

export function ensureUniCanvasModeStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(UNICANVAS_MODE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = UNICANVAS_MODE_STYLE_ID;
  style.textContent = UNICANVAS_MODE_STYLES + STANDALONE_STYLES;
  document.head.appendChild(style);
}

export function isUniCanvasTextTarget(event) {
  const target = event?.target;
  return Boolean(target?.closest?.("input, textarea, select, [contenteditable]"));
}

export function isUniCanvasModalOpen(widget) {
  // The widget's confirm/prompt modal owns Enter and Escape while it is open.
  return Boolean(widget?.container?.querySelector(".vnccs-uc-modal-overlay, [data-edit-refs-popover]"));
}

function isUniCanvasCanvasFocused(widget, event) {
  const target = event?.target;
  return Boolean(target && widget?.canvas && (target === widget.canvas || widget.canvas.contains(target)));
}

export function setUniCanvasBrushSize(widget, value) {
  const size = Math.max(BRUSH_SIZE_MIN, Math.min(BRUSH_SIZE_MAX, Math.round(Number(value) || BRUSH_SIZE_MIN)));
  if (size === widget.brushSize) return;
  widget.brushSize = size;
  // The slider stays in sync on every step (repo realtime rule).
  for (const input of widget.toolSettings?.querySelectorAll('[data-control="brushSize"]') || []) {
    input.value = String(size);
  }
  widget.updateToolPreviewOverlay?.();
  widget.updateHud?.();
  widget.requestRender?.();
}

export function toggleUniCanvasPanels(widget) {
  widget.container.classList.toggle(UNICANVAS_PANELS_HIDDEN_CLASS);
  widget.resize?.();
  widget.requestRender?.();
}

function consumeUniCanvasShortcut(event) {
  // The canvas owns the key while it has focus, so the graph's global shortcuts
  // must not also run for it.
  event.preventDefault();
  event.stopPropagation();
}

export function handleUniCanvasShortcut(widget, event, options = null) {
  if (!widget || !event || isUniCanvasTextTarget(event)) return false;
  if (widget._canvasOperation) { consumeUniCanvasShortcut(event); return true; }
  // An open modal owns the keyboard: Enter activates its confirm button and
  // Escape closes the modal instead of leaving fullscreen or switching tools.
  if (isUniCanvasModalOpen(widget)) return false;
  const key = String(event.key || "");
  if (widget.editingBlocked) {
    if (!isUniCanvasCanvasFocused(widget, event) && !isUniCanvasHistoryCombo(event) && key !== "Escape") return false;
    if (key === "Escape" && widget._vnccsFullscreen) {
      consumeUniCanvasShortcut(event); exitUniCanvasFullscreen(widget); return true;
    }
    if (key === "Tab" && isUniCanvasCanvasFocused(widget, event)) {
      consumeUniCanvasShortcut(event); toggleUniCanvasPanels(widget); return true;
    }
    if (key === " " && isUniCanvasCanvasFocused(widget, event)) {
      consumeUniCanvasShortcut(event); widget.setTool("pan"); return true;
    }
    if (isUniCanvasCanvasFocused(widget, event) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const tool = key.length === 1 ? TOOL_SHORTCUTS[key.toLowerCase()] : null;
      if (tool) { consumeUniCanvasShortcut(event); widget.setTool(tool); return true; }
      if (key === "[" || key === "]") {
        consumeUniCanvasShortcut(event); setUniCanvasBrushSize(widget, widget.brushSize + (key === "[" ? -BRUSH_SIZE_STEP : BRUSH_SIZE_STEP)); return true;
      }
    }
    consumeUniCanvasShortcut(event); return true;
  }
  // Pose editing owns Enter/Esc first: both save the pose and leave the editor (a Pose
  // Studio dialog keeps them). A second Esc then leaves fullscreen.
  if ((key === "Escape" || key === "Enter") && widget.tool === "pose" && widget.poseEditSession
    && !widget.container?.querySelector?.(".vnccs-uc-pose-root [class*='modal']:not([hidden])")) {
    consumeUniCanvasShortcut(event);
    widget.finishPoseEdit?.(true);
    return true;
  }
  // An open Free Transform owns Enter (apply) and Esc (cancel), as in Photoshop.
  if ((key === "Escape" || key === "Enter") && widget.transformDraft) {
    consumeUniCanvasShortcut(event);
    if (key === "Enter") widget.applyTransformDraft?.();
    else widget.cancelTransformDraft?.();
    return true;
  }
  // Pose editing: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z walk the mannequin's history from anywhere in
  // the widget (the Pose Studio viewport has focus then, not the canvas).
  const historyKey = (event.ctrlKey || event.metaKey) && !event.altKey ? key.toLowerCase() : "";
  if ((historyKey === "z" || historyKey === "y") && widget.tool === "pose" && widget.poseEditSession
    && widget.container?.contains?.(event.target)) {
    consumeUniCanvasShortcut(event);
    if (historyKey === "y" || event.shiftKey) widget.redo();
    else widget.undo();
    return true;
  }
  // Esc leaves the active tool before it leaves fullscreen: brush/eraser/mask/...
  // return to Move layer on the first Esc, and the next Esc (tool is move/pan
  // then) reaches the fullscreen exit below. Move/pan pass straight through.
  if (key === "Escape" && widget.tool !== "move" && widget.tool !== "pan") {
    consumeUniCanvasShortcut(event);
    widget.setTool("move");
    return true;
  }
  // Esc exits fullscreen from anywhere inside the fullscreen (chrome behavior).
  if (key === "Escape" && widget._vnccsFullscreen) {
    consumeUniCanvasShortcut(event);
    exitUniCanvasFullscreen(widget);
    return true;
  }
  const lower = key.toLowerCase();
  const modifier = event.ctrlKey || event.metaKey;
  // History: Ctrl+Z / Ctrl+Shift+Z. In fullscreen and in the standalone tab the
  // keys count no matter which element inside the widget holds the focus (the
  // fullscreen capture listener already routes them here; the focus may sit on
  // a panel button); elsewhere the canvas still has to hold the focus.
  const historyFocusBypass = Boolean(widget._vnccsFullscreen)
    || (Boolean(widget.standalone) && Boolean(widget.container?.isConnected))
    || Boolean(options?.historyBypass);
  if (modifier && !event.altKey && (lower === "z" || lower === "y")) {
    if (!historyFocusBypass && !isUniCanvasCanvasFocused(widget, event)) return false;
    consumeUniCanvasShortcut(event);
    if (lower === "y" || event.shiftKey) widget.redo();
    else widget.undo();
    return true;
  }
  // The rest of the shortcut map is active only while the canvas has focus
  // (spec 5), fullscreen or not.
  if (!isUniCanvasCanvasFocused(widget, event)) return false;
  if (modifier || event.altKey) return false;
  // Tools: B/M brush, V move, E eraser, L lasso, S shape.
  if (key.length === 1 && Object.prototype.hasOwnProperty.call(TOOL_SHORTCUTS, lower)) {
    consumeUniCanvasShortcut(event);
    widget.setTool(TOOL_SHORTCUTS[lower]);
    return true;
  }
  // Brush size: [ / ].
  if (key === "[") {
    consumeUniCanvasShortcut(event);
    setUniCanvasBrushSize(widget, widget.brushSize - BRUSH_SIZE_STEP);
    return true;
  }
  if (key === "]") {
    consumeUniCanvasShortcut(event);
    setUniCanvasBrushSize(widget, widget.brushSize + BRUSH_SIZE_STEP);
    return true;
  }
  // Tab toggles panel visibility.
  if (key === "Tab") {
    consumeUniCanvasShortcut(event);
    toggleUniCanvasPanels(widget);
    return true;
  }
  return false;
}

function installUniCanvasShortcuts(widget) {
  if (widget.canvas) {
    widget.canvas.tabIndex = 0;
    widget.canvas.setAttribute("aria-label", "UniCanvas stage");
    widget.canvas.addEventListener("pointerdown", () => {
      widget.canvas.focus({ preventScroll: true });
    });
  }
  widget.container.addEventListener("keydown", (event) => {
    handleUniCanvasShortcut(widget, event);
  });
  // Pose Studio's WebGL viewport does not take keyboard focus, so while a pose is edited the
  // history keys arrive on the document. They count when the last click was inside this widget.
  const controller = new AbortController();
  widget._vnccsPoseKeysAbort = controller;
  document.addEventListener("pointerdown", (event) => {
    widget._vnccsPointerInside = Boolean(widget.container?.contains?.(event.target));
  }, { capture: true, signal: controller.signal });
  document.addEventListener("keydown", (event) => {
    if (!widget.poseEditSession || widget.tool !== "pose" || !widget._vnccsPointerInside) return;
    if (widget.container?.contains?.(event.target) || isUniCanvasTextTarget(event)) return; // the container handler has it
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = String(event.key || "").toLowerCase();
    if (key !== "z" && key !== "y") return;
    consumeUniCanvasShortcut(event);
    if (key === "y" || event.shiftKey) widget.redo();
    else widget.undo();
  }, { signal: controller.signal });
}

// ---------------------------------------------------------------------------
// History isolation: Ctrl+Z / Ctrl+Y never reach ComfyUI's graph undo/redo
// while a UniCanvas surface owns the interaction
// ---------------------------------------------------------------------------

// ComfyUI's keybind handler listens on window in the BUBBLE phase
// (useEventListener in GraphView.vue) and routes Ctrl+Z / Ctrl+Y to the
// Comfy.Undo / Comfy.Redo commands, which revert the node workflow. A stray
// key pressed while the user works inside a UniCanvas surface must never get
// there: undoing the graph re-configures the node, which collapses an open
// fullscreen and "refreshes" the workflow under the user's hands.
//
// A UniCanvas surface owns the history keys when
//   - interaction belongs to the active standalone workspace,
//   - the widget is in fullscreen, or
//   - the last pointerdown landed inside the widget (node mode; the DOM
//     widget does not hold keyboard focus reliably) or its canvas is focused.
// The capture listeners below register at module import, so they always run
// before the bubble-phase keybind handler; a focused text field keeps its
// native undo in every case.
const uniCanvasModeWidgets = new Set();
let standaloneHistoryWidget = null;
let uniCanvasHistoryLastClaimAt = 0;

// Hover tracking: in node mode the widget does not hold keyboard focus, so the
// mouse being over the widget is what makes Ctrl+Z belong to it. pointerover
// targets only land inside the container while the widget actually receives
// pointer events (ComfyUI toggles that as the mouse crosses the node).
function trackUniCanvasPointerHover(event) {
  for (const widget of uniCanvasModeWidgets) {
    widget._vnccsPointerHover = Boolean(widget.container?.isConnected && widget.container.contains(event.target));
  }
}

function uniCanvasHistoryOwner(event) {
  if (document.body.classList.contains(UNICANVAS_STANDALONE_BODY_CLASS) && standaloneHistoryWidget) {
    const target = event?.target;
    if (standaloneHistoryWidget.container.contains(target)) return standaloneHistoryWidget;
    if ((target === document.body || target === document.documentElement)
      && standaloneHistoryWidget._vnccsPointerInside) return standaloneHistoryWidget;
    return null; // Native menus, dialogs and the console keep their keyboard.
  }
  for (const widget of uniCanvasModeWidgets) {
    if (widget.editingBlocked && widget.container?.contains(event.target)) return widget;
  }
  for (const widget of uniCanvasModeWidgets) {
    if (widget._vnccsFullscreen) return widget;
  }
  for (const widget of uniCanvasModeWidgets) {
    if (widget._vnccsPointerHover || widget._vnccsPointerInside || isUniCanvasCanvasFocused(widget, event)) return widget;
  }
  return null;
}

function isUniCanvasHistoryCombo(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false;
  const key = String(event.key || "").toLowerCase();
  return key === "z" || key === "y";
}

function uniCanvasOwnsFullKeyboard(widget) {
  // Once owned, standalone/fullscreen isolate all keys; node mode only claims history.
  return Boolean(widget._vnccsFullscreen)
    || (Boolean(widget.standalone) && document.body.classList.contains(UNICANVAS_STANDALONE_BODY_CLASS));
}

function uniCanvasGenerationControlOwnsKey(widget, event) {
  return widget.editingBlocked && !widget._canvasOperation && !widget.stopBtn?.contains(event.target) && !widget.isInteractionBlocked?.(event)
    && (isUniCanvasTextTarget(event) || (!isUniCanvasCanvasFocused(widget, event) && !isUniCanvasHistoryCombo(event) && event.key !== "Escape"));
}

function handleUniCanvasHistoryKeyDown(event) {
  // Belt and braces: the tracker gate must exist before its rAF callback runs.
  installUniCanvasChangeTrackerGate();
  const widget = uniCanvasHistoryOwner(event);
  if (!widget || widget._disposed) return;
  if (uniCanvasGenerationControlOwnsKey(widget, event)) return;
  if (widget.editingBlocked) {
    if (widget._canvasOperation || widget.isInteractionBlocked?.(event)) {
      if (event.key !== "Tab") event.preventDefault();
      event.stopImmediatePropagation(); return;
    }
    if (widget.stopBtn?.contains(event.target) && ["Enter", " "].includes(event.key)) {
      event.preventDefault(); event.stopImmediatePropagation(); void widget.stopDraw?.(); return;
    }
    if (isUniCanvasTextTarget(event)) {
      event.stopImmediatePropagation(); return;
    }
    if (!isUniCanvasCanvasFocused(widget, event) && !isUniCanvasHistoryCombo(event) && event.key !== "Escape") return;
  }
  uniCanvasHistoryLastClaimAt = Date.now();
  const fullKeyboard = uniCanvasOwnsFullKeyboard(widget);
  // Node mode only claims Ctrl+Z / Ctrl+Y; fullscreen/standalone claim everything.
  if (!fullKeyboard && !isUniCanvasHistoryCombo(event)) return;
  // Visible trace so the user can see who took the key (status line of the widget).
  if (isUniCanvasHistoryCombo(event)) {
    const label = String(event.key).toLowerCase() === "y" ? "Redo" : "Undo";
    widget.setStatus?.(`[VNCCS UniCanvas] ${label} key captured`);
  }
  if (isUniCanvasTextTarget(event)) {
    // A focused text field keeps its native editing and undo; ComfyUI still
    // never sees the key.
    widget.handleBboxSizeKey?.(event);
    event.stopImmediatePropagation();
    return;
  }
  // Run the widget map first (undo/redo, tool shortcuts, modal and pose
  // contracts); swallow the key even when the map declines or throws, so
  // nothing ever falls through to the graph. Tab keeps its default when the
  // map did not take it, so focus traversal inside the panels keeps working.
  widget._vnccsHistoryOwner = true;
  let handled;
  try {
    handled = handleUniCanvasShortcut(widget, event, { historyBypass: true });
  } catch (err) {
    console.error("[VNCCS UniCanvas] shortcut handling failed; key stays captured", err);
  } finally {
    delete widget._vnccsHistoryOwner;
  }
  event.stopImmediatePropagation();
  if (!handled && event.key !== "Tab") event.preventDefault();
}

function handleUniCanvasHistoryKeyUp(event) {
  const widget = uniCanvasHistoryOwner(event);
  if (!widget) return;
  if (uniCanvasGenerationControlOwnsKey(widget, event)) return;
  if (isUniCanvasTextTarget(event)) return;
  if (!uniCanvasOwnsFullKeyboard(widget) && !isUniCanvasHistoryCombo(event)) return;
  event.stopImmediatePropagation();
}

function handleUniCanvasHistoryKeyPress(event) {
  const widget = uniCanvasHistoryOwner(event);
  if (!widget) return;
  if (uniCanvasGenerationControlOwnsKey(widget, event)) return;
  if (isUniCanvasTextTarget(event)) return;
  if (!uniCanvasOwnsFullKeyboard(widget)) return;
  event.stopImmediatePropagation();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener("keydown", handleUniCanvasHistoryKeyDown, true);
  window.addEventListener("keyup", handleUniCanvasHistoryKeyUp, true);
  window.addEventListener("keypress", handleUniCanvasHistoryKeyPress, true);
  document.addEventListener("pointerover", trackUniCanvasPointerHover, true);
}

// Belt and braces for the non-keyboard paths (Edit menu, command palette):
// route the core commands through a gate while a UniCanvas surface owns the
// session. Installed lazily on first mode entry - by then ComfyUI has
// registered its core commands.
let uniCanvasUndoGateInstalled = false;

function uniCanvasOwnsHistorySession() {
  if (document.body.classList.contains(UNICANVAS_STANDALONE_BODY_CLASS) && standaloneHistoryWidget) return true;
  for (const widget of uniCanvasModeWidgets) {
    if (widget._vnccsFullscreen) return true;
  }
  // Node mode: a history key we just claimed also owns the session - the
  // command executes synchronously right after the keydown capture, so a
  // short claim window is enough to catch late dispatch paths.
  return Date.now() - uniCanvasHistoryLastClaimAt < 1500;
}

function installUniCanvasGraphUndoGate() {
  if (uniCanvasUndoGateInstalled) return;
  // ComfyUI's command store is a Pinia store exposing only `commands` and
  // `execute` (no getCommand/commandsById), so the only reliable seam is the
  // execute dispatcher itself: wrap it once and refuse Comfy.Undo / Comfy.Redo
  // while a UniCanvas surface owns the history. This covers the Edit menu,
  // the command palette and any keybind route - the graph can never revert.
  const commandStore = app?.extensionManager?.command;
  if (!commandStore || typeof commandStore.execute !== "function" || commandStore._vnccsGate) return;
  const originalExecute = commandStore.execute;
  commandStore._vnccsGate = true;
  commandStore.execute = async function (commandId, ...rest) {
    const id = String(commandId || "");
    if ((id === "Comfy.Undo" || id === "Comfy.Redo") && uniCanvasOwnsHistorySession()) return;
    return originalExecute.call(this, commandId, ...rest);
  };
  uniCanvasUndoGateInstalled = true;
}

// ComfyUI's ChangeTracker.init() registers its OWN window-capture keydown listener
// before any extension loads, and defers the actual work to requestAnimationFrame
// before calling changeTracker.undoRedo(event). That path never touches the command
// store, and stopImmediatePropagation cannot cancel an already-scheduled rAF - so
// the graph reloads (app.loadGraphData) and the node is torn down, which is what
// collapsed fullscreen and "refreshed the workflow" for the user. The only seam
// that covers it is the tracker itself: patch its prototype once so undo/redo
// refuse to run while a UniCanvas surface owns the history keys.
let uniCanvasChangeTrackerGateInstalled = false;

function uniCanvasChangeTracker() {
  try {
    return app?.extensionManager?.workflow?.activeWorkflow?.changeTracker ?? null;
  } catch (_err) {
    return null;
  }
}

function installUniCanvasChangeTrackerGate() {
  if (uniCanvasChangeTrackerGateInstalled) return;
  const tracker = uniCanvasChangeTracker();
  const proto = tracker ? Object.getPrototypeOf(tracker) : null;
  if (!proto || typeof proto.undoRedo !== "function") return;
  if (!proto._vnccsTrackerGate) {
    const originalUndoRedo = proto.undoRedo;
    const originalUndo = proto.undo;
    const originalRedo = proto.redo;
    proto._vnccsTrackerGate = true;
    proto.undoRedo = async function (event) {
      // Claim the key (true = handled) so the tracker's own listener stops here
      // instead of falling through to captureCanvasState.
      if (uniCanvasOwnsHistorySession()) return true;
      return originalUndoRedo.call(this, event);
    };
    if (typeof originalUndo === "function") {
      proto.undo = async function (...args) {
        if (uniCanvasOwnsHistorySession()) return undefined;
        return originalUndo.apply(this, args);
      };
    }
    if (typeof originalRedo === "function") {
      proto.redo = async function (...args) {
        if (uniCanvasOwnsHistorySession()) return undefined;
        return originalRedo.apply(this, args);
      };
    }
  }
  uniCanvasChangeTrackerGateInstalled = true;
}

function toggleUniCanvasTrueFullscreen(widget) {
  const portal = widget?._vnccsFullscreen?.portal;
  const doc = portal?.ownerDocument || (typeof document === "undefined" ? null : document);
  if (!doc) return;
  if (doc.fullscreenElement) {
    const leaving = doc.exitFullscreen?.();
    leaving?.catch?.(() => {});
    return;
  }
  const request = portal?.requestFullscreen?.();
  request?.catch?.((err) => {
    widget.setStatus(`[VNCCS UniCanvas] Browser fullscreen failed: ${err?.message || err}`, true);
  });
}

function buildUniCanvasFullscreenChrome(widget) {
  const chrome = document.createElement("div");
  chrome.className = "vnccs-uc2-fullscreen-chrome";
  const title = document.createElement("span");
  title.className = "vnccs-uc2-fullscreen-title";
  title.textContent = "Unicanvas";
  const trueFullscreenBtn = document.createElement("button");
  trueFullscreenBtn.type = "button";
  trueFullscreenBtn.className = "vnccs-uc2-true-fullscreen";
  trueFullscreenBtn.title = "Toggle browser fullscreen";
  trueFullscreenBtn.innerHTML = TRUE_FULLSCREEN_ICON_SVG;
  trueFullscreenBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleUniCanvasTrueFullscreen(widget);
  });
  // Leaving fullscreen is the corner-bar fullscreen button, which turns into a red X.
  chrome.append(title, trueFullscreenBtn);
  return { chrome, trueFullscreenBtn };
}

export function enterUniCanvasFullscreen(widget) {
  if (!widget || widget._vnccsFullscreen) return;
  ensureUniCanvasModeStyles();
  const container = widget.container;
  const restoreParent = container.parentNode;
  const restoreNextSibling = container.nextSibling;
  const portal = document.createElement("div");
  portal.className = "vnccs-uc2-fullscreen-portal";
  const { chrome, trueFullscreenBtn } = buildUniCanvasFullscreenChrome(widget);
  // Same widget instance is re-parented into the fixed portal; no reload.
  portal.append(chrome, container);
  document.body.appendChild(portal);
  // The vertical tools column renders 50% smaller while fullscreen (user request).
  container.classList.add(UNICANVAS_FULLSCREEN_CLASS);

  // Keyboard isolation for the duration of the fullscreen: window-level
  // capture-phase listeners swallow every key event that is not targeted at
  // input/textarea/select/[contenteditable], so LiteGraph and ComfyUI
  // shortcuts receive nothing. An open widget modal keeps its own Enter and
  // Escape contract, and the UniCanvas shortcut map runs first so the canvas
  // keeps its own keys.
  const modalOwnsKey = (event) => isUniCanvasModalOpen(widget) && (event.key === "Enter" || event.key === "Escape" || event.key === "Tab");
  const onKeyDown = (event) => {
    if (isUniCanvasTextTarget(event)) return;
    if (modalOwnsKey(event)) return;
    if (uniCanvasGenerationControlOwnsKey(widget, event)) return;
    handleUniCanvasShortcut(widget, event);
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const onKeyUp = (event) => {
    if (isUniCanvasTextTarget(event)) return;
    if (modalOwnsKey(event)) return;
    if (uniCanvasGenerationControlOwnsKey(widget, event)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const onKeyPress = (event) => {
    if (isUniCanvasTextTarget(event)) return;
    if (modalOwnsKey(event)) return;
    if (uniCanvasGenerationControlOwnsKey(widget, event)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("keypress", onKeyPress, true);
  const onFullscreenChange = () => {
    if (!widget._vnccsFullscreen) return;
    trueFullscreenBtn.classList.toggle("active", Boolean(document.fullscreenElement));
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);

  // enableUniCanvasGraphNavigationForwarding stays suspended until exit.
  container._vnccsUniCanvasGraphNavigationSuspended = true;

  widget._vnccsFullscreen = {
    portal,
    chrome,
    trueFullscreenBtn,
    restoreParent,
    restoreNextSibling,
    onKeyDown,
    onKeyUp,
    onKeyPress,
    onFullscreenChange,
  };
  installUniCanvasGraphUndoGate();
  installUniCanvasChangeTrackerGate();
  syncUniCanvasFullscreenButton(widget);
  // The graph canvas behind the portal may still hold keyboard focus (entering
  // fullscreen is mouse-only); pull focus into the widget so keys are aimed at
  // UniCanvas from the first press.
  widget.canvas?.focus?.({ preventScroll: true });
  // The ResizeObserver re-lays out; the view fits the new size.
  widget.resize();
  widget.fitView();
  widget.render();
}

export function exitUniCanvasFullscreen(widget) {
  const state = widget?._vnccsFullscreen;
  if (!state) return;
  window.removeEventListener("keydown", state.onKeyDown, true);
  window.removeEventListener("keyup", state.onKeyUp, true);
  window.removeEventListener("keypress", state.onKeyPress, true);
  document.removeEventListener("fullscreenchange", state.onFullscreenChange);
  widget.container._vnccsUniCanvasGraphNavigationSuspended = false;
  widget.container.classList.remove(UNICANVAS_FULLSCREEN_CLASS);
  if (document.fullscreenElement === state.portal) {
    const leaving = document.exitFullscreen?.();
    leaving?.catch?.(() => {});
  }
  state.portal.remove();
  if (state.restoreParent) {
    // Re-insert only when the saved anchor still sits in the saved parent; a
    // re-laid-out DOM widget area leaves a stale sibling reference behind.
    const sibling = state.restoreNextSibling;
    if (sibling && sibling.parentNode === state.restoreParent) {
      state.restoreParent.insertBefore(widget.container, sibling);
    } else {
      state.restoreParent.appendChild(widget.container);
    }
  }
  widget._vnccsFullscreen = null;
  syncUniCanvasFullscreenButton(widget);
  if (!widget._disposed) {
    widget.resize();
    widget.render();
  }
}

function syncUniCanvasFullscreenButton(widget) {
  const btn = widget?._vnccsFullscreenButton;
  if (!btn) return;
  const active = Boolean(widget._vnccsFullscreen);
  const label = active ? "Exit fullscreen" : "Fullscreen";
  btn.classList.toggle("exit", active);
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = active ? EXIT_FULLSCREEN_ICON_SVG : FULLSCREEN_ICON_SVG;
}

function installUniCanvasFullscreenButton(widget) {
  // The standalone tab already fills the window, so a fullscreen toggle there is redundant.
  if (widget.standalone) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "vnccs-uc-icon vnccs-uc2-fullscreen-btn";
  btn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (widget._vnccsFullscreen) exitUniCanvasFullscreen(widget);
    else enterUniCanvasFullscreen(widget);
  });
  // Sits right of the settings gear in the corner bar; in fullscreen it is the red close button.
  const gear = widget.gearBtn;
  if (gear?.parentNode) gear.insertAdjacentElement("afterend", btn);
  else widget.stageWrap.appendChild(btn);
  widget._vnccsFullscreenButton = btn;
  syncUniCanvasFullscreenButton(widget);
}

// A toast inside the UniCanvas container: ComfyUI's own toasts sit under the standalone shell
// and the browser-fullscreen portal, so they would never be seen there.
export function showUniCanvasToast(widget, title, detail = "", kind = "success") {
  const host = widget?.container;
  if (!host) return null;
  let stack = widget._vnccsToastStack;
  if (!stack?.isConnected) {
    stack = document.createElement("div");
    stack.className = "vnccs-uc2-toasts";
    stack.setAttribute("aria-live", "polite");
    host.appendChild(stack);
    widget._vnccsToastStack = stack;
  }
  const toast = document.createElement("div");
  toast.className = `vnccs-uc2-toast ${kind === "error" ? "error" : "success"}`;
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  const body = document.createElement("div");
  body.className = "vnccs-uc2-toast-body";
  const head = document.createElement("div");
  head.className = "vnccs-uc2-toast-title";
  head.textContent = title;
  body.appendChild(head);
  if (detail) body.appendChild(document.createTextNode(detail));
  const close = document.createElement("button");
  close.type = "button";
  close.className = "vnccs-uc2-toast-close";
  close.title = "Close";
  close.textContent = "×";
  const remove = () => toast.remove();
  close.addEventListener("click", (event) => { event.stopPropagation(); remove(); });
  toast.addEventListener("pointerdown", (event) => event.stopPropagation());
  toast.append(body, close);
  stack.appendChild(toast);
  setTimeout(remove, kind === "error" ? 10000 : 5000);
  return toast;
}

// Canvas-pixel rectangle of the generation bbox (world coords minus the canvas origin).
export function uniCanvasBboxPixelRect(bbox, origin) {
  return {
    x: Math.round(Number(bbox?.x || 0) - Number(origin?.x || 0)),
    y: Math.round(Number(bbox?.y || 0) - Number(origin?.y || 0)),
    width: Math.max(1, Math.round(Number(bbox?.width) || 1)),
    height: Math.max(1, Math.round(Number(bbox?.height) || 1)),
  };
}

// Save to output: every visible image layer flattened, cropped to the generation bbox.
export function buildUniCanvasBboxCompositeCanvas(widget) {
  const rect = uniCanvasBboxPixelRect(widget.bbox, widget.origin);
  return widget.makeExportCanvas("image", { width: rect.width, height: rect.height });
}

export function buildUniCanvasCompositeCanvas(widget) {
  // Flattened composite = exactly what flattenLayersToMaster draws: the shared
  // per-layer semantics of widget.drawFlattenedLayers (hi-res layers included),
  // over the whole canvas. Mask layers stay out of it, matching the node's image
  // socket output.
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(widget.size.width));
  out.height = Math.max(1, Math.round(widget.size.height));
  const ctx = widget.configureImageContext(out.getContext("2d"), false);
  widget.drawFlattenedLayers(ctx);
  return out;
}

const canvasToPngBlob = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The canvas could not be encoded as PNG."))), "image/png");
});

export async function saveUniCanvasOutput(widget, layerId = null) {
  // layerId is the layer-context-menu call shape ("Save layer as image" in the
  // layer context menu of a parallel branch): it saves only that layer's PNG on the server.
  // Without it (the standalone "Save to output" button) the bbox crop is downloaded, like Export PSD.
  try {
    if (!layerId) {
      widget.setStatus("[VNCCS UniCanvas] Preparing download...");
      const blob = await canvasToPngBlob(buildUniCanvasBboxCompositeCanvas(widget));
      const fileName = `unicanvas-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.png`;
      widget.downloadBlob(blob, fileName);
      widget.setStatus(`[VNCCS UniCanvas] Downloaded ${fileName}`);
      showUniCanvasToast(widget, "Image downloaded", fileName);
      return;
    }
    widget.setStatus("[VNCCS UniCanvas] Saving to output...");
    const layer = widget.layers.find((item) => item.id === String(layerId));
    if (!layer) throw new Error(`[VNCCS UniCanvas] Layer '${layerId}' was not found.`);
    const payload = { state: { version: 2, layers: [widget.serializeLayer(layer, true)] }, layer_id: String(layerId) };
    const res = await fetch("/vnccs/unicanvas/save_output", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data = {};
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status} ${res.statusText || ""}`.trim());
    const fileName = String(data.path || "").split(/[\\/]/).pop() || "image";
    const size = data.width && data.height ? ` (${data.width}×${data.height})` : "";
    widget.setStatus(`[VNCCS UniCanvas] Saved ${data.path}`);
    showUniCanvasToast(widget, "Saved to output", `${fileName}${size}`);
  } catch (err) {
    const message = String(err?.message || err).replace(/^\[VNCCS UniCanvas\]\s*/, "");
    widget.setStatus(`[VNCCS UniCanvas] Save to output failed: ${message}`, true);
    showUniCanvasToast(widget, "Save to output failed", message, "error");
  }
}

export async function newUniCanvasDocument(widget) {
  if (widget.editingBlocked || widget._disposed) return false;
  return widget.createCanvasDocument();
}

function installUniCanvasOutputActions(widget) {
  // Only the standalone tab needs these: on a node the composite already goes to the
  // node's image output, so Save to output would just duplicate it.
  if (!widget.standalone) return;
  const saveRow = document.createElement("div");
  saveRow.className = "vnccs-uc2-save-actions";
  saveRow.append(widget._button("Save to output", "vnccs-uc-btn", () => void saveUniCanvasOutput(widget), "Download the flattened generation box as a PNG file"));
  widget.side.insertBefore(saveRow, widget.side.firstChild);
  widget._vnccsSaveActions = saveRow;
}

export function installUniCanvasWidgetModes(widget) {
  if (!widget || widget._vnccsModesInstalled) return widget;
  widget._vnccsModesInstalled = true;
  uniCanvasModeWidgets.add(widget);
  ensureUniCanvasModeStyles();
  installUniCanvasShortcuts(widget);
  installUniCanvasFullscreenButton(widget);
  installUniCanvasOutputActions(widget);
  installUniCanvasGraphUndoGate();
  installUniCanvasChangeTrackerGate();
  if (widget.standalone) {
    installStandalonePersistence(widget);
  }
  return widget;
}

// ---------------------------------------------------------------------------
// Standalone sidebar mode: "Unicanvas" tab, chrome hiding, durable persistence
// ---------------------------------------------------------------------------

function writeStandaloneState(widget) {
  // Pixels live in the durable server cache; the browser stores only its pointer.
  const pointer = JSON.stringify({
    saved_at: Date.now(), state: { version: 2, storage: "server_cache", state_id: widget.getStateCacheId(),
      ...(widget.canvasId ? { canvas_id: widget.canvasId } : {}), layers: [] },
  });
  for (const storage of ["sessionStorage", "localStorage"]) {
    try {
      window[storage]?.setItem(UNICANVAS_STANDALONE_STORAGE_KEY, pointer);
    } catch (err) {
      console.info("[VNCCS UniCanvas] Browser storage unavailable; standalone server cache remains active.");
    }
  }
}

const standalonePersistState = new WeakSet();

function installStandalonePersistence(widget) {
  widget.persistCanvasPointer = () => writeStandaloneState(widget);
  standalonePersistState.add(widget);
  const uploadStatePayload = widget.uploadStatePayload;
  widget.saveLocalStateBackup = () => {};
  widget.uploadStatePayload = async (state, keepalive = false) => {
    const saved = await uploadStatePayload.call(widget, state, keepalive);
    if (saved) writeStandaloneState(widget);
    return saved;
  };
  const originalWriteLightStateToWidget = widget.writeLightStateToWidget;
  widget.writeLightStateToWidget = (...args) => {
    const result = originalWriteLightStateToWidget.call(widget, ...args);
    widget.scheduleStateUpload();
    return result;
  };
}

export function flushStandalonePersistence(widget) {
  if (!widget || !standalonePersistState.has(widget)) return;
  standalonePersistState.delete(widget);
  void widget.flushStateUpload(true);
}

export function teardownUniCanvasWidgetModes(widget) {
  if (!widget) return;
  // Runs from widget.dispose()/onRemoved and from the standalone tab destroy():
  // leave fullscreen (without touching a disposed widget) and flush/clear the
  // pending standalone persistence timer.
  uniCanvasModeWidgets.delete(widget);
  exitUniCanvasFullscreen(widget);
  flushStandalonePersistence(widget);
  widget._vnccsPoseKeysAbort?.abort();
  widget._vnccsPoseKeysAbort = null;
}

function readStandalonePersistedStateValue() {
  const pointer = { version: 2, storage: "server_cache", state_id: "vnccs_unicanvas_standalone_tab", layers: [], server_selection: true };
  for (const storage of ["sessionStorage", "localStorage"]) {
    try {
      const raw = window[storage]?.getItem(UNICANVAS_STANDALONE_STORAGE_KEY);
      const state = raw ? JSON.parse(raw)?.state : null;
      if (state && typeof state === "object" && Array.isArray(state.layers)) {
        // Keep old local-only pixels until their first successful server upload.
        return JSON.stringify({ ...state, state_id: typeof state.state_id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(state.state_id) ? state.state_id : pointer.state_id });
      }
    } catch (err) {
      console.warn("[VNCCS UniCanvas] Standalone browser state restore failed", err);
    }
  }
  return JSON.stringify(pointer);
}

function createStandaloneWidget(UniCanvasWidgetClass) {
  // No node and no workflow: the stub only feeds the existing restore pipeline
  // (hidden unicanvas_state widget) and carries a size hint.
  const stubNode = {
    id: undefined,
    unicanvasStandalone: true,
    inputs: [],
    size: [1280, 860],
    widgets: [{ name: "unicanvas_state", value: readStandalonePersistedStateValue() }],
  };
  const widget = new UniCanvasWidgetClass(stubNode);
  widget.standalone = true;
  widget.settings.edit_use_layers_as_reference ??= true;
  widget.container.classList.add("vnccs-uc-standalone");
  widget.syncStandaloneGenerationControls?.();
  widget.syncInferenceControls?.();
  widget.drawBtn.textContent = "Generate";
  widget.donateLink.textContent = "Support MIUProject";
  installUniCanvasWidgetModes(widget);
  return widget;
}

function findUniCanvasSidebarRail(doc) {
  return doc.querySelector("nav.side-tool-bar-container") || doc.querySelector(".side-tool-bar-container");
}

function findUniCanvasStandaloneHost(doc) {
  const graphPane = doc.querySelector(".graph-canvas-panel");
  // Share the native overlay with its rail and menus, above the workflow/header rows.
  for (let parent = findUniCanvasSidebarRail(doc)?.parentElement; parent; parent = parent.parentElement) {
    if (graphPane && parent.contains(graphPane) && ["absolute", "fixed"].includes(doc.defaultView.getComputedStyle(parent).position)) return parent;
  }
  return doc.querySelector("#graph-canvas-container") || doc.body;
}

function applyUniCanvasStandaloneShellInset(shell, doc) {
  const viewportWidth = doc.defaultView?.innerWidth || 0;
  const viewportHeight = doc.defaultView?.innerHeight || 0;
  const hostRect = shell.parentElement?.getBoundingClientRect();
  const positionedHost = shell.parentElement !== doc.body;
  shell.style.position = positionedHost ? "absolute" : "fixed";
  // A positioned native ancestor may start below the viewport or establish a transform.
  const hostLeft = positionedHost ? hostRect.left : 0;
  const hostTop = positionedHost ? hostRect.top : 0;
  const hostRight = positionedHost ? hostRect.right : viewportWidth;
  const hostBottom = positionedHost ? hostRect.bottom : viewportHeight;
  let left = 0, right = viewportWidth, bottom = viewportHeight;
  const railRect = findUniCanvasSidebarRail(doc)?.getBoundingClientRect?.();
  if (railRect && railRect.width > 0 && viewportWidth > 0) {
    if (railRect.left + railRect.width / 2 < viewportWidth / 2) left = Math.ceil(railRect.right);
    else right = Math.floor(railRect.left);
  } else left = 56;
  for (const panel of doc.querySelectorAll(".bottom-panel, #comfyui-body-bottom, .comfyui-body-bottom")) {
    const rect = panel.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.top >= viewportHeight) continue;
    const gutter = panel.previousElementSibling;
    const gutterRect = gutter?.classList.contains("p-splitter-gutter") ? gutter.getBoundingClientRect() : null;
    const top = gutterRect?.height > 0 ? Math.min(rect.top, gutterRect.top) : rect.top;
    bottom = Math.min(bottom, Math.floor(top));
  }
  shell.style.top = `${-hostTop}px`;
  shell.style.left = `${left - hostLeft}px`;
  shell.style.right = `${hostRight - right}px`;
  shell.style.bottom = `${hostBottom - bottom}px`;
}

function watchStandaloneTab(onChange, tabId, iconClass) {
  const state = { button: null, buttonObserver: null, scanObserver: null, disposed: false };
  const evaluate = () => {
    if (state.disposed || !state.button) return;
    onChange(state.button.classList.contains("side-bar-button-selected"));
  };
  const attach = (button) => {
    state.buttonObserver?.disconnect();
    state.button = button;
    state.buttonObserver = new MutationObserver(evaluate);
    state.buttonObserver.observe(button, { attributes: true, attributeFilter: ["class"] });
    evaluate();
  };
  const scan = () => {
    if (state.disposed) return;
    if (state.button && state.button.isConnected) return;
    const byTestId = document.querySelector(`[data-testid="${tabId}-tab-button"]`);
    const iconEl = byTestId || document.querySelector(`.${iconClass}`);
    const button = byTestId || iconEl?.closest?.("button") || null;
    if (button) {
      state.scanObserver?.disconnect();
      state.scanObserver = null;
      attach(button);
    }
  };
  state.scanObserver = new MutationObserver(scan);
  state.scanObserver.observe(document.body, { subtree: true, childList: true });
  scan();
  return {
    isSelected() {
      return Boolean(state.button?.isConnected && state.button.classList.contains("side-bar-button-selected"));
    },
    dispose() {
      state.disposed = true;
      state.buttonObserver?.disconnect();
      state.scanObserver?.disconnect();
    },
  };
}

// ComfyUI setting (Settings > VNCCS) that opts into the standalone sidebar tab. Off by default:
// the tab is an optional workspace, the node-based UniCanvas always works without it.
export const UNICANVAS_STANDALONE_SETTING_ID = "VNCCS.UniCanvas.StandaloneSidebar";

let standaloneTabHandle = null;

export function readUniCanvasStandaloneSetting() {
  try {
    const store = app?.extensionManager?.setting;
    if (typeof store?.get === "function") return store.get(UNICANVAS_STANDALONE_SETTING_ID) === true;
    return app?.ui?.settings?.getSettingValue?.(UNICANVAS_STANDALONE_SETTING_ID, false) === true;
  } catch (_err) {
    return false;
  }
}

// Registers or removes the standalone tab to match the setting; safe to call repeatedly.
export function syncUniCanvasStandaloneSidebarTab(UniCanvasWidgetClass, enabled) {
  if (enabled) {
    if (!standaloneTabHandle) standaloneTabHandle = registerUniCanvasStandaloneSidebarTab(UniCanvasWidgetClass);
    return;
  }
  if (!standaloneTabHandle) return;
  const handle = standaloneTabHandle;
  standaloneTabHandle = null;
  handle.dispose();
}

// Keep the native sidebar, dock and overlay geometry identical for standalone editors.
export function standaloneWorkspace(tabId, iconClass, onActive) {
  ensureUniCanvasModeStyles();
  let widget = null;
  let shell = null;
  let mountContainer = null;
  let parking = null;
  let tabWatcher = null;
  let containerObserver = null;
  let windowResizeHandler = null;
  let layoutObserver = null;
  let layoutMutationObserver = null;
  let layoutFrame = null;
  let active = false;

  const syncStandaloneChrome = () => {
    if (!widget) return;
    if (active) {
      if (widget._vnccsFullscreen) exitUniCanvasFullscreen(widget);
      onActive(true);
      if (!shell) {
        shell = document.createElement("div");
        shell.className = "vnccs-uc2-standalone-shell";
        findUniCanvasStandaloneHost(document).appendChild(shell);
        windowResizeHandler = () => {
          if (layoutFrame !== null) return;
          layoutFrame = requestAnimationFrame(() => {
            layoutFrame = null;
            if (!shell || !widget) return;
            const host = findUniCanvasStandaloneHost(document);
            if (shell.parentNode !== host) host.appendChild(shell);
            applyUniCanvasStandaloneShellInset(shell, document);
            widget.resize?.();
          });
        };
        layoutObserver = new ResizeObserver(windowResizeHandler);
        const observeLayout = () => {
          layoutObserver.disconnect();
          for (const el of document.querySelectorAll(".side-tool-bar-container, .graph-canvas-panel, .bottom-panel, #comfyui-body-bottom, .comfyui-body-bottom")) {
            layoutObserver.observe(el);
          }
          windowResizeHandler();
        };
        layoutMutationObserver = new MutationObserver((records) => {
          if (records.some(record => !shell?.contains(record.target) && !mountContainer?.contains(record.target))) observeLayout();
        });
        layoutMutationObserver.observe(document.body, { subtree: true, childList: true });
        observeLayout();
        window.addEventListener("resize", windowResizeHandler);
      }
      applyUniCanvasStandaloneShellInset(shell, document);
      if (widget.container.parentNode !== shell) shell.appendChild(widget.container);
    } else {
      // Leaving the tab restores the standard ComfyUI chrome.
      if (widget._vnccsFullscreen) exitUniCanvasFullscreen(widget);
      onActive(false);
      if (windowResizeHandler) window.removeEventListener("resize", windowResizeHandler);
      windowResizeHandler = null;
      layoutObserver?.disconnect();
      layoutObserver = null;
      layoutMutationObserver?.disconnect();
      layoutMutationObserver = null;
      if (layoutFrame !== null) cancelAnimationFrame(layoutFrame);
      layoutFrame = null;
      shell?.remove();
      shell = null;
      if (!parking) parking = document.createDocumentFragment();
      (mountContainer?.isConnected ? mountContainer : parking).appendChild(widget.container);
    }
    widget.resize?.();
    widget.requestRender?.();
  };

  const setActive = (next) => {
    if (active === next) return;
    active = next;
    syncStandaloneChrome();
  };

  return {
    mount(container, editor) {
      widget = editor;
      mountContainer = container;
      container.dataset.vnccsUnicanvasMount = "";
      if (!tabWatcher) tabWatcher = watchStandaloneTab(setActive, tabId, iconClass);
      if (!containerObserver && typeof IntersectionObserver === "function") {
        // Belt and braces: hiding/unmounting the tab panel also restores chrome.
        containerObserver = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            // The panel empties (and stops intersecting) once the widget moves into the
            // full-screen shell, so only an unselected tab button may end standalone mode.
            if (!entry.isIntersecting && !tabWatcher?.isSelected()) setActive(false);
          }
        });
      }
      containerObserver?.observe(container);
      setActive(true);
    },
    unmount() {
      setActive(false);
      tabWatcher?.dispose();
      tabWatcher = null;
      containerObserver?.disconnect();
      containerObserver = null;
      mountContainer = null;
      widget = null;
    },
  };
}

export function registerUniCanvasStandaloneSidebarTab(UniCanvasWidgetClass) {
  const extensionManager = app?.extensionManager;
  const registerSidebarTab = extensionManager?.registerSidebarTab;
  if (typeof registerSidebarTab !== "function") return null;
  let widget = null;
  const workspace = standaloneWorkspace(UNICANVAS_STANDALONE_TAB_ID, UNICANVAS_SIDEBAR_ICON_CLASS, active => {
    if (active) document.body.classList.add(UNICANVAS_STANDALONE_BODY_CLASS);
    else document.body.classList.remove(UNICANVAS_STANDALONE_BODY_CLASS);
  });
  const teardown = () => {
    workspace.unmount();
    // The history-isolation capture must never undo into a disposed widget.
    standaloneHistoryWidget = null;
    // Flush and clear the pending persistence timer before disposal.
    teardownUniCanvasWidgetModes(widget);
    widget?.dispose?.();
    widget = null;
  };

  registerSidebarTab.call(extensionManager, {
    id: UNICANVAS_STANDALONE_TAB_ID,
    title: "Unicanvas",
    tooltip: "Unicanvas",
    icon: `pi pi-images ${UNICANVAS_SIDEBAR_ICON_CLASS}`,
    type: "custom",
    render(container) {
      if (!widget) widget = createStandaloneWidget(UniCanvasWidgetClass);
      standaloneHistoryWidget = widget;
      // Read-only E2E hook (tests/e2e): exposes full-resolution layer pixels
      // and a deep clone of a live pose layer's layer.pose for assertions.
      // No behavior change.
      globalThis.__VNCCS_UC_E2E__ = {
        listLayers: () => (widget.layers || []).map((l) => ({ id: l.id, type: l.type })),
        getLayerPixels: (layerId) => {
          const layer = (widget.layers || []).find((l) => l.id === layerId);
          if (!layer?.canvas) return null;
          return {
            width: layer.canvas.width,
            height: layer.canvas.height,
            dataURL: layer.canvas.toDataURL("image/png"),
          };
        },
        getPoseBackdrop: () => widget.poseEditor?.backdrop?.describe?.() ?? null,
        getLayerPose: (layerId) => {
          const layer = (widget.layers || []).find((l) => l.id === layerId);
          // Deep clone: the caller must not be able to mutate layer state.
          return layer?.pose ? JSON.parse(JSON.stringify(layer.pose)) : null;
        },
      };
      workspace.mount(container, widget);
    },
    destroy() {
      teardown();
    },
  });
  return {
    dispose() {
      teardown();
      try {
        extensionManager.unregisterSidebarTab?.(UNICANVAS_STANDALONE_TAB_ID);
      } catch (err) {
        console.warn("[VNCCS UniCanvas] Could not remove the standalone sidebar tab", err);
      }
    },
  };
}

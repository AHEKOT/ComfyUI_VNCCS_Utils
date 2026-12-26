import {
  canvasRequest, createCanvasDocument, deleteCanvasDocument, ensureCanvasDocument,
  openCanvasDocument, renameCanvasDocument,
} from "./documents.mjs?v=1796980200000";
import { applyLayerColorMatch, COLOR_MATCH_METHODS, importPSDFile, removeLayerBackground } from "./layer_tools.mjs?v=1796980200000";
import { buildUniCanvasBboxCompositeCanvas } from "./modes.mjs?v=1796980200000";
import { autoNameLayers } from "./naming.mjs?v=1796980200000";
import { referenceSlotName } from "./prompt_guide.mjs?v=1796980200000";
import { meshCornersToQuad } from "./transform.mjs?v=1796980200000";
import { decompositionAssets, missingDecompositionAssets, rememberDecompositionSelection,
  resolveDecompositionSelection, startDecomposition } from "./decompose.mjs?v=1796980200000";

const ROOT = "/vnccs/unicanvas/mcp";
const CONNECTION_TIMEOUT = 8000;
const HTTP_POLL_DELAY = 1000;
const widgets = new Map();
let socket, httpChannel, connecting, reconnect, handshake, heartbeat, editorEvents;
let enabled;
let httpSupported = false;
let suspended = false;
let nextWidgetId = 0;
const settingsChannel = typeof window !== "undefined" && typeof BroadcastChannel === "function"
  ? new BroadcastChannel("vnccs-unicanvas-mcp") : null;
settingsChannel?.addEventListener("message", event => {
  if (typeof event.data === "boolean") applyEnabled(event.data);
});

function applyEnabled(value) {
  enabled = value;
  clearTimeout(reconnect);
  if (value) resumeConnection();
  else {
    closeConnection();
    scheduleConnectionCheck(5000);
  }
}

function closeSocket() {
  const connection = socket;
  socket = null;
  clearTimeout(handshake);
  clearTimeout(heartbeat);
  connection?.close();
}

function closeConnection() {
  closeSocket();
  const channel = httpChannel;
  httpChannel = null;
  if (!channel) return;
  clearTimeout(channel.timer);
  for (const request of channel.requests) request.abort();
  if (channel.id) void postHttp({ action: "close", browser_id: channel.id }, { keepalive: true }).catch(() => {});
}

function scheduleConnectionCheck(delay = 1500) {
  clearTimeout(reconnect);
  if (!widgets.size || suspended) return;
  reconnect = setTimeout(() => {
    enabled = undefined;
    connect();
  }, delay);
}

export function setUniCanvasMcpEnabled(value) {
  applyEnabled(value);
  settingsChannel?.postMessage(value);
}

export function attachUniCanvasMcp(widget) {
  const id = String(++nextWidgetId);
  widgets.set(id, widget);
  widget._mcpRevision = 0;
  if (!editorEvents) {
    editorEvents = new AbortController();
    const options = { signal: editorEvents.signal };
    window.addEventListener("online", resumeConnection, options);
    window.addEventListener("focus", resumeConnection, options);
    window.addEventListener("blur", () => { if (httpChannel) resumeConnection(); }, options);
    window.addEventListener("pageshow", () => {
      suspended = false;
      resumeConnection();
    }, options);
    window.addEventListener("pagehide", () => {
      suspended = true;
      clearTimeout(reconnect);
      closeConnection();
    }, options);
    document.addEventListener("visibilitychange", () => {
      if (httpChannel || document.visibilityState === "visible") resumeConnection();
    }, options);
  }
  resumeConnection();
  return () => {
    if (!widgets.delete(id) || widgets.size) return;
    editorEvents.abort();
    editorEvents = null;
    clearTimeout(reconnect);
    closeConnection();
    enabled = undefined;
    suspended = false;
  };
}

function resumeConnection() {
  if (suspended || !widgets.size) return;
  if (httpChannel) {
    clearTimeout(httpChannel.timer);
    void pollHttp(httpChannel);
    return;
  }
  if (connecting || socket) return;
  clearTimeout(reconnect);
  enabled = undefined;
  connect();
}

async function connectionRequest(path, options, requests) {
  const controller = new AbortController();
  requests?.add(controller);
  const timeout = setTimeout(() => controller.abort(), CONNECTION_TIMEOUT);
  try {
    const response = await fetch(ROOT + path, { cache: "no-store", ...options, signal: controller.signal });
    if (!response.ok) throw Object.assign(new Error(`UniCanvas MCP request failed (${response.status}).`), {
      status: response.status,
    });
    return response.status === 204 ? null : await response.json();
  } finally {
    clearTimeout(timeout);
    requests?.delete(controller);
  }
}

function postHttp(message, options, requests) {
  return connectionRequest("/editor/http", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message), ...options,
  }, requests);
}

function editorSessions() {
  const foreground = document.visibilityState === "visible" && document.hasFocus();
  return [...widgets].filter(([, w]) => !w._disposed).map(([id, w]) => ({
    id, mode: w.standalone ? "standalone" : "node", canvas_id: w.canvasId ?? null, node_id: w.node?.id ?? null,
    ready: w.container.isConnected && !w._isRestoring, foreground,
  }));
}

async function replyHttp(channel, request) {
  const reply = await executeRequest(request);
  if (httpChannel === channel) await postHttp({ action: "reply", browser_id: channel.id, reply }, {}, channel.requests);
}

async function pollHttp(channel) {
  if (httpChannel !== channel || channel.polling) return;
  channel.polling = true;
  try {
    const update = await postHttp({ action: "poll", browser_id: channel.id, sessions: editorSessions() }, {}, channel.requests);
    if (httpChannel !== channel) return;
    if (typeof update?.browser_id !== "string" || (channel.id && channel.id !== update.browser_id)) {
      throw new Error("Invalid UniCanvas HTTP connection.");
    }
    channel.id = update.browser_id;
    if (update.command) void replyHttp(channel, update.command).catch(() => {});
    channel.timer = setTimeout(() => void pollHttp(channel), update.command ? 0 : HTTP_POLL_DELAY);
  } catch (error) {
    if (httpChannel !== channel) return;
    closeConnection();
    if (error?.status === 410 && channel.id) startHttpOrRetry();
    else scheduleConnectionCheck();
  } finally {
    channel.polling = false;
  }
}

function startHttpOrRetry() {
  if (httpSupported && enabled && !suspended && widgets.size) {
    httpChannel = { id: null, requests: new Set() };
    void pollHttp(httpChannel);
  } else {
    scheduleConnectionCheck();
  }
}

function connect() {
  if (connecting || socket || httpChannel || !widgets.size || enabled === false || suspended) return;
  connecting = (async () => {
    if (enabled === undefined) {
      const status = await connectionRequest("/enabled");
      if (typeof status?.enabled !== "boolean") throw new Error("Invalid UniCanvas MCP status response.");
      httpSupported = status.http_editor === true;
      if (enabled === undefined) enabled = status.enabled;
    }
    if (!widgets.size || suspended) return;
    if (!enabled) {
      scheduleConnectionCheck(5000);
      return;
    }
    const url = new URL(ROOT + "/editor", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let connection;
    try { connection = socket = new WebSocket(url); } catch { startHttpOrRetry(); return; }
    const useFallback = () => {
      if (socket !== connection) return;
      closeSocket();
      startHttpOrRetry();
    };
    const ping = () => {
      if (socket !== connection) return;
      handshake = setTimeout(useFallback, CONNECTION_TIMEOUT);
      try { connection.send(JSON.stringify({ type: "ping" })); } catch { useFallback(); }
    };
    handshake = setTimeout(useFallback, CONNECTION_TIMEOUT);
    connection.addEventListener("open", () => {
      if (socket !== connection) return;
      clearTimeout(handshake);
      if (httpSupported) ping();
    }, { once: true });
    connection.addEventListener("message", async event => {
      if (socket !== connection) return;
      let request;
      try { request = JSON.parse(event.data); } catch { return; }
      if (request?.type === "pong") {
        clearTimeout(handshake);
        clearTimeout(heartbeat);
        heartbeat = setTimeout(ping, 12000);
      } else if (typeof request?.id === "string") {
        const output = await executeRequest(request);
        if (socket === connection && connection.readyState === WebSocket.OPEN) connection.send(JSON.stringify(output));
      }
    });
    connection.addEventListener("error", useFallback, { once: true });
    connection.addEventListener("close", useFallback, { once: true });
  })().catch(() => scheduleConnectionCheck()).finally(() => { connecting = null; });
}

async function executeRequest(request) {
  const output = { id: request.id };
  try {
    if (request.tool === "sessions") {
      output.result = { sessions: editorSessions() };
    } else {
      const widget = widgets.get(request.session);
      if (!widget || widget._disposed) throw new Error("Editor closed. List sessions again.");
      if (!widget.container.isConnected) throw new Error("Editor is temporarily detached. Try again when the session is ready.");
      output.result = await executeUniCanvasMcp(widget, request.tool, request.args);
    }
  } catch (error) {
    output.error = error.message || String(error);
  }
  return output;
}

const stagingIds = new WeakMap();
let nextStagingId = 0;
function stagingId(item) {
  if (!stagingIds.has(item)) stagingIds.set(item, String(++nextStagingId));
  return stagingIds.get(item);
}

function findStaging(w, id) {
  const index = id ? w.stagingItems.findIndex(item => stagingId(item) === id) : w.activeStagingIndex;
  if (index < 0 || !w.stagingItems[index]) throw new Error("Staged result unavailable. Inspect the canvas.");
  return { item: w.stagingItems[index], index };
}

function layerById(w, id, { writable = false, raster = false } = {}) {
  const layer = id ? w.layers.find(item => item.id === id) : w.activeLayer;
  if (!layer || (raster && layer.type !== "raster")) throw new Error(raster ? "Select a raster layer." : "Layer not found.");
  if (writable && layer.locked) throw new Error("Layer is locked.");
  return layer;
}

function inspect(w) {
  return {
    revision: w._mcpRevision, canvas_id: w.canvasId ?? null, active_layer_id: w.activeLayerId,
    bbox: { ...w.bbox }, view: { ...w.view }, tool: w.tool, bounds: { ...w.origin, ...w.size },
    panorama: w.panorama ? { ...w.panorama.settings } : null,
    layers: w.layers.map(layer => ({
      id: layer.id, type: layer.type, name: layer.name, opacity: layer.opacity, visible: layer.visible,
      locked: layer.locked, blend_mode: layer.blendMode, bounds: w.getLayerWorldBounds(layer),
    })),
    transform: w.transformDraft ? { layer_id: w.transformDraft.layerId, quad: w.transformDraft.quad,
      mesh: w.transformDraft.mesh, crop: w.transformDraft.crop } : null,
    staging: w.stagingItems.map((item, index) => ({ id: stagingId(item), index, mode: item.mode,
      bbox: item.bbox, visible: item.visible !== false, selected: index === w.activeStagingIndex })),
    sam: { points: w.sam.points, model: w.sam.model, has_preview: Boolean(w.sam.maskCanvas), status: w.sam.status,
      busy: w.sam.busy, invert: w.sam.invert },
    history: { undo: w.undoStack.length, redo: w.redoStack.length },
    status: w._mcpProgress ?? null,
    generation: generationStatus(w),
  };
}

function dataPreview(w, image, bounds, limit, source = null) {
  const width = source?.width ?? image.width;
  const height = source?.height ?? image.height;
  if (!(width > 0 && height > 0)) throw new Error("The selected preview is empty.");
  const scale = Math.min(1, limit / Math.max(width, height));
  const out = w._createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  out.getContext("2d").drawImage(image, source?.x ?? 0, source?.y ?? 0, width, height, 0, 0, out.width, out.height);
  return { image: out.toDataURL("image/png"), width: out.width, height: out.height, bounds };
}

async function preview(w, a) {
  const limit = Math.max(64, Math.min(1536, a.max_side || 896));
  if (a.target === "viewport") {
    return dataPreview(w, w.canvas, w.visibleWorldRect(), limit);
  }
  if (a.target === "reference") {
    const index = a.reference_index ?? 0;
    const source = w.editReferenceImages()[index];
    if (!source || !w.hasEditModel()) throw new Error("Reference slot is empty or unavailable.");
    return { index, ...dataPreview(w, await w.loadImage(source), null, limit) };
  }
  if (a.target === "staging") {
    const { item } = findStaging(w, a.staging_id);
    const image = item.img || await w.loadImage(item.url);
    const composite = w.makeMaskedStagingCanvas(item, image, image.naturalWidth || image.width, image.naturalHeight || image.height);
    return { staging_id: stagingId(item), ...dataPreview(w, composite, w.getStagingImageRect(item), limit) };
  }
  if (a.target === "sam") {
    if (!w.sam.maskCanvas) throw new Error("Segment SAM points to obtain a mask.");
    const { x, y, width, height } = w.sam.crop;
    return dataPreview(w, w.getSamMaskCanvasForCurrentMode(), { x: x + w.origin.x, y: y + w.origin.y, width, height }, limit);
  }
  const layer = a.target === "layer" ? layerById(w, a.layer_id) : null;
  const bounds = a.region || (layer ? w.getLayerWorldBounds(layer) : a.target === "composite"
    ? w.getLayersVisibleWorldRect(w.layers.filter(item => item.visible && item.type !== "mask")) : { ...w.bbox });
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) throw new Error("There are no pixels in the requested preview.");
  const scale = Math.min(1, limit / Math.max(bounds.width, bounds.height));
  const out = w._createCanvas(Math.max(1, Math.round(bounds.width * scale)), Math.max(1, Math.round(bounds.height * scale)));
  const ctx = out.getContext("2d");
  const dest = { x: 0, y: 0, width: out.width, height: out.height };
  const layers = layer ? [layer] : [...w.layers].reverse().filter(item => item.visible && (item.type === "mask") === (a.target === "mask"));
  for (const item of layers) {
    ctx.save();
    ctx.globalAlpha = layer ? 1 : item.opacity;
    ctx.globalCompositeOperation = layer || item.type === "mask" ? "source-over" : (item.blendMode || "source-over");
    w.drawRasterLayerToWorldRect(ctx, item, bounds, dest);
    ctx.restore();
  }
  return { image: out.toDataURL("image/png"), bounds, width: out.width, height: out.height };
}

function generationStatus(w) {
  const progress = w._mcpGenerationProgress || {};
  return { running: Boolean(w.drawInProgress || w._generationLocked || w._generationPreparing),
    preparing: Boolean(w._generationPreparing), job_id: w._mcpJobId ?? w._drawDebugId ?? null,
    draw_id: w._drawDebugId ?? null, stop_requested: Boolean(w._stopRequested), ...progress };
}

async function generation(w, a) {
  if ((a.action === "status" || a.action === "stop") && a.job_id && a.job_id !== w._mcpJobId) {
    throw new Error("This generation job is no longer current in the session.");
  }
  if (a.action === "status") return generationStatus(w);
  if (a.action === "stop") { await w.stopDraw(); return generationStatus(w); }
  if (a.action === "start") {
    if (w.transformDraft) throw new Error("Apply or cancel the transform before generating.");
    const override = a.use_uploaded_references === true && w._isConfigLinked();
    if (override && !w.hasEditModel()) throw new Error("The linked model does not support Edit references.");
    void w.draw({ useUploadedReferences: override }).catch(error => {
      w._mcpGenerationProgress = { stage: "error", message: error.message, progress: 1 };
    });
    return generationStatus(w);
  }
  const { index, item } = findStaging(w, a.staging_id);
  w.activeStagingIndex = index;
  if (a.action === "accept") {
    await w.acceptStaging();
    if (w.stagingItems.includes(item)) throw new Error("The staged result could not be placed.");
    return { layer_id: w.activeLayerId };
  }
  if (a.action === "discard") w.discardStaging();
  if (a.action === "visibility") w.toggleStagingVisibility();
  w.requestRender();
  return { staging_id: stagingId(item) };
}

async function decomposeLayers(w, a) {
  if (a.action === "start") {
    if (!Number.isInteger(a.revision)) throw new Error("Pass the layer preview revision.");
    const layer = layerById(w, a.layer_id);
    const catalog = await decompositionAssets();
    assertEditable(w, a.revision, "decompose_layers");
    if (!Number.isInteger(a.layer_count) || a.layer_count < 1 || a.layer_count > catalog.max_layers
      || !Array.isArray(a.layers) || a.layers.length !== a.layer_count
      || a.layers.some(part => !part || !part.name?.trim?.() || !part.description?.trim?.()
        || part.name.length > 160 || part.description.length > 1024)) {
      throw new Error("Pass a valid layer count and exactly that many named layer descriptions.");
    }
    if (catalog.missing_nodes.length) throw new Error("Update ComfyUI to use Ming Image decomposition.");
    const { selection, choices } = resolveDecompositionSelection(catalog, a);
    const missing = missingDecompositionAssets(catalog, selection);
    if (missing.length || Object.keys(choices).length) {
      return { missing_assets: missing, selection, selection_required: choices, variants: catalog.assets };
    }
    startDecomposition(w, layer, { ...selection, layer_count: a.layer_count, layers: a.layers });
    rememberDecompositionSelection(selection, ["model", "encoder"].filter(role => a[role] !== undefined));
    return generationStatus(w);
  }
  if (!["status", "stop"].includes(a.action)) throw new Error("Choose start, status or stop for layer decomposition.");
  if (!a.job_id) throw new Error("Pass the decomposition job ID.");
  if (a.job_id !== w._mcpDecompositionJobId) throw new Error("This decomposition job is no longer current.");
  if (a.action === "status" && w._mcpDecompositionResult) {
    return { running: false, stage: "complete", job_id: a.job_id, ...w._mcpDecompositionResult };
  }
  return generation(w, a);
}

async function documentCommand(w, a) {
  if (a.action === "list") return canvasRequest();
  if (a.action === "save") return ensureCanvasDocument(w);
  const options = { discardStaging: a.discard_staging === true };
  if (a.action === "create") {
    if (!await createCanvasDocument(w, { ...options, name: a.name || "Untitled canvas" })) throw new Error("Canvas creation failed or staging must be discarded explicitly.");
    return { canvas_id: w.canvasId };
  }
  if (!a.canvas_id) throw new Error("canvas_id is required.");
  const revision = w._mcpRevision;
  const { document } = await canvasRequest("/" + encodeURIComponent(a.canvas_id));
  assertEditable(w, revision, "document");
  if (a.action === "open" && w.canvasId === document.canvas_id && w.getStateCacheId() === document.state_id) return { canvas_id: w.canvasId };
  if (a.action === "rename" && !a.name?.trim()) throw new Error("Provide a canvas name.");
  if (a.action === "delete" && a.confirm !== true) throw new Error("Specify confirm=true to delete this canvas.");
  const changed = await ({
    open: () => openCanvasDocument(w, document, options),
    rename: () => renameCanvasDocument(w, document, a.name),
    delete: () => deleteCanvasDocument(w, document, { ...options, confirmed: true }),
  }[a.action])();
  if (!changed) throw new Error("The canvas could not be changed. Inspect editor state and staging.");
  return { canvas_id: w.canvasId };
}

function commitPixels(w, layer, before) {
  w.pushHistoryEntry({ kind: "layerPixels", layerId: layer.id, before, after: w.createLayerPixelSnapshot(layer) });
  w.refreshLayerRow(layer.id);
  w.syncLightStateToWidget();
  w.scheduleFullSync();
  w.requestRender();
}

function layerCommand(w, a) {
  if (a.action === "add") {
    const layer = a.layer_type === "pose" ? w.addPoseLayer() : w.addLayer(a.layer_type || "raster", a.name);
    if (!layer) throw new Error("Could not add layer.");
    w.scheduleFullSync();
    return { layer_id: layer.id };
  }
  if (a.action === "flatten") {
    w.flattenLayersToMaster();
    return { layer_id: w.activeLayerId };
  }
  const layer = layerById(w, a.layer_id, { writable: ["move", "rasterize"].includes(a.action) });
  switch (a.action) {
    case "select": w.setActiveLayer(layer.id); break;
    case "delete":
      if (w.panorama?.settings.baseLayerId === layer.id && a.confirm !== true) {
        throw new Error("Deleting the panorama base discards the entire current panorama. Specify confirm=true to continue.");
      }
      return Promise.resolve(w.deleteLayer(layer.id, { confirmed: a.confirm })).then(() => {
        if (w.layers.includes(layer)) throw new Error("The layer was not deleted.");
        return { layer_id: layer.id };
      });
    case "duplicate": {
      const old = new Set(w.layers);
      w.duplicateLayer(layer);
      const copy = w.layers.find(item => !old.has(item));
      if (!copy) throw new Error("The layer could not be duplicated.");
      return { layer_id: copy.id };
    }
    case "reorder":
      if (!a.target_id) throw new Error("target_id is required for reordering.");
      if (layerById(w, a.target_id).type !== layer.type) throw new Error("Reorder within the same layer type.");
      w.reorderLayer(layer.id, a.target_id, a.placement || "before");
      break;
    case "move": {
      w.setActiveLayer(layer.id);
      const start = w.captureLayerMove(layer);
      if (!w.commitActiveLayerMove(Math.round(a.dx || 0), Math.round(a.dy || 0), true, start)) {
        throw new Error("The layer is empty or its destination exceeds canvas limits.");
      }
      commitPixels(w, layer, start.layerBefore);
      break;
    }
    case "update": {
      if (a.blend_mode !== undefined) {
        const select = w.layerSubhead.querySelector("[data-layer-control=blendMode]");
        if (![...select.options].some(option => option.value === a.blend_mode)) throw new Error("Unknown blend mode.");
      }
      w.recordHistoryBefore();
      if (a.name?.trim()) { layer.name = a.name.trim().slice(0, 160); layer.nameSource = "user"; }
      for (const field of ["visible", "locked", "opacity"]) if (a[field] !== undefined) layer[field] = a[field];
      if (a.blend_mode !== undefined) layer.blendMode = a.blend_mode;
      w.invalidateLayerThumbnail(layer);
      if (w.tool === "pose" && w.activeLayerId === layer.id) void w.activatePoseTool(false);
      w.refreshLayerRow(layer.id);
      w.syncActiveLayerControls();
      w.syncLightStateToWidget();
      w.scheduleFullSync();
      w.requestRender();
      break;
    }
    case "rasterize":
      if (layer.type !== "pose") throw new Error("Select a live pose layer.");
      w.rasterizePoseLayer(layer);
      break;
  }
  return { layer_id: layer.id };
}

function paint(w, a) {
  if (!Array.isArray(a.points) || !a.points.length) throw new Error("At least one point is required.");
  if (a.tool === "shape" && a.points.length !== 2) throw new Error("Use two corners for a shape.");
  if (a.tool === "lasso" && a.points.length < 3) throw new Error("Provide at least three lasso points.");
  const layer = layerById(w, a.layer_id, { writable: true });
  if (layer.type === "pose" || (a.tool === "lasso" && layer.type !== "mask")) {
    throw new Error("Use a raster or mask layer for paint, and a mask layer for lasso.");
  }
  const points = a.points;
  const pad = Math.max(128, a.size || w.brushSize);
  const x = Math.min(...points.map(p => p.x));
  const y = Math.min(...points.map(p => p.y));
  if (!w.ensureWorldRectBounds({ x, y, width: Math.max(...points.map(p => p.x)) - x + 1,
    height: Math.max(...points.map(p => p.y)) - y + 1 }, pad)) throw new Error("Stroke is outside the canvas limit.");
  w.setActiveLayer(layer.id);
  const before = w.createLayerPixelSnapshot(layer);
  w.setTool(a.tool === "shape" ? "rect" : a.tool);
  for (const [key, value] of Object.entries({ brushSize: a.size, fg: a.color, opacity: a.opacity,
    brushHardness: a.hardness, shapeType: a.shape })) if (value !== undefined) w[key] = value;
  w.shapeComposite = a.subtract ? "destination-out" : "source-over";
  if (a.tool === "shape") {
    w.shapeDraft = w.getRectToolRect(points[0], points[1], {});
    try { w.commitRectShape(); } finally { w.shapeDraft = null; }
  } else if (a.tool === "lasso") {
    w.lassoPoints = points;
    try { w.commitLassoShape(); } finally { w.lassoPoints = []; }
  } else {
    w.drawStroke(points[0], points[0]);
    for (let i = 1; i < points.length; i++) w.drawStroke(points[i - 1], points[i]);
  }
  commitPixels(w, layer, before);
  w.renderToolSettings();
  return { layer_id: layer.id };
}

function transform(w, a) {
  if (a.action === "cancel") { w.cancelTransformDraft(); return {}; }
  const layer = layerById(w, a.layer_id, { writable: true });
  if (w.transformDraft && w.transformDraft.layerId !== layer.id) throw new Error("A transform is already open on another layer.");
  w.setActiveLayer(layer.id);
  w.setTool("resize");
  const draft = w.beginTransformDraft(layer);
  if (!draft) throw new Error("Select a layer with pixels to transform.");
  if (a.action === "update") {
    if (a.crop) {
      const crop = { ...draft.crop, ...a.crop };
      if (crop.left + crop.right >= draft.full.bounds.width || crop.top + crop.bottom >= draft.full.bounds.height) {
        throw new Error("Crop must leave at least one pixel on each axis.");
      }
      w.resizeTransformMode = "crop";
      w.setDraftCrop(draft, crop);
    }
    if (a.mesh || a.quad) {
      const quad = a.mesh ? meshCornersToQuad(a.mesh) : Object.fromEntries(["nw", "ne", "se", "sw"].map((key, i) => [key, a.quad[i]]));
      w.resizeTransformMode = a.mesh ? "warp" : "free";
      w.setTransformFrame(draft, quad, { mesh: a.mesh || null });
    }
    const sliders = Object.fromEntries(Object.entries({ rotate: a.rotate, tiltX: a.tilt_x, tiltY: a.tilt_y })
      .filter(([, value]) => value !== undefined));
    if (Object.keys(sliders).length) w.applyTransformSliders(sliders);
  } else if (a.action !== "apply") {
    w.runTransformAction(a.action);
  }
  if (a.action === "apply" || a.commit) {
    w.applyTransformDraft();
    if (w.transformDraft) throw new Error("The transform could not be applied to these bounds.");
  }
  w.renderToolSettings();
  w.requestRender();
  return { layer_id: layer.id, draft: Boolean(w.transformDraft) };
}

async function sam(w, a) {
  if (w.sam.busy) throw new Error("Segmentation is already running.");
  if (a.action === "points") {
    const layer = layerById(w, a.layer_id, { writable: true, raster: true });
    const bounds = w.getLayerWorldBounds(layer);
    if (!bounds || (a.points || []).some(p => p.x < bounds.x || p.y < bounds.y
      || p.x > bounds.x + bounds.width || p.y > bounds.y + bounds.height)) throw new Error("SAM points must be inside the raster layer.");
    w.setActiveLayer(layer.id);
    w.setTool("sam");
    w.clearSamPrompt();
    w.setSamPointMode("add");
    for (const point of a.points || []) w.addSamPoint(point, { button: point.label ? 0 : 2 });
  } else if (a.action === "segment") {
    if (!w.sam.points.some(p => p.label === 1)) throw new Error("Provide a positive SAM point first.");
    if (a.model) {
      w.sam.model = a.model;
      if (w.samModelSelect) w.samModelSelect.value = a.model;
    }
    await w.segmentSamMask();
    if (!w.sam.maskCanvas) throw new Error(w.sam.status || "No SAM mask was returned.");
  } else if (a.action === "to_mask") {
    if (!w.sam.maskCanvas || !w.isLayerEditStateCurrent(w.sam.layerState)) throw new Error("Segment the current raster first.");
    const mask = w.getSamMaskCanvasForCurrentMode();
    const { x, y, width, height } = w.sam.crop;
    const layer = a.layer_id ? layerById(w, a.layer_id, { writable: true }) : w.layers.find(item => item.type === "mask" && !item.locked);
    if (!layer || layer.type !== "mask") throw new Error("Select an unlocked mask layer.");
    const before = w.createLayerPixelSnapshot(layer);
    layer.canvas.getContext("2d").drawImage(mask, x, y, width, height);
    w.markLayerPixelsChanged(layer, { x, y, width, height });
    commitPixels(w, layer, before);
    w.clearSamPrompt();
    return { layer_id: layer.id };
  } else {
    if (a.action === "apply" && !w.sam.maskCanvas) throw new Error("Segment SAM points before applying the mask.");
    const operations = { apply: "applySamMask", clear: "clearSamPrompt", invert: "toggleSamInvert",
      undo_point: "undoSamPoint", redo_point: "redoSamPoint" };
    w[operations[a.action]]();
    if (w.sam.error) throw new Error(w.sam.status);
  }
  return inspect(w).sam;
}

function view(w, a) {
  if (a.action === "fit") w.fitView();
  if (a.action === "pan") {
    w.view.x += a.x || 0;
    w.view.y += a.y || 0;
    w.requestRender();
  }
  if (a.action === "zoom") {
    if (!a.scale) throw new Error("scale is required.");
    w.setStageScale(a.scale);
  }
  if (a.action === "snap") {
    if (a.snap === undefined || a.snap !== w.snapToGrid) w.toggleSnapToGrid();
  }
  if (a.action === "bbox") {
    if (!a.bbox || a.bbox.width < 8 || a.bbox.height < 8) throw new Error("Provide a bbox at least 8 × 8.");
    if (w.panorama || w.isStagingActive()) throw new Error("Cannot change bbox in panorama mode or with staged results.");
    const before = { ...w.bbox };
    const after = Object.fromEntries(Object.entries(a.bbox).map(([key, value]) => [key, Math.round(value)]));
    if (!w.ensureWorldRectBounds(after, 0)) throw new Error("The bounds exceed the supported canvas size.");
    w.bbox = after;
    w.pushHistoryEntry({ kind: "bbox", before, after: { ...after } });
    w.syncInferenceControls();
    w.syncSettingsToWidget();
    w.requestRender();
  }
  if (a.action === "camera") {
    if (!w.panorama?.beginCamera()) throw new Error("Panorama camera is unavailable. Finish any staged or in-progress edit.");
    const camera = Object.fromEntries(["yaw", "pitch", "roll", "fov"].filter(key => a[key] !== undefined).map(key => [key, a[key]]));
    try { w.panorama.setCamera(camera); } finally { w.panorama.endCamera(); }
  }
  if (a.action === "reset_camera") {
    if (!w.panorama) throw new Error("Open a panorama first.");
    w.resetPanoramaView();
  }
  return { view: w.view, bbox: w.bbox, panorama: w.panorama?.settings ?? null };
}

function imageFile(image) {
  const match = /^data:(image\/(?:png|jpeg|webp|vnd\.adobe\.photoshop));base64,([A-Za-z0-9+/=]+)$/.exec(image?.data_url || "");
  if (!match || match[2].length > 16 * 1024 * 1024) throw new Error("Invalid or oversized image.");
  return new File([Uint8Array.from(atob(match[2]), char => char.charCodeAt(0))], image.name, { type: match[1] });
}

async function importMedia(w, a) {
  const file = imageFile(a.image);
  const before = new Set(w.layers);
  const expectedRevision = w._mcpRevision;
  if (file.type === "image/vnd.adobe.photoshop") await importPSDFile(w, file, { expectedRevision });
  else await w.importFile(file, { panorama: a.panorama === true, expectedRevision });
  const layers = w.layers.filter(layer => !before.has(layer)).map(layer => layer.id);
  if (!layers.length) throw new Error(w._mcpProgress?.message || "Import did not add a layer.");
  return { layers };
}

async function exportMedia(w, a) {
  if (a.format === "psd") {
    await w.exportPSD();
    if (w._mcpProgress?.stage === "error") throw new Error(w._mcpProgress.message);
    return { destination: "browser_download" };
  }
  const layer = a.layer_id ? layerById(w, a.layer_id) : null;
  const payload = layer
    ? { state: { version: 2, layers: [w.serializeLayer(layer, true)] }, layer_id: layer.id }
    : { image: (w.panorama?.composite() || buildUniCanvasBboxCompositeCanvas(w)).toDataURL("image/png") };
  const response = await fetch("/vnccs/unicanvas/save_output", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error || "Could not save the layer.");
  return result;
}

async function enhanceLayer(w, a) {
  const layer = layerById(w, a.layer_id, { writable: true, raster: true });
  if (a.action === "color_match") {
    await applyLayerColorMatch(w, layer, a.method || COLOR_MATCH_METHODS[0], a.strength ?? 10);
  } else if (a.action === "remove_bg") {
    await removeLayerBackground(w, layer, a.prompt);
    if (w._mcpProgress?.stage === "error") throw new Error(w._mcpProgress.message);
  } else {
    await autoNameLayers(w, [layer]);
    if (w._mcpProgress?.stage === "error") throw new Error(w._mcpProgress.message);
  }
  return { layer_id: layer.id, name: layer.name };
}

async function readReference(w, source) {
  let image;
  if (source.layer_id) {
    const layer = layerById(w, source.layer_id, { raster: true });
    const bounds = w.getLayerWorldBounds(layer);
    if (!bounds) throw new Error("The reference layer is empty.");
    const scale = Math.min(1, 2048 / Math.max(bounds.width, bounds.height));
    const out = w._createCanvas(Math.max(1, Math.round(bounds.width * scale)), Math.max(1, Math.round(bounds.height * scale)));
    w.drawRasterLayerToWorldRect(out.getContext("2d"), layer, bounds, { x: 0, y: 0, width: out.width, height: out.height });
    return out.toDataURL("image/png");
  }
  const file = imageFile(source);
  const url = URL.createObjectURL(file);
  try { image = await w.loadImage(url); } finally { URL.revokeObjectURL(url); }
  const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
  const out = w._createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  out.getContext("2d").drawImage(image, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

function referenceInfo(w) {
  const family = w.getModelBase();
  const useLayers = w.settings.edit_use_layers_as_reference !== false;
  let first = useLayers ? 2 : 1;
  if (family === "qwen_image21") {
    const pixels = w.getRasterContentInBboxStats().nonzeroAlphaPixels;
    const full = pixels >= Math.max(1, Math.round(w.bbox.width) * Math.round(w.bbox.height));
    first = pixels > 0 && (!full || (useLayers && !w.hasMaskContentInBbox())) ? 2 : 1;
  }
  return { family, supported: w.hasEditModel(), limit: w.hasEditModel() ? w.maxEditReferenceImages() : 0,
    use_layers_as_reference: useLayers, config_linked: w._isConfigLinked(),
    slots: w.editReferenceImages().map((_, index) => ({ index, prompt_name: referenceSlotName(w.modelDescriptors, family, first + index).text })) };
}

async function references(w, a) {
  if (a.action === "get") return referenceInfo(w);
  if (!w.hasEditModel()) throw new Error("Select an Edit model before supplying references.");
  const revision = w._mcpRevision;
  const family = w.getModelBase();
  const useLayers = a.use_layers_as_reference ?? (w.settings.edit_use_layers_as_reference !== false);
  const limit = family === "krea2_edit" ? (useLayers ? 1 : 2) : w.maxEditReferenceImages();
  const keep = ["append", "remove", "move"].includes(a.action);
  const existing = keep ? w.editReferenceImages() : [];
  if (a.action === "remove" || a.action === "move") {
    if (!Number.isInteger(a.index) || !existing[a.index]) throw new Error("Reference slot not found.");
    if (a.action === "move" && (!Number.isInteger(a.to_index) || !existing[a.to_index])) {
      throw new Error("Reference destination slot not found.");
    }
    const [image] = existing.splice(a.index, 1);
    if (a.action === "move") existing.splice(a.to_index, 0, image);
  }
  const inputs = ["set", "append"].includes(a.action) ? (a.images || []) : [];
  if (existing.length + inputs.length > limit) throw new Error("The active model only accepts " + limit + " uploaded reference images.");
  const resolved = await Promise.all(inputs.map(image => readReference(w, image)));
  if ([...existing, ...resolved].reduce((size, image) => size + image.length, 0) > 24 * 1024 * 1024) {
    throw new Error("Reference images exceed the total limit. Use smaller images.");
  }
  assertEditable(w, revision, "edit_references");
  if (w.getModelBase() !== family) throw new Error("The model family changed while reading references.");
  w.settings.edit_use_layers_as_reference = useLayers;
  w.setEditReferenceImages([...existing, ...resolved]);
  w.syncPromptControls();
  w._vnccsRefsRender?.();
  return referenceInfo(w);
}

async function pose(w, a) {
  if (a.solution_id && !["prepare", "save"].includes(a.action)) throw new Error("Use prepare with solution_id.");
  const advanced = ["list", "emotions", "status", "context", "measure", "solve", "prepare", "edit", "reset"].includes(a.action)
    || a.solution_id || (["open", "inspect"].includes(a.action) && (a.geometry || a.include_preview || a.view || a.views
      || a.picks || a.measure || a.clearance || a.edit || a.items || a.contacts || a.locks || a.rotations));
  const revision = w._mcpRevision;
  const api = advanced || ["open", "inspect"].includes(a.action) ? await import("./mcp_pose.mjs") : null;
  if (a.action === "list") return api.poseList(w, a.offset);
  if (a.action === "emotions") return api.poseEmotions(a.offset);
  if (a.version && a.version !== String(w.canvasId ?? w.node.id)) throw new Error("Canvas changed. List poses again.");
  if (a.id && a.layer_id && a.id !== a.layer_id) throw new Error("Pose layer IDs disagree.");
  const layer = layerById(w, a.layer_id || a.id || a.items?.[0]?.id, { writable: !readActions.pose.includes(a.action) });
  if (layer.type !== "pose") throw new Error("Select a Pose Studio layer.");
  if (a.action === "open") {
    assertEditable(w, revision, "pose");
    w.editPoseLayer(layer);
    await w.poseEditor?.ready;
    if (!w.poseEditor?.initialized) throw new Error("Pose Studio was unable to initialize.");
  }
  const editor = w.poseEditor;
  const studio = editor?.layer === layer ? editor.studio : null;
  const bones = studio?.viewer?.boneList || [];
  if (a.action === "status") return api.poseStatus(w, layer, a.include_preview);
  if (!advanced && (a.action === "inspect" || a.action === "open")) return api.poseInfo(editor, layer);
  if (!studio || !editor.visible) throw new Error("Open the pose editor first.");
  if (advanced) {
    const expected = a.action === "open" ? w._mcpRevision : a.revision ?? revision;
    const check = () => {
      assertEditable(w, expected, "pose");
      if (w.poseEditor !== editor || editor.layer !== layer || editor.studio !== studio
          || !w.layers.includes(layer)) throw new Error("Pose session changed.");
    };
    check();
    return api.poseRequest(editor, a, check);
  }
  if (a.action === "prompt") {
    if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new Error("Provide a pose prompt.");
    const revision = w._mcpRevision;
    const session = w.poseEditSession;
    // Abort before the MCP bridge's 90-second response timeout, so a failed call cannot apply a late pose.
    const signal = AbortSignal.timeout(85_000);
    await editor.ready;
    await studio.generatePoseFromPrompt(a.prompt.trim(), { signal, assertTarget: () => {
      assertEditable(w, revision, "pose");
      if (w.poseEditSession !== session || w.poseEditor !== editor || editor.layer !== layer
        || editor.studio !== studio || !editor.visible) throw new Error("Pose session changed.");
    } });
  }
  if (a.action === "save" || a.action === "cancel") {
    w.finishPoseEdit(a.action === "save");
  }
  if (a.action === "joint") {
    const bone = bones.find(item => item.name === a.joint);
    if (!bone || a.rotation?.length !== 3) throw new Error("Provide a joint name and three rotation angles.");
    studio.viewer.recordState();
    bone.rotation.set(...a.rotation.map(value => value * Math.PI / 180), bone.rotation.order);
    bone.updateWorldMatrix(true, true);
    studio.viewer.requestRender();
    editor.commit();
  }
  if (a.action === "undo") editor.undo();
  if (a.action === "redo") editor.redo();
  if (a.action === "character") {
    const revision = w._mcpRevision;
    let character = null;
    if (a.reference?.layer_id) {
      const source = layerById(w, a.reference.layer_id, { raster: true });
      character = { source: "layer", layerId: source.id };
    } else if (a.reference) {
      character = { source: "upload", name: a.reference.name, dataURL: await readReference(w, a.reference) };
    }
    assertEditable(w, revision, "pose");
    if (editor !== w.poseEditor || editor.layer !== layer) throw new Error("Pose session changed.");
    w.recordHistoryBefore();
    layer.pose.character = character;
    editor.refreshCharacterMenu();
    w.syncToNode();
  }
  return { layer_id: layer.id };
}

function assertEditable(w, revision, tool) {
  if (w._disposed || w._isRestoring || w.editingBlocked || w.isPointerDown || w.historyGestureActive
    || w.poseEditor?.isGestureActive?.() || w.container.querySelector(".vnccs-uc-modal-overlay")) {
    throw new Error("Editor is busy. Inspect again after the current action finishes.");
  }
  if (revision !== undefined && revision !== w._mcpRevision) throw new Error("Canvas revision changed. Inspect again.");
  if (w.transformDraft && !["transform", "history", "view", "settings"].includes(tool)) {
    throw new Error("Apply or cancel the active transform first.");
  }
}

const commands = {
  preview, generation, decompose_layers: decomposeLayers, document: documentCommand, layer: layerCommand, paint, sam, transform, view,
  history: (w, a) => { if (a.action === "undo") w.undo(); else w.redo(); return {}; },
  import: importMedia, export: exportMedia, enhance_layer: enhanceLayer, pose,
  settings: (w, a) => w.runMcpSettings(a), edit_references: references,
};

const readActions = {
  generation: ["status", "stop"], decompose_layers: ["status", "stop"], document: ["list"], edit_references: ["get"],
  settings: ["get"], pose: ["list", "emotions", "inspect", "context", "measure", "status"], view: ["fit", "pan", "zoom"],
};

export async function executeUniCanvasMcp(w, tool, args = {}) {
  if (tool === "inspect") return inspect(w);
  if (!Object.hasOwn(commands, tool)) throw new Error("Unknown UniCanvas command.");
  const action = commands[tool];
  const ordinarySettingEdit = tool === "settings" && args.action === "update" && w._generationInFlightForMcp();
  if (tool === "preview") {
    const revision = w._mcpRevision;
    return { ...await action(w, args), revision };
  }
  if (readActions[tool]?.includes(args.action) || ordinarySettingEdit) {
    return { ...await action(w, args), revision: w._mcpRevision };
  }
  assertEditable(w, args.revision, tool);
  if (w._mcpMutating) throw new Error("An agent edit is still running.");
  w._mcpMutating = true;
  try {
    const result = await action(w, args);
    // A solve owns the editor while awaiting PoseScript, but a preview never advances the document.
    if (tool === "pose" && result.preview_only && args.action !== "open") return { ...result, revision: w._mcpRevision };
    return { ...result, revision: ++w._mcpRevision };
  } finally {
    w._mcpMutating = false;
  }
}

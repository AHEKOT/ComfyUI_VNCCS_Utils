import { enhanceModel } from "./prompt_enhance.mjs";

const ENDPOINT = "/vnccs/unicanvas/decompose";
const PREF_KEY = "vnccs.unicanvas.decompose.models";
const DEFAULT_VARIANTS = { model: "int8_convrot", encoder: "w4a8" };
const ROLES = Object.keys(DEFAULT_VARIANTS);
const VARIANT_LABELS = { int8_convrot: "INT8 ConvRot", bf16: "BF16", w4a8: "W4A8" };

async function request(suffix = "", payload, signal) {
  const options = payload === undefined ? { cache: "no-store", signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal,
  };
  const response = await fetch(ENDPOINT + suffix, options);
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function savedSelection() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREF_KEY));
    return { model: saved?.model, encoder: saved?.encoder };
  } catch { /* local preferences may be unavailable */ }
  return {};
}

export function rememberDecompositionSelection(selection, roles) {
  if (!roles.length) return;
  const saved = savedSelection();
  for (const role of roles) saved[role] = selection[role];
  try { localStorage.setItem(PREF_KEY, JSON.stringify(saved)); } catch { /* optional preference */ }
}

export function resolveDecompositionSelection(catalog, requested = {}) {
  const saved = savedSelection();
  const selection = {};
  const choices = {};
  for (const role of ROLES) {
    const all = catalog.assets[role];
    const installed = all.filter(asset => asset.installed);
    if (requested[role] !== undefined) {
      if (!all.some(asset => asset.variant === requested[role])) throw new Error(`Choose a valid Ming Image ${role} variant.`);
      selection[role] = requested[role];
      continue;
    }
    const options = installed.length ? installed : all;
    const preferred = options.find(asset => asset.variant === saved[role]);
    const recommended = options.find(asset => asset.variant === DEFAULT_VARIANTS[role]);
    selection[role] = (preferred || recommended || options[0]).variant;
    if (!installed.length || (installed.length > 1 && !preferred)) choices[role] = options;
  }
  return { selection, choices };
}

export function decompositionAssets(signal) {
  return request("/assets", undefined, signal);
}

export function missingDecompositionAssets(catalog, selection) {
  const assets = [
    catalog.assets.model.find(asset => asset.variant === selection.model),
    catalog.assets.encoder.find(asset => asset.variant === selection.encoder),
    catalog.assets.vae[0],
  ];
  if (assets.some(asset => !asset)) throw new Error("Choose a valid Ming Image model and text encoder.");
  return assets.filter(asset => !asset.installed);
}

export function startDecomposition(uc, layer, settings) {
  if (uc.editingBlocked || uc._isRestoring || uc._disposed || uc.isPointerDown || uc.historyGestureActive
      || uc.transformDraft || uc.poseEditor?.isGestureActive?.()) throw new Error("Finish the current edit before decomposing.");
  if (layer?.type !== "raster" || !uc.layers.includes(layer)) throw new Error("Choose a raster layer to decompose.");
  if (uc.panorama?.settings.baseLayerId === layer.id) throw new Error("The panorama background cannot be decomposed.");
  const bounds = uc.getLayerWorldBounds(layer);
  if (!bounds) throw new Error("The source layer has no pixels.");

  uc.closeColorMatchPreview?.(true);
  uc.poseEditor?.commit();
  uc.panorama?.endCamera();
  const documentRevision = uc._documentRevision = (uc._documentRevision || 0) + 1;
  uc._importRevision = (uc._importRevision || 0) + 1;
  const id = uc.createStateCacheId();
  uc._drawDebugId = id;
  uc._mcpJobId = id;
  uc._mcpDecompositionJobId = id;
  uc._mcpDecompositionResult = null;
  uc._drawViaQueue = false;
  uc._stopRequested = false;
  uc._generationLocked = true;
  uc.drawInProgress = true;
  uc.syncInteractionLock();
  uc.updateGenerationProgress({ stage: "preparing", progress: 0, message: "Preparing decomposition" }, true);

  void runDecomposition(uc, layer, { ...bounds }, documentRevision, id, settings);
}

async function runDecomposition(uc, layer, bounds, documentRevision, id, settings) {
  const current = () => !uc._disposed && !uc._stopRequested && documentRevision === uc._documentRevision;
  try {
    const scale = Math.min(Math.sqrt(1024 ** 2 / (bounds.width * bounds.height)), 2048 / Math.max(bounds.width, bounds.height));
    const size = [bounds.width, bounds.height].map(side => Math.max(32, Math.round(side * scale / 16) * 16));
    const source = uc._createCanvas(...size);
    const ctx = uc.configureImageContext(source.getContext("2d"));
    uc.drawRasterLayerToWorldRect(ctx, layer, bounds, { x: 0, y: 0, width: source.width, height: source.height });
    const pixelRevision = layer._pixelRevision;
    const image = source.toDataURL("image/png");
    uc.startDrawProgressPolling(id);
    const result = await request("", { ...settings, image, debug_id: id });
    if (!current()) return;
    if (result.cancelled) {
      uc.updateGenerationProgress({ stage: "cancelled", progress: 1, message: "Decomposition stopped" }, true);
      return;
    }
    if (result.missing_assets) throw new Error("Ming Image model files are missing. Open model setup and install the selected weights.");
    if (result.layers?.length !== settings.layer_count) throw new Error("Ming Image returned an incomplete layer set.");

    const parts = await Promise.all(result.layers.map(async part => ({
      name: part.name, description: part.description, img: await uc.loadImage(part.image),
    })));
    if (!current()) return;
    const { naturalWidth, naturalHeight } = parts[0].img;
    if (parts.some(({ img }) => img.naturalWidth !== naturalWidth || img.naturalHeight !== naturalHeight)) {
      throw new Error("Ming Image returned misaligned layers.");
    }
    const layerIds = uc.applyDecomposition({ sourceId: layer.id, pixelRevision, bounds, parts });
    uc._mcpDecompositionResult = {
      layer_ids: layerIds,
      layers: parts.map(({ name, description }) => ({ name, description })),
    };
    const message = `Decomposition complete (${layerIds.length} layers added)`;
    uc.updateGenerationProgress({ stage: "complete", progress: 1, message }, true);
    window.setTimeout(() => {
      const panel = uc.generationProgress;
      if (!uc._disposed && uc._drawDebugId === id && panel?.querySelector(".vnccs-uc-progress-label")?.textContent === message) {
        panel.classList.remove("visible");
      }
    }, 1800);
  } catch (error) {
    if (current()) uc.updateGenerationProgress({ stage: "error", progress: 1, message: error.message }, true);
  } finally {
    if (!uc._disposed) {
      if (uc._stopRequested) uc.updateGenerationProgress({ stage: "cancelled", progress: 1, message: "Decomposition stopped" }, true);
      uc.stopDrawProgressPolling();
      uc._generationLocked = false;
      uc.drawInProgress = false;
      uc.syncInteractionLock();
    }
  }
}

export function openDecompositionDialog(uc, layer) {
  if (uc.editingBlocked || uc._isRestoring || uc._disposed || uc.container.querySelector(".vnccs-uc-modal-overlay")) return;
  const revision = uc._documentRevision;
  const previousFocus = uc.layerList?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  const overlay = document.createElement("div");
  overlay.className = "vnccs-uc-modal-overlay vnccs-uc-decompose-overlay";
  const form = document.createElement("form");
  form.className = "vnccs-uc-modal vnccs-uc-decompose";
  form.setAttribute("role", "dialog");
  form.setAttribute("aria-modal", "true");
  form.setAttribute("aria-label", "Decompose into Layers");
  form.innerHTML = `
    <header>
      <div class="vnccs-uc-modal-title">Decompose into Layers</div>
      <ol class="vnccs-uc-decompose-steps" aria-label="Setup steps">
        <li data-step="models">1. Model files</li>
        <li data-step="layers">2. Layer setup</li>
      </ol>
    </header>
    <div class="vnccs-uc-decompose-models" data-panel="models" hidden>
      <fieldset><legend>Diffusion model</legend><div data-variants="model"></div></fieldset>
      <fieldset><legend>Text encoder</legend><div data-variants="encoder"></div></fieldset>
      <div class="vnccs-uc-decompose-file-summary"></div>
    </div>
    <div class="vnccs-uc-decompose-layers" data-panel="layers" hidden>
      <div class="vnccs-uc-decompose-current">
        <div><strong>Ming Image 0.2</strong><span data-selected-models></span></div>
        <button type="button" class="vnccs-uc-btn" data-change-models hidden>Change model files</button>
      </div>
      <label class="vnccs-uc-decompose-count">
        <span>Number of layers</span>
        <input class="vnccs-uc-range" name="count" type="range" min="1" step="1" value="4">
        <output class="vnccs-uc-tool-setting-value" aria-hidden="true"></output>
      </label>
      <details class="vnccs-uc-settings-section vnccs-uc-decompose-details" open>
        <summary>Per-layer instructions</summary>
        <div class="vnccs-uc-settings-section-body vnccs-uc-decompose-instructions" role="group" aria-label="Layer instructions"></div>
      </details>
    </div>
    <footer>
      <div class="vnccs-uc-decompose-status" role="status">Checking model files…</div>
      <div class="vnccs-uc-modal-actions">
        <button type="button" class="vnccs-uc-btn" data-cancel>Cancel</button>
        <button type="submit" class="vnccs-uc-btn primary" hidden disabled>Continue</button>
      </div>
    </footer>`;
  overlay.append(form);
  const background = [...uc.container.children].map(element => [element, element.inert]);
  uc.container.append(overlay);
  for (const [element] of background) element.inert = true;

  const count = form.elements.count;
  const readout = form.querySelector("output");
  const rows = form.querySelector(".vnccs-uc-decompose-instructions");
  const modelPanel = form.querySelector('[data-panel="models"]');
  const layerPanel = form.querySelector('[data-panel="layers"]');
  const fileSummary = form.querySelector(".vnccs-uc-decompose-file-summary");
  const changeModels = form.querySelector("[data-change-models]");
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector("[data-cancel]");
  const controller = new AbortController();
  const { signal } = controller;
  const instructions = [];
  const optionRows = [];
  let catalog;
  let selection;
  let choices = {};
  let phase = "";
  let timer;
  let pending = false;
  let continueWhenReady = false;

  function close({ restoreFocus = true } = {}) {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(timer);
    overlay.remove();
    for (const [element, inert] of background) element.inert = inert;
    if (restoreFocus && previousFocus?.isConnected) previousFocus.focus();
  }

  uc._eventAbortController?.signal.addEventListener("abort", () => close({ restoreFocus: false }), { once: true, signal });
  cancel.addEventListener("click", () => close());
  overlay.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      const focusable = [...form.querySelectorAll("button:not(:disabled), input:not(:disabled), summary")]
        .filter(node => node.getClientRects().length && (node.type !== "radio" || node.checked));
      const first = focusable[0], last = focusable.at(-1);
      if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  });

  function renderInstructions() {
    readout.value = count.value;
    const length = count.valueAsNumber;
    const position = (length - Number(count.min)) / (Number(count.max) - Number(count.min) || 1);
    count.style.setProperty("--uc-decompose-fill", `calc(${position * 100}% + ${7 - position * 14}px)`);
    while (rows.children.length > length) rows.lastElementChild.remove();
    while (rows.children.length < length) {
      const index = rows.children.length;
      const label = document.createElement("label");
      const caption = document.createElement("span");
      caption.textContent = `Layer ${index + 1}`;
      const input = document.createElement("input");
      input.className = "vnccs-uc-input";
      input.maxLength = 500;
      input.placeholder = index === 0 ? "e.g. Front hair" : "Describe contents";
      input.value = instructions[index] || "";
      input.addEventListener("input", () => { instructions[index] = input.value; });
      label.append(caption, input);
      rows.append(label);
    }
    if (phase === "layers") status.textContent = `${length} ${length === 1 ? "layer" : "layers"}`;
  }
  count.addEventListener("input", renderInstructions);

  function showPhase(next) {
    const changed = phase !== next;
    phase = next;
    modelPanel.hidden = next !== "models";
    layerPanel.hidden = next !== "layers";
    submit.hidden = false;
    for (const step of form.querySelectorAll("[data-step]")) {
      if (step.dataset.step === next) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    }

    if (next === "layers") {
      form.querySelector("[data-selected-models]").textContent =
        `${VARIANT_LABELS[selection.model]} model · ${VARIANT_LABELS[selection.encoder]} encoder`;
      changeModels.hidden = !ROLES.some(role => catalog.assets[role].filter(asset => asset.installed).length > 1);
      renderInstructions();
      submit.textContent = "Decompose";
      submit.disabled = false;
    } else {
      renderModelStatus();
    }
    if (changed) (next === "layers" ? count : modelPanel.querySelector("input:checked:not(:disabled)") || cancel).focus();
  }

  function assetStatus(asset) {
    if (asset.installed) return "Installed";
    if (asset.status === "error") return "Download failed";
    if (asset.status === "downloading") return `Downloading ${Math.floor(asset.progress || 0)}%`;
    if (asset.status === "queued") return "Queued";
    return "Download";
  }

  function buildModelOptions() {
    optionRows.length = 0;
    for (const role of ROLES) {
      const list = form.querySelector(`[data-variants="${role}"]`);
      list.replaceChildren();
      const options = choices[role] || [];
      list.parentElement.hidden = !options.length;
      for (const asset of options) {
        const label = document.createElement("label");
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = role;
        radio.value = asset.variant;
        const name = document.createElement("strong");
        name.textContent = VARIANT_LABELS[asset.variant];
        const size = document.createElement("span");
        size.textContent = `${asset.size_gb} GB`;
        const state = document.createElement("span");
        label.append(radio, name, size, state);
        list.append(label);
        optionRows.push({ role, radio, state });
        radio.addEventListener("change", () => {
          selection[role] = radio.value;
          renderModelStatus();
        });
      }
    }
  }

  function renderModelStatus() {
    const missing = missingDecompositionAssets(catalog, selection);
    const busy = missing.some(asset => ["queued", "downloading"].includes(asset.status));
    const failed = missing.find(asset => asset.status === "error");
    if (busy && !pending) continueWhenReady = true;
    for (const { role, radio, state } of optionRows) {
      const asset = catalog.assets[role].find(item => item.variant === radio.value);
      radio.checked = radio.value === selection[role];
      radio.disabled = busy || pending;
      state.textContent = assetStatus(asset);
      state.dataset.installed = asset.installed;
    }
    const summary = ROLES.filter(role => !choices[role]).map(role => {
      const name = role === "model" ? "Model" : "Encoder";
      return `${name} · ${VARIANT_LABELS[selection[role]]}`;
    });
    const vae = catalog.assets.vae[0];
    summary.push(`VAE · BF16 · ${assetStatus(vae)}`);
    fileSummary.textContent = summary.join("  |  ");
    const size = missing.reduce((total, asset) => total + asset.size_gb, 0);
    status.textContent = failed ? failed.message || "Download failed" : busy ? "Installing selected weights…"
      : missing.length ? `${Number(size.toFixed(2))} GB to download` : "Selected weights are installed";
    submit.textContent = busy ? "Downloading…" : failed ? "Retry download" : missing.length ? "Download & continue" : "Continue to layers";
    if ((busy || pending) && document.activeElement === submit) cancel.focus();
    submit.disabled = busy || pending;
    clearTimeout(timer);
    if (busy && !pending) timer = setTimeout(refresh, 850);
  }

  async function refresh() {
    try {
      catalog = await decompositionAssets(signal);
      if (signal.aborted) return;
      if (catalog.missing_nodes.length) {
        status.textContent = "Update ComfyUI to use Ming Image decomposition.";
        return;
      }
      if (!selection) {
        count.max = catalog.max_layers;
        ({ selection, choices } = resolveDecompositionSelection(catalog));
        if (!Object.keys(choices).length && !missingDecompositionAssets(catalog, selection).length) {
          showPhase("layers");
          return;
        }
        buildModelOptions();
      }
      if (continueWhenReady && !missingDecompositionAssets(catalog, selection).length) {
        continueWhenReady = false;
        const resolved = resolveDecompositionSelection(catalog);
        if (!Object.keys(resolved.choices).length) {
          selection = resolved.selection;
          showPhase("layers");
          return;
        }
        ({ selection, choices } = resolved);
        buildModelOptions();
      }
      showPhase("models");
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    }
  }

  changeModels.addEventListener("click", () => {
    choices = {};
    for (const role of ROLES) {
      const installed = catalog.assets[role].filter(asset => asset.installed);
      if (installed.length > 1) choices[role] = installed;
    }
    buildModelOptions();
    showPhase("models");
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!phase || pending || submit.disabled || signal.aborted) return;
    try {
      if (phase === "models") {
        if (missingDecompositionAssets(catalog, selection).length) {
          pending = true;
          renderModelStatus();
          await request("/install", selection, signal);
          if (signal.aborted) return;
          continueWhenReady = true;
          rememberDecompositionSelection(selection, Object.keys(choices));
          pending = false;
          await refresh();
          return;
        }
        rememberDecompositionSelection(selection, Object.keys(choices));
        showPhase("layers");
        return;
      }
      if (revision !== uc._documentRevision || !uc.layers.includes(layer)) throw new Error("The source layer changed. Reopen the tool.");
      const length = count.valueAsNumber;
      const settings = { ...selection, layer_count: length,
        instructions: Array.from({ length }, (_, index) => instructions[index] || ""),
        enhance_model: enhanceModel(uc) };
      close({ restoreFocus: false });
      startDecomposition(uc, layer, settings);
      uc.stopBtn?.focus();
    } catch (error) {
      pending = false;
      if (signal.aborted) uc.setStatus(error.message, true);
      else {
        if (phase === "models") renderModelStatus();
        status.textContent = error.message;
      }
    }
  });
  cancel.focus();
  void refresh();
}

export { request as decompositionRequest };

import { api } from "../../../scripts/api.js";
import { UniCanvasWidget } from "../vnccs_unicanvas.js";
import { UniCanvasPoseEditor } from "../unicanvas/pose.mjs?v=1796980200000";
import { decompositionAssets, decompositionRequest, missingDecompositionAssets,
    resolveDecompositionSelection } from "../unicanvas/decompose.mjs";
import { extractParts, fitImage, surface } from "./layers.mjs?v=20261212-guide";
import { poseInput } from "./pose.mjs?v=20261216-portrait";

export const uc = UniCanvasWidget.prototype;
export const modes = { qi2: "Qwen Image 2.1", illustrious: "Illustrious", anima: "Anima" };
const presets = { qi2: "qwen_image21", illustrious: "sdxl", anima: "anima" };
const repo = "MIUProject/VNCCS_v3.0";
export const newId = () => "flow_" + [...crypto.getRandomValues(new Uint32Array(4))].map(n => n.toString(16).padStart(8, "0")).join("");
const pause = () => new Promise(resolve => setTimeout(resolve, 1200));

export async function request(path, body, signal) {
    const options = { signal, cache: "no-store" };
    // Cold model loads and sampling run in the same request. Stop owns cancellation.
    if (path === "unicanvas/draw" || path === "flow/plan") options.timeoutMs = null;
    if (body !== undefined) Object.assign(options, { method: "POST", body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", "X-VNCCS-CSRF": "1" } });
    const response = await api.fetchApi("/vnccs/" + path, options);
    if (!response.ok) {
        const message = response.headers.get("Content-Type")?.includes("json") && (await response.json()).error;
        throw Object.assign(new Error(message || path.split("?")[0] + " · HTTP " + response.status), { status: response.status });
    }
    const result = await response.json();
    if (result.error) throw new Error(result.error);
    if (result.cancelled) throw new DOMException("Stopped", "AbortError");
    return result;
}

export async function storePixels(data, signal) {
    const state_id = newId();
    const saved = await request("unicanvas_state_upload",
        { state_id, base_revision: -1, revision: 0, state: { flow: data } }, signal);
    if (saved.status !== "ok" || saved.state_id !== state_id) throw new Error("Could not save Flow images.");
    return state_id;
}

export async function loadPixels(id, signal) {
    if (!/^flow_[a-f0-9]{32}$/.test(id)) throw new Error("Invalid Flow image reference.");
    const result = await request("unicanvas_state/" + id, undefined, signal);
    if (!result.state?.flow) throw new Error("Missing Flow image data.");
    return result.state.flow;
}

const charactersPath = "cg-creator/characters";

export async function spriteCatalog(character, costume, signal) {
    const base = charactersPath + "/" + encodeURIComponent(character);
    const read = value => request(base + "?" + new URLSearchParams({ costume: value }), undefined, signal);
    let catalog = await read(costume).catch(error => {
        if (signal.aborted || error.status !== 404) throw error;
        return {};
    });
    // VNCCS may list the base costume even before it has any generated sprites.
    if (!costume && !catalog.sprites?.length) {
        for (const next of catalog.costumes || []) {
            if (next === catalog.costume) continue;
            const candidate = await read(next);
            if (candidate.sprites?.length) { catalog = candidate; break; }
        }
    }
    const selected = catalog.costume || costume;
    let sprites = (catalog.sprites || []).map(({ name }) => ({
        name, url: api.apiURL("/vnccs/" + base + "/sprite?" + new URLSearchParams({ costume: selected, sprite: name })),
    }));
    if (!Array.isArray(catalog.sprites)) {
        const params = new URLSearchParams({ character, costume: selected });
        const { count } = await request("get_character_pose_preview_meta?" + params, undefined, signal).catch(() => ({}));
        sprites = Array.from({ length: count || 0 }, (_, i) => ({
            name: "Pose " + (i + 1), url: api.apiURL("/vnccs/get_character_pose_preview?" + params + "&index=" + i),
        }));
    }
    signal.throwIfAborted();
    return { character, costumes: catalog.costumes || [], costume: selected, sprites };
}

export async function sourceImage(file, name, sprite) {
    if (file && file.size > 32 * 1024 * 1024) throw new Error("Choose an image smaller than 32 MB.");
    const url = file ? URL.createObjectURL(file) : sprite?.url || await UniCanvasPoseEditor.characterImage(name);
    try {
        const image = await uc.loadImage(url);
        if (image.width * image.height > 4096 ** 2) throw new Error("Character image exceeds 16 megapixels.");
        return fitImage(image, image.width, image.height).toDataURL();
    } finally {
        if (file) URL.revokeObjectURL(url);
    }
}

export async function catalog(signal) {
    const get = path => request(path, undefined, signal);
    const [profiles, local, center, characters, registry] = await Promise.all([
        get("flow/profiles"), get("unicanvas/assets"),
        get("control_center/check?repo_id=" + encodeURIComponent(repo)).catch(() => ({})),
        get(charactersPath).catch(() => get("context_lists")).catch(() => ({})), get("unicanvas/presets"),
    ]);
    return { profiles, local, center, characters: characters.characters || [], presets: registry.presets };
}

export function modelOptions(catalog, mode) {
    const defaultName = catalog.profiles[mode][mode === "illustrious" ? "ckpt_name" : "diffusion_model_name"];
    const options = new Map([[defaultName, defaultName]]);
    for (const preset of catalog.presets) {
        if (preset.settings.generation_mode === presets[mode])
            options.set(preset.settings.ckpt_name || preset.settings.diffusion_model_name, preset.name || preset.id);
    }
    for (const entry of catalog.center.models || []) {
        if (String(entry.kind ?? entry.Kind).toLowerCase() === mode && entry.local_path)
            options.set(relative(entry), entry.name);
    }
    const candidates = mode === "illustrious" ? catalog.local.checkpoints : catalog.local.diffusion_models;
    for (const name of candidates || []) {
        const path = name.replaceAll("\\", "/");
        if (mode === "qi2" && !/(qwen[-_ ]?image[-_ ]?2[._]?1|qi2)/i.test(path)) continue;
        if (mode === "anima" && !/anima/i.test(path)) continue;
        if (!options.has(path)) options.set(path, path);
    }
    return options;
}

function relative(entry) {
    const parts = String(entry.local_path || "").replaceAll("\\", "/").split("/").filter(Boolean);
    return parts[0] === "models" && parts.length > 2 ? parts.slice(2).join("/") : parts.at(-1);
}

async function ensureAssets(catalog, mode, settings, job) {
    const { signal, report } = job;
    const required = mode === "illustrious" ? [["models", "checkpoints", settings.ckpt_name]] :
        [["models", "diffusion_models", settings.diffusion_model_name],
            ["clip", "text_encoders", settings.clip_name], ["vae", "vae_models", settings.vae_name]];
    const missing = required.filter(([, key, name]) => !catalog.local[key]?.some(item => item.replaceAll("\\", "/") === name));
    if (!missing.length) return;
    const preset = catalog.presets.find(p => p.settings.generation_mode === presets[mode] &&
        (p.settings.ckpt_name || p.settings.diffusion_model_name) === required[0][2]);
    const entries = missing.map(([category, , name]) => catalog.center[category]?.find(e => relative(e) === name));
    if (entries.every(Boolean)) {
        for (const [index, entry] of entries.entries()) {
            const [category, key, name] = missing[index];
            report("Downloading " + name);
            await request("control_center/download", { repo_id: repo, category, name: entry.name, skip_existing: true }, signal);
            while (true) {
                await pause();
                const statuses = await request("manager/status?repo_id=" + encodeURIComponent(repo), undefined, signal);
                const status = statuses["cc_" + category + "_" + entry.name];
                if (!status || ["error", "auth_required"].includes(status.status)) throw new Error(status?.message || "Model download failed.");
                if (!["queued", "downloading"].includes(status.status)) break;
                report(status.message || "Downloading " + name, status.progress / 100);
            }
            catalog.local[key].push(name);
        }
    } else {
        if (!preset) throw new Error("Selected model is unavailable. Choose a model in the catalog.");
        report("Preparing " + modes[mode]);
        if (!preset.installed) {
            await request("unicanvas/presets/download", { preset_id: preset.id }, signal);
            while (true) {
                await pause();
                const current = (await request("unicanvas/presets", undefined, signal)).presets.find(p => p.id === preset.id);
                if (current.installed) { preset.installed = true; break; }
                const failed = current.assets.find(a => a.status === "error");
                if (failed || !current.assets.length) throw new Error(failed?.message || "No downloadable model available.");
                report("Downloading " + modes[mode], current.assets.reduce((n, a) => n + (a.installed ? 100 : a.progress || 0), 0) / current.assets.length / 100);
            }
        }
    }
}

export function renderSettings(mode, profile, positive) {
    const { steps, cfg, sampler_name, scheduler, seed, negative, ckpt_name, diffusion_model_name, clip_name, clip_type, vae_name } = profile;
    return { steps, cfg, sampler_name, scheduler, seed, positive, negative,
        ckpt_name, diffusion_model_name, clip_name, clip_type, vae_name,
        generation_mode: presets[mode], batch_size: 1, denoise: 1,
        model_loader: mode === "illustrious" ? "checkpoint" : "diffusion_model",
        qwen21_turbo_enabled: false, qwen_lora_name: "", qwen_lora_strength: 0 };
}

export function sizes(profile) {
    const pixels = profile.target_size * 1024;
    const unit = Math.max(1, Math.round(Math.sqrt(pixels / 144) / 8)) * 8;
    const side = Math.round(Math.sqrt(pixels) / 16) * 16;
    return [{ width: 9 * unit, height: 16 * unit }, { width: side, height: side }];
}

export async function draw(catalog, mode, profile, prompt, job, { capture, reference, size } = {}) {
    if (reference && mode !== "qi2") throw new Error("Reference editing requires Qwen Image 2.1.");
    await ensureAssets(catalog, mode, profile, job);
    const { width, height } = size || sizes(profile)[0];
    const pose = capture ? await poseInput(capture, reference, uc.loadImage) : null;
    const settings = renderSettings(mode, profile, pose ? pose.positive : prompt);
    if (reference && !pose) {
        // The empty canvas sets the output size. Only the original sprite goes to Qwen.
        settings.edit_use_layers_as_reference = false;
        settings.edit_reference_images = [reference];
    }
    const result = await job.run("Rendering with " + modes[mode], id => request("unicanvas/draw", {
        debug_id: id, mode: reference ? "img2img" : "txt2img", source_empty: !pose,
        ...(pose ? { pose_edit: pose.pose_edit } : { image: surface(width, height).toDataURL() }),
        settings,
        inference_size: { width, height }, output_size: { width, height },
    }, job.signal));
    const image = await uc.loadImage(api.apiURL("/view?" + new URLSearchParams(result.image)));
    return { width, height, image: fitImage(image, width, height).toDataURL() };
}

export async function ming(job, tachie = "", { install = true, onStatus } = {}) {
    const catalog = () => tachie
        ? decompositionRequest("/assets?tachie=" + encodeURIComponent(tachie), undefined, job.signal)
        : decompositionAssets(job.signal);
    let assets = await catalog();
    if (install && assets.missing_nodes?.length) throw new Error("Update ComfyUI to use Ming Image decomposition.");
    const { selection } = resolveDecompositionSelection(assets);
    if (tachie) {
        if (selection.model !== tachie) throw new Error("Restart ComfyUI to load Tachie Turbo support.");
        selection.tachie = tachie;
    }
    let requested = false;
    while (true) {
        job.signal.throwIfAborted();
        const missing = missingDecompositionAssets(assets, selection);
        const active = missing.find(a => uc.presetAssetStatus(a).progress);
        const failed = missing.find(a => a.status === "error");
        const model = assets.assets.model.find(a => a.variant === selection.model);
        onStatus?.({ model, missing, active, failed });
        if (!missing.length || (!install && !active)) return selection;
        if (install && !requested) {
            if (missing.some(a => !uc.presetAssetStatus(a).progress)) {
                job.report?.(tachie ? "Installing Tachie Turbo" : "Installing Ming Image");
                await decompositionRequest("/install", selection, job.signal);
            }
            requested = true;
        } else if (failed) throw new Error(failed.message || "Ming download failed.");
        if (active) job.report?.("Downloading " + (active.relative_name || "Ming Image"), (active.progress || 0) / 100);
        await pause();
        assets = await catalog();
    }
}

export async function separate(job, selection, input, layers, label, stage) {
    const result = await job.run(label, debug_id => decompositionRequest("", {
        ...selection, debug_id, stage, image: input.image, layer_count: layers.length, layers,
    }, job.signal));
    if (result.cancelled) throw new DOMException("Stopped", "AbortError");
    if (result.layers?.length !== layers.length) throw new Error("Ming returned incomplete layers.");
    const parts = [], skipped = [];
    const rect = input.rect || { x: 0, y: 0, width: input.width, height: input.height };
    // Tachie separates the head across several slots. Composite them at full resolution
    // before cropping so the portrait still replaces one guide with the original bounds.
    const guides = layers.filter(spec => spec.role === "head");
    let guide, guideIndex;
    for (const [i, spec] of layers.entries()) {
        if (spec.role === "discard" || spec.role === "background") continue;
        const image = await uc.loadImage(result.layers[i].image);
        job.signal.throwIfAborted();
        if (spec.role === "head" && guides.length > 1) {
            if (!guide) {
                guideIndex = parts.length;
                guide = surface(image.width, image.height).getContext("2d");
                guide.globalCompositeOperation = "destination-over";
            }
            guide.drawImage(image, 0, 0);
            continue;
        }
        const extracted = extractParts(image, spec, rect);
        if (extracted.length) parts.push(...extracted);
        else if (spec.role !== "head") skipped.push(spec.name);
    }
    if (guide) parts.splice(guideIndex, 0, ...extractParts(guide.canvas, { name: "Head", role: "head" }, rect));
    if (guides.length && !parts.some(part => part.role === "head"))
        throw new Error("Empty alignment head. Review its prompt before assembling the portrait.");
    // If a detail pass produced nothing, keep the already separated parent intact.
    if (!parts.length && input.rect) parts.push(input);
    if (!parts.some(part => part.role === "part")) throw new Error("No visible Ming layers for " + input.name + ". Review the prompts.");
    return { parts, skipped };
}

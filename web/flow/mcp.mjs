import { mingProfile } from "./studio.mjs?v=20261212-pose-panels";
import { surface } from "./layers.mjs?v=20261212-neck";
import { uc } from "./runtime.mjs?v=20261212-flow-guide";

function inspect(w) {
    const info = w.$(".info");
    const layers = {};
    for (const [key, value] of Object.entries(w.media)) {
        if (Array.isArray(value) && key !== "frames")
            layers[key] = value.map(({ name, rect, role, clipped }) => ({ name, rect, role, clipped }));
    }
    return { revision: w._mcpRevision, name: w.state.name, running: !!w.job, status: info.textContent,
        error: info.classList.contains("error"), refs: w.state.refs, models: w.state.mingModels,
        layers, plans: w.state.plans, complete: !!w.complete() };
}

async function preview(w, { stage, index, parent, max_side = 1024 }) {
    const revision = w._mcpRevision;
    if (!Number.isInteger(max_side) || max_side < 64 || max_side > 2048) throw new Error("Invalid preview size.");
    let width, height, parts;
    if (stage === "result" && w.complete()) {
        const result = w.composition();
        ({ width, height } = result);
        parts = result.groups.flatMap(g => g.layers).filter(p => !w.state.hidden.includes(p.id)).reverse();
    } else {
        const key = stage === "detail" ? "detail_" + parent : stage;
        const item = stage === "full" ? w.media.full : w.media[key]?.[index];
        if (!item?.image) throw new Error("Specify an available frame or layer index.");
        const img = await uc.loadImage(item.image);
        width = img.width; height = img.height;
        parts = [{ img, width, height, left: 0, top: 0 }];
    }
    const k = Math.min(1, max_side / Math.max(width, height));
    const out = surface(Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)));
    const ctx = out.getContext("2d");
    ctx.scale(k, k);
    for (const p of parts) ctx.drawImage(p.img || await uc.loadImage(p.image), p.left, p.top, p.width, p.height);
    return { revision, width, height, image: out.toDataURL() };
}

function validate(layers, body) {
    if (!Array.isArray(layers) || layers.length < 2 || layers.length > 16 ||
        layers.at(-1)?.role !== "background" || !layers.some(l => l?.role === "part") ||
        layers.some((l, i) => !l || typeof l.name !== "string" || !l.name.trim() || l.name.length > 160 ||
            typeof l.description !== "string" || !l.description.trim() || l.description.length > 1024 ||
            (i < layers.length - 1 && !["head", "part", "discard"].includes(l.role)) ||
            (l.split != null && (typeof l.split !== "string" || l.split.length > 100))) ||
        layers.some(l => l.role === "head") !== body)
        throw new Error("Review the layer plan. Body needs an alignment head and all plans need a final background.");
}

export async function flowCommand(w, tool, a) {
    if (tool !== "flow") throw new Error("Use the Flow tool for this editor.");
    if (w._isRestoring || !w.state) throw new Error("Flow is not ready.");
    if (a.action === "inspect") return inspect(w);
    if (a.action === "preview") return preview(w, a);
    if (a.revision !== w._mcpRevision) throw new Error("Flow changed. Inspect again.");
    if (a.action === "stop") {
        if (w.job) { w.cancel(); w.render(); w.info("Stopped"); w.sync(); }
        return inspect(w);
    }
    if (w.job) throw new Error("Flow is busy.");
    if (a.action === "export" && w.complete()) {
        w.go(6);
        void w.perform(job => w.savePsd(job));
        return inspect(w);
    }
    const key = a.stage, page = key === "head" ? 3 : key === "body" ? 4 : key === "detail" ? 5 : 0;
    if (!page || !w.available(page) || !["analyze", "generate"].includes(a.action))
        throw new Error("Choose an available head, body or detail operation.");
    const parent = w.inputs(page).find(p => p.index === (page === 5 ? a.parent : 0));
    if (!parent) throw new Error("Select a body part by parent index.");
    const profile = a.model === "standard" ? "" : a.model ?? mingProfile(w.state.mingModels, key);
    if (!["", "turbo", "turbo_v2"].includes(profile)) throw new Error("Unknown Ming model.");
    const variant = profile || "standard";
    const layers = a.layers ?? w.state.plans[key]?.[variant]?.[parent.index];
    if (a.action === "generate") validate(layers, page === 4);
    w.state.mingModels[key] = profile;
    const plans = (w.state.plans[key] ??= {})[variant] ??= {};
    if (a.action === "generate") plans[parent.index] = layers;
    w.go(page, true, page === 5 ? parent.index : undefined);
    void w.perform(async job => {
        if (a.action === "analyze") {
            const proposed = await w.analyzeLayers(job, page, [parent], profile);
            validate(proposed[parent.index], page === 4);
            Object.assign(plans, proposed);
        } else {
            await w.runSeparation(job, page, [parent], plans, profile);
        }
    });
    return { running: true, revision: w._mcpRevision };
}

import { creatorTools, attributes, resolutionControl, mountStyles } from "./creator.mjs?v=20261212-tachie";
import { enableUniCanvasGraphNavigationForwarding } from "../vnccs_unicanvas.js";
import { installCustomSelects } from "../shared/custom_select.mjs?v=20261104-scaled-menu";
import { captureAPose, creatorMannequin } from "./pose.mjs?v=20261216-portrait";
import { assemble, checkHairMask, extractParts, faceBase, fitImage, hairSlot, labelLegs, planBodyHair,
    portraitParts, psdDocument, upperBody } from "./layers.mjs?v=20261216-hair";
import { catalog, draw, modelOptions, modes, request, loadPixels, ming, newId, separate,
    sizes, sourceImage, spriteCatalog, storePixels, uc } from "./runtime.mjs?v=20261216-portrait";
import { layout, icon } from "./layout.mjs?v=20261212-pose-panels";

const titles = ["Character", "A-pose", "Portrait", "Head", "Body", "Details", "Result"];
const icons = ["user", "pose", "portrait", "head", "body", "detail", "layers"];
const stages = ["source", "full", "portrait", "head", "body", "detail"];
const portraitPrompt = `Draw character's portrait closeup.
The head is facing straight ahead.
The head is not tilted.
Portrait view, showing the shoulders.
Upscale image.`;
const mingModels = [
    ["", "Ming 0.2 · Standard"],
    ["turbo", "Tachie Turbo · Classic V1"],
    ["turbo_v2", "Tachie · Clean V2 Ultra-Turbo"],
];

export function mingProfile(models, stage) {
    // An explicit Standard ("") overrides the preceding stage.
    return models[stage] ?? (stage === "detail" ? models.body : undefined) ?? models.head ?? "";
}

function element(tag, className = "", text = "") {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
}

function image(url, cls = "") {
    const img = element("img", cls);
    img.alt = "";
    img.draggable = false;
    img.src = url;
    return img;
}

function button(label, fn, symbol, cls = "") {
    const b = uc._button(label, cls, fn);
    if (symbol) b.insertAdjacentHTML(cls === "primary" ? "beforeend" : "afterbegin", icon(symbol));
    return b;
}

function initialState() {
    return { version: 1, page: 0, name: "", mode: "qi2", sourceMode: "VNCCS", profiles: {}, styles: {},
        character: { sex: "female", age: 25 }, refs: {}, plans: {}, mingModels: {}, hidden: [] };
}

function parseState(raw) {
    const state = JSON.parse(raw || "{}");
    if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid Flow state.");
    if (!Object.keys(state).length) return initialState();
    if (state.version !== 1 || !Number.isInteger(state.page) || !titles[state.page] ||
        !Object.hasOwn(modes, state.mode) || !Array.isArray(state.hidden) ||
        !["refs", "plans", "profiles", "styles"].every(k => state[k] && typeof state[k] === "object" && !Array.isArray(state[k])))
        throw new Error("Cannot restore this Flow state.");
    const saved = state.mingModels ?? { head: state.tachie === "turbo_lora" ? "turbo" : state.tachie };
    state.mingModels = {};
    for (const key of ["head", "body", "detail"]) {
        if (mingModels.some(([id]) => id === saved[key])) state.mingModels[key] = saved[key];
    }
    delete state.tachie;
    state.character ||= { sex: "female", age: 25, additional_details: state.description || "" };
    delete state.description;
    delete state.prompts;
    return state;
}

export class FlowStudio {
    constructor(node, field) {
        this.node = node;
        this.standalone = !!node.flowStandalone;
        this._mcpRevision = 0;
        this.field = field;
        this.container = element("div", "vnccs-flow");
        this.root = this.container.attachShadow({ mode: "open" });
        this.root.innerHTML = layout;
        this.$ = selector => this.root.querySelector(selector);
        this.content = this.$("#content");
        this.view = this.$("#view");
        this.workspace = this.$(".workspace");
        this.selects = installCustomSelects(this.workspace, { theme: "unicanvas" });
        this.tags = {};
        this.creatorTheme = element("style");
        this.root.append(this.creatorTheme);
        if (!this.standalone) enableUniCanvasGraphNavigationForwarding(this.workspace);
        this.workspace.addEventListener("keydown", event => {
            if (event.key === "Escape") this.$(".mcp-preview")?.remove();
            event.stopPropagation();
        });
        this.workspace.addEventListener("keyup", event => event.stopPropagation());
        this.fit = this.installViewport(this.$("#stage"), this.view, this.$("#left .tools"));
        this.fitPose = this.installViewport(this.$("#pose-stage"), this.$("#pose-frame"), this.$("#pose-panel .tools"));
        this.observer = new ResizeObserver(() => {
            if (!this.standalone) uc.updateMainUIScale.call(this);
            this.layoutLayers();
            this.layoutComposite();
        });
        this.observer.observe(this.container);
        this.observer.observe(this.view);
        this.restore();
    }

    showPreview(src, { stage, parent, index }) {
        const key = stage === "detail" ? "detail_" + parent : stage;
        const name = this.media[key]?.[index]?.name || (stage === "result" ? "Composite" : "Full body");
        const overlay = element("div", "mcp-preview check");
        const close = button("", () => overlay.remove());
        close.title = close.ariaLabel = "Close preview";
        close.append(element("span", "", name), "×");
        overlay.append(image(src), close);
        this.$(".mcp-preview")?.remove();
        this.$("#stage").append(overlay);
        this.fit();
    }

    installViewport(stage, view, tools) {
        const output = element("output");
        let zoom = 1, x = 0, y = 0, drag;
        const update = () => {
            view.style.transform = "translate(" + x + "px," + y + "px) scale(" + zoom + ")";
            const preview = stage.querySelector(".mcp-preview img");
            if (preview) preview.style.transform = view.style.transform;
            output.value = Math.round(zoom * 100) + "%";
        };
        const fit = () => { zoom = 1; x = y = 0; drag = null; update(); };
        const scale = (factor, event) => {
            const next = Math.min(8, Math.max(0.25, zoom * factor));
            if (stage.closest(".posing")) {
                const rect = stage.getBoundingClientRect();
                const px = event ? ((event.clientX - rect.left) / rect.width - 0.5) * stage.clientWidth : 0;
                const py = event ? ((event.clientY - rect.top) / rect.height - 0.5) * stage.clientHeight : 0;
                x = px + (x - px) * next / zoom;
                y = py + (y - py) * next / zoom;
            }
            zoom = next;
            update();
        };
        const tool = (name, action, key) => {
            const b = button("", action, key, "plain");
            b.title = name;
            b.setAttribute("aria-label", name);
            return b;
        };
        tools.append(tool("Zoom out", () => scale(0.8), "minus"), output, tool("Zoom in", () => scale(1.25), "plus"),
            element("i", "sep"), tool("Fit to view", fit, "fit"));
        stage.onwheel = event => {
            event.preventDefault(); event.stopPropagation();
            scale(Math.exp(-event.deltaY * 0.0015), event);
        };
        stage.onpointerdown = event => {
            if (event.button !== 0 || event.target.closest("button")) return;
            stage.setPointerCapture(event.pointerId);
            const ratio = stage.clientWidth / stage.getBoundingClientRect().width;
            drag = { id: event.pointerId, ratio, x: event.clientX * ratio - x, y: event.clientY * ratio - y };
        };
        stage.onpointermove = event => {
            if (event.pointerId !== drag?.id) return;
            x = event.clientX * drag.ratio - drag.x;
            y = event.clientY * drag.ratio - drag.y;
            update();
        };
        stage.onlostpointercapture = () => { drag = null; };
        stage.ondblclick = event => { if (stage.closest(".posing") && !event.target.closest("button")) fit(); };
        fit();
        return fit;
    }

    async restore() {
        this._isRestoring = true;
        this.cancel();
        this.mingCards?.abort();
        this.loading?.abort();
        const controller = this.loading = new AbortController();
        const { signal } = controller;
        this.parentIndex = undefined;
        this.workspace.inert = true;
        this.info("Loading Flow…");
        try {
            const state = parseState(this.field.value);
            const media = {};
            const [data, tools] = await Promise.all([catalog(signal), creatorTools(signal).catch(() => null)]);
            const library = state.library;
            const sprites = library ? await spriteCatalog(library.character, library.costume, signal).catch(() => null) : null;
            const hair = [];
            for (const [key, id] of Object.entries(state.refs)) {
                if (!stages.includes(key) && key !== "frames" && !/^detail_\d+$/.test(key)) throw new Error("Invalid Flow stage.");
                const item = await loadPixels(id, signal);
                const items = Array.isArray(item) ? item : [item];
                if (!items.length || items.some(part => !/^data:image\/png;base64,/.test(part?.image)))
                    throw new Error("Damaged Flow image data.");
                for (const part of items) {
                    const image = await uc.loadImage(part.image);
                    signal.throwIfAborted();
                    if (key === "head" && hairSlot(part.name)) hair.push([part, image]);
                    if (key === "body" && part.role === "head") {
                        const [guide] = extractParts(image, part, part.rect);
                        if (!guide) throw new Error("Empty alignment head.");
                        Object.assign(part, guide);
                    }
                }
                if (key.startsWith("detail_")) labelLegs(items);
                media[key] = item;
            }
            for (const [part, image] of hair) checkHairMask(part, image, media.portrait);
            signal.throwIfAborted();
            for (const mode of Object.keys(modes)) {
                const saved = state.profiles[mode];
                state.profiles[mode] = { ...data.profiles[mode], seed: 0,
                    seed_mode: saved?.seed == null ? "randomize" : "fixed", ...saved };
            }
            this.data = data;
            this.tools = tools;
            this.creatorTheme.textContent = tools ? ".vnccs-creator-container{" + tools.SAKURA_THEME_CSS + "}" +
                tools.SAKURA_CREATOR_CONTROL_CSS.replaceAll("vnccs-common-creator-", "vnccs-creator-") +
                tools.SAKURA_INTERACTION_CSS + tools.STYLE_PICKER_CSS : "";
            this.sprites = sprites;
            this.state = state;
            this.media = media;
            this.styles = {};
            this.review = false;
            if (!this.available(state.page)) throw new Error("Flow is missing a required stage.");
            this.render({ entering: true });
            this.workspace.inert = false;
            this._isRestoring = false;
            this._mcpRevision++;
        } catch (error) {
            if (signal.aborted) return;
            this.poseLayout(false);
            this.info("Restore failed. " + (error.message || "Invalid image."), true);
            this.workspace.inert = false;
            this.$("main").inert = this.$("nav").inert = true;
            this.actions(button("Retry", () => this.restore(), "redo"));
        }
    }

    sync() {
        if (this._disposed || this.workspace.inert) return;
        this._mcpRevision++;
        this.field.value = JSON.stringify(this.state);
        this.node.setDirtyCanvas?.(true, false);
    }

    info(message, error = false, fraction) {
        const el = this.$(".info");
        el.classList.toggle("error", error);
        el.textContent = el.title = message;
        const bar = this.$("#progress");
        bar.hidden = !Number.isFinite(fraction);
        bar.style.transform = "scaleX(" + (bar.hidden ? 0 : Math.min(1, Math.max(0, fraction))) + ")";
    }

    heading(title, meta = "", symbol = icons[this.state.page]) {
        const h = element("h2", "", title);
        h.insertAdjacentHTML("afterbegin", icon(symbol));
        this.$("#heading").replaceChildren(h, element("span", "meta", meta));
    }

    actions(...items) { this.$(".actions").replaceChildren(...items.filter(Boolean)); }

    primary(label, handler, key = "next") {
        return button(label, () => this.perform(handler), key, "primary");
    }

    cancel() {
        if (this.job?.id) void request("unicanvas/interrupt", { draw_id: this.job.id }).catch(() => {});
        this.job?.controller.abort();
        this.job = null;
        uc.stopDrawProgressPolling.call(this);
    }

    stopDrawProgressPolling() { uc.stopDrawProgressPolling.call(this); }

    updateGenerationProgress(progress) {
        if (!this.job?.id) return;
        this.info([this.job.label, progress.message].filter(Boolean).join(" · "), false, Number(progress.progress));
    }

    async perform(task) {
        if (this.job || this._disposed) return;
        const controller = new AbortController(), signal = controller.signal;
        const job = this.job = {
            controller, signal,
            report: (text, fraction) => { if (!signal.aborted) this.info(text, false, fraction); },
            run: async (label, operation, poll = true) => {
                signal.throwIfAborted();
                job.label = label; job.id = newId();
                job.report(label);
                if (poll) uc.startDrawProgressPolling.call(this, job.id);
                try {
                    const result = await operation(job.id);
                    signal.throwIfAborted();
                    return result;
                } finally {
                    if (this.job === job) this.stopDrawProgressPolling();
                    job.id = null;
                }
            },
        };
        // Lock the layer editor while leaving its scroll container interactive.
        const controls = this.content.querySelector(".layer-plan") || this.content;
        controls.inert = this.$("nav").inert = true;
        this.$("#heading").inert = true;
        this.actions(button("Stop", () => {
            this.cancel();
            this.render();
            this.info("Stopped");
        }, "stop"));
        try {
            await task(job);
            signal.throwIfAborted();
            this.sync();
            this.render();
            if (job.notice) this.info(job.notice);
        } catch (error) {
            if (signal.aborted) return;
            this.render();
            this.info(error.message || "Unable to load image.", true);
        } finally {
            if (this.job === job) this.job = null;
        }
    }

    dispose() {
        this._disposed = true;
        this.detachMcp?.();
        this.creatorUI?.dispose();
        this.wizard?.remove();
        this.mingCards?.abort();
        this.loading?.abort();
        this.cancel();
        this.observer.disconnect();
        this.releasePicker?.();
        this.selects.disconnect();
    }

    async commit(key, pixels, job) {
        job.report("Saving " + key.replace("_", " "));
        const id = await storePixels(pixels, job.signal);
        job.signal.throwIfAborted();
        const state = this.state;
        const chain = ["source", "frames", "full", "portrait", "head", "body"];
        const index = chain.indexOf(key);
        // Replacing the portrait layers only changes their registration in the final composite.
        // Body and its details come from the full pose and remain valid.
        if (key === "head" && this.media.body) {
            const guide = this.media.body.findIndex(p => p.role === "head");
            delete state.refs["detail_" + guide];
            delete this.media["detail_" + guide];
            for (const plans of Object.values(state.plans.detail || {})) delete plans[guide];
        } else if (index >= 0 && key !== "head") {
            for (const name of Object.keys(state.refs)) {
                if (chain.indexOf(name) > index || name.startsWith("detail_")) {
                    delete state.refs[name];
                    delete this.media[name];
                }
            }
            for (const name of Object.keys(state.plans)) {
                if (chain.indexOf(name) > index || name === "detail") delete state.plans[name];
            }
        }
        state.hidden = [];
        state.refs[key] = id;
        this.media[key] = pixels;
        this.sync();
    }

    complete(media = this.media) {
        return media.body?.every((part, index) => part.role === "head" || media["detail_" + index]);
    }

    available(page) {
        const m = this.media;
        return Boolean([true, m.frames, m.full, m.portrait, m.head, m.body, this.complete()][page]);
    }

    go(page, review = false, parentIndex) {
        if (this.job || !this.available(page)) return;
        this.state.page = page;
        this.review = review;
        this.parentIndex = parentIndex;
        this.fit();
        this.fitPose();
        this.render({ entering: true });
        this.sync();
    }

    poseLayout(active) {
        const main = this.$("main");
        if (main.classList.contains("posing") === active) return;
        main.classList.toggle("posing", active);
        const footer = this.$("footer"), progress = this.$("#progress");
        if (active) {
            this.$("#right").append(footer);
            footer.append(progress);
        } else {
            main.after(footer, progress);
            this.$("#pose-frame img").removeAttribute("src");
            this.$("#pose-switch").replaceChildren();
        }
    }

    render({ entering = false } = {}) {
        this.mingCards?.abort();
        this.mingStatus = null;
        this.creatorUI?.dispose();
        this.creatorUI = null;
        this.wizard?.remove();
        this.wizard = null;
        this.releasePicker?.();
        this.releasePicker = null;
        const s = this.state, p = s.page, m = this.media;
        this.$("main").inert = this.content.inert = this.$("nav").inert = this.$("#heading").inert = false;
        this.$("nav").replaceChildren(...titles.map((name, i) => {
            const b = button(name, () => this.go(i), icons[i], p === i ? "on" : "");
            b.disabled = !this.available(i);
            b.title = name;
            if (p === i) b.setAttribute("aria-current", "step");
            return b;
        }));
        const posing = p === 1 || p === 2;
        this.poseLayout(posing);
        const title = this.$("#title");
        title.textContent = ["Reference", "Reference", "Reference", "Portrait", "Full body", "Full body", "Composite"][p];
        title.insertAdjacentHTML("afterbegin", icon(posing ? "image" : "eye"));
        this.$(".mcp-preview")?.remove();
        this.view.replaceChildren();
        this.content.replaceChildren();
        this.content.scrollTop = this.content.scrollLeft = 0;
        this.$("main").classList.toggle("upload", p === 0 && s.sourceMode === "Upload");
        this.$("#empty").hidden = !!m.source;
        const preview = p <= 2 ? m.source : p === 3 ? m.portrait : p < 6 ? m.full : null;
        const creatorPreview = preview && !p && s.sourceMode === "Create" && this.tools;
        if (preview && !creatorPreview) {
            const img = image(preview.image);
            if (posing) {
                const size = this.$("#source-size");
                size.textContent = "";
                img.onload = () => {
                    if (this.view.contains(img)) size.textContent = img.naturalWidth + " × " + img.naturalHeight + " px";
                };
            }
            this.view.append(img);
        }
        this.info(p >= 3 ? "Ming Image 0.2 Layer" : "");
        if (!p) {
            this.character();
            if (creatorPreview) {
                const img = element("img");
                img.draggable = false;
                this.view.append(element("div", "vnccs-common-ui-preview-aura"), img);
                this.creatorUI.presentPreview(img, this.$("#empty"), preview.image, s.name);
            }
        }
        else if (p <= 2) this.pose(p, entering);
        else if (p === 6) this.result();
        else this.layers(p);
    }

    select(label, entries, value, change) {
        const field = element("label", "block", label);
        const select = element("select");
        for (const [id, name] of entries) select.add(new Option(name, id));
        select.value = value;
        select.onchange = () => change(select.value);
        field.append(select);
        return field;
    }

    text(label, target, key, max = 3000) {
        const field = element("label", "block", label);
        const input = element("textarea");
        input.rows = 2;
        input.maxLength = max;
        input.value = target[key] || "";
        input.oninput = () => { target[key] = input.value; this.sync(); };
        field.append(input);
        return field;
    }

    generationProfile(mode) {
        const profile = this.state.profiles[mode];
        if (profile.seed_mode === "randomize") {
            profile.seed = uc.generateRandomSeed();
            this.content.querySelector(".seed-row input").value = profile.seed;
            this.sync();
        }
        return { ...profile };
    }

    settings(wrap, mode, poseSize) {
        const profile = this.state.profiles[mode], local = this.data.local;
        const key = mode === "illustrious" ? "ckpt_name" : "diffusion_model_name";
        const options = modelOptions(this.data, mode);
        const set = (field, value) => {
            profile[field] = value;
            if (field === "target_size") poseSize?.();
            this.sync();
        };
        const creator = !!this.creatorUI;
        const chooseModel = value => {
            set(key, value);
            if (mode === "qi2") {
                const turbo = /qwen[-_]image[-_]2\.1[-_]turbo/i.test(value);
                set("steps", turbo ? 8 : this.data.profiles.qi2.steps);
            }
            if (creator) this.generationFields(wrap);
            else if (poseSize) controls.steps.querySelector("input").value = profile.steps;
            else if (mode === "qi2") this.render();
        };
        if (!options.has(profile[key])) options.set(profile[key], "Unavailable · " + profile[key]);
        if (creator) {
            const ui = this.creatorUI;
            const model = this.tools.createSakuraSelect(ui, "flow-model-" + this.node.id,
                Array.from(options, ([value, label]) => ({ value, label })), profile[key], chooseModel,
                "vnccs-creator-model-card is-picker-head is-selected");
            model.ariaLabel = modes[mode];
            const installed = ((mode === "illustrious" ? local.checkpoints : local.diffusion_models) || [])
                .some(path => path.replaceAll("\\", "/") === profile[key]);
            model.append(element("span", "vnccs-creator-model-card-status " + (installed ? "ok" : "missing"),
                installed ? "Installed" : "Not installed"));
            wrap.append(model);
            ui._playMotion(model, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }]);
        } else wrap.append(this.select(poseSize ? "Model" : modes[mode], options, profile[key], chooseModel));
        const controls = {};
        for (const [field, label, list] of [["sampler_name", "Sampler", local.samplers], ["scheduler", "Scheduler", local.schedulers]]) {
            const values = [...new Set([profile[field], ...list])];
            if (creator) {
                const block = element("div", "vnccs-creator-gen-param-field");
                const select = this.tools.createSakuraSelect(this.creatorUI, "flow-" + field + "-" + this.node.id,
                    values, profile[field], v => set(field, v), "vnccs-creator-gen-param-select");
                select.ariaLabel = label;
                block.append(element("span", "vnccs-creator-label", label), select);
                controls[field] = block;
            } else controls[field] = this.select(label, values.map(s => [s,s]), profile[field], v => set(field, v));
        }
        for (const [field, label, min, max, step] of [["steps", "Steps", 1, 150, 1], ["cfg", "CFG", 0, 30, 0.1],
            ["seed", "Seed", 0, Number.MAX_SAFE_INTEGER, 1]]) {
            const item = element("label", creator ? "vnccs-creator-gen-param-field" : "block");
            item.append(element("span", creator ? "vnccs-creator-label" : "", label));
            const input = element("input", creator ? "vnccs-creator-gen-param-input" : "");
            Object.assign(input, { type: "number", min, max, step, value: profile[field] });
            input.required = true;
            input.oninput = () => {
                if (input.validity.valid) set(field, input.valueAsNumber);
            };
            input.onblur = () => { if (!input.validity.valid) input.value = profile[field]; };
            if (field === "seed") {
                const row = element("span", "seed-row");
                const refresh = () => uc.syncSeedModeControl.call({ container: row, settings: profile });
                const dice = button("", () => {
                    set("seed_mode", profile.seed_mode === "randomize" ? "fixed" : "randomize");
                    refresh();
                }, "dice", "seed-dice");
                dice.dataset.action = "seed-mode";
                dice.ariaLabel = "Toggle random seed";
                input.ariaLabel = "Seed";
                row.append(input, dice);
                item.append(row);
                refresh();
            } else item.append(input);
            controls[field] = item;
        }
        wrap.append(resolutionControl(this.tools, profile, set));
        const { steps, cfg, seed, sampler_name: sampler, scheduler } = controls;
        if (creator) {
            const grid = element("div", "vnccs-creator-gen-param-grid");
            grid.append(steps, sampler, cfg, scheduler);
            wrap.append(grid, seed);
        } else {
            const row = element("div", "row"), numbers = element("div", "row");
            row.append(sampler, scheduler);
            numbers.append(steps, cfg);
            if (poseSize) wrap.append(element("h3", "", "Sampling"), row, numbers, seed);
            else wrap.append(row, numbers, seed);
        }
    }

    generationFields(holder) {
        this.releasePicker?.();
        this.releasePicker = null;
        const style = this.$(".attributes .style-picker");
        style.textContent = "Loading styles…";
        holder.replaceChildren();
        this.settings(holder, this.state.mode);
        void mountStyles(this, style);
    }

    async choose(job, file, name, sprites = null, sprite = null) {
        job.report("Loading character");
        const data = await sourceImage(file, name, sprite);
        job.signal.throwIfAborted();
        await this.commit("source", { image: data }, job);
        this.state.name = name;
        this.sprites = sprites;
        this.state.library = sprites ? { character: name, costume: sprites.costume, sprite: sprite?.name } : null;
    }

    library(wrap) {
        const names = this.data.characters, selected = this.state.library;
        if (!names.length) {
            wrap.append(element("p", "", "No VNCCS characters available. Upload an image or create a character."));
            return;
        }
        const load = (name, costume = "") => {
            if (!name) return;
            this.perform(async job => {
                job.report("Loading sprites");
                const sprites = await spriteCatalog(name, costume, job.signal);
                this.sprites = sprites;
                if (!sprites.sprites.length && costume) {
                    throw new Error("No sprites in this costume. Choose another costume.");
                }
                await this.choose(job, null, name, sprites, sprites.sprites[0]);
            });
        };
        const data = this.sprites;
        const row = element("div", "row");
        const list = this.select("Character", [["", "Choose a character"], ...names.map(n => [n,n])],
            data?.character || selected?.character || "", name => load(name));
        list.querySelector("option").disabled = true;
        row.append(list);
        if (data?.costumes.length) row.append(this.select("Costume", data.costumes.map(n => [n,n]),
            data.costume, costume => load(data.character, costume)));
        wrap.append(row);
        if (!data?.sprites.length) return;
        const grid = element("div", "sprites");
        wrap.append(element("h3", "", "Sprite"), grid);
        for (const sprite of data.sprites) {
            const active = data.character === selected?.character && data.costume === selected?.costume && sprite.name === selected?.sprite;
            const tile = button("", () => {
                if (!active) this.perform(job => this.choose(job, null, data.character, data, sprite));
            }, "", "sprite check" + (active ? " chosen" : ""));
            tile.title = sprite.name;
            tile.setAttribute("aria-label", sprite.name);
            tile.setAttribute("aria-pressed", String(active));
            const img = element("img");
            Object.assign(img, { loading: "lazy", alt: sprite.name, draggable: false, src: sprite.url });
            tile.append(img);
            grid.append(tile);
        }
        const current = grid.querySelector(".chosen");
        if (current) this.content.scrollTop = Math.max(0, grid.offsetTop + current.offsetTop + current.offsetHeight - this.content.clientHeight);
    }

    character() {
        const s = this.state, m = this.media;
        this.heading("Character setup");
        const wrap = element("div", "wrap"), row = element("div", "row");
        this.content.append(wrap);
        wrap.append(row);
        for (const name of ["VNCCS", "Upload", "Create"]) {
            const b = button(name, () => {
                s.sourceMode = name; this.sync(); this.render();
            }, name === "Upload" ? "upload" : name === "Create" ? "spark" : "user", s.sourceMode === name ? "chosen" : "");
            row.append(b);
        }
        const actions = [];
        if (s.sourceMode === "VNCCS") {
            this.library(wrap);
        } else if (s.sourceMode === "Upload") {
            const file = element("input");
            file.type = "file"; file.accept = "image/png,image/jpeg,image/webp"; file.hidden = true;
            file.onchange = () => {
                const f = file.files[0];
                if (f && !this.job && this.content.contains(file)) this.perform(job => this.choose(job, f, f.name));
            };
            wrap.append(file, button("Upload character", () => file.click(), "upload", "upload-character"));
            wrap.append(element("p", "", m.source ? s.name : "Choose a full-body PNG, JPEG or WebP image."));
        } else {
            const columns = element("div", "creator-layout " + (this.tools ? "vnccs-common-ui-host" : "fallback"));
            wrap.append(columns);
            this.creatorUI = this.tools?.createSakuraInteractions(columns, this.node);
            const right = element("div", "creator-controls");
            const clothes = element("div", "clothes vnccs-creator-col");
            const panel = attributes(this, clothes);
            const settings = element("div", "generation vnccs-creator-col");
            const models = element("div", "vnccs-creator-tab-row");
            const holder = element("div", "vnccs-creator-subsection");
            const selectMode = id => {
                const changed = s.mode !== id;
                s.mode = id;
                panel.updateBackground(changed);
                for (const tab of models.children) {
                    const selected = tab.value === id;
                    tab.classList.toggle("is-active", selected);
                    tab.setAttribute("aria-pressed", String(selected));
                }
                models.style.setProperty("--selected", ["qi2", "anima", "illustrious"].indexOf(id));
                this.generationFields(holder);
            };
            for (const id of ["qi2", "anima", "illustrious"]) {
                const tab = button(modes[id], () => { selectMode(id); this.sync(); }, "", "vnccs-creator-tab");
                tab.value = id;
                models.append(tab);
            }
            settings.append(element("div", "vnccs-creator-section-title", "Generation"), models, holder);
            right.append(settings, clothes);
            columns.append(panel, right);
            selectMode(s.mode);
            actions.push(this.primary("Create character", async job => {
                const profile = this.generationProfile(s.mode);
                const info = { ...s.character, ...s.styles[s.mode] };
                const { positive, negative } = await request("flow/character", {
                    mode: s.mode, character_info: info, costume_info: s.costume,
                }, job.signal);
                const result = await draw(this.data, s.mode, { ...profile, negative }, positive, job);
                await this.commit("source", { ...result, created: true }, job);
                this.sprites = s.library = null;
                s.name = "New character";
            }, "spark"));
        }
        const libraryMatches = !this.sprites || (s.library?.character === this.sprites.character &&
            s.library?.costume === this.sprites.costume);
        if (m.source && (s.sourceMode !== "VNCCS" || libraryMatches)) {
            if (m.frames) actions.push(button("A-pose", () => this.go(1), "next"));
            else actions.push(this.primary("Prepare poses", async job => {
                const capture = await captureAPose(m.source.image, sizes(s.profiles.qi2)[0], job.signal, job.report,
                    creatorMannequin(m.source, s));
                await this.commit("frames", [capture], job);
                s.page = 1;
            }));
        }
        this.actions(...actions);
    }

    pose(page, entering) {
        const s = this.state, m = this.media;
        const portrait = page === 2;
        const key = stages[page], capture = portrait ? null : m.frames[0];
        const label = portrait ? "Portrait" : "Full body";
        this.$("#pose-panel").classList.toggle("portrait", portrait);
        const stage = this.$("#pose-frame img"), frameSize = this.$("#frame-size");
        const frameLabel = this.$("#frame-label");
        frameLabel.textContent = label;
        frameLabel.insertAdjacentHTML("afterbegin", icon(icons[page]));
        const size = element("span");
        const controls = this.$("#pose-switch");
        let showingResult = !!m[key];
        const show = () => {
            const item = showingResult ? m[key] : capture;
            stage.hidden = !item;
            if (item) stage.src = item.image;
            else stage.removeAttribute("src");
            stage.alt = item ? label + (showingResult ? " result" : " pose guide") : "";
            frameSize.textContent = showingResult ? item.width + " × " + item.height + " px" : size.textContent;
        };
        if (portrait) {
            controls.replaceChildren(element("strong", "", "Result"));
            show();
        } else {
            const guide = button("Pose guide", () => select(false), icons[page]);
            const result = button("Result", () => select(true), "image");
            result.disabled = !m[key];
            const select = generated => {
                showingResult = generated;
                guide.setAttribute("aria-pressed", String(!generated));
                result.setAttribute("aria-pressed", String(generated));
                show();
            };
            controls.replaceChildren(guide, result);
            select(showingResult);
        }

        this.heading("Generation", "", "sliders");
        const wrap = element("div", "wrap pose-layout");
        const dimensions = element("div", "pose-dimensions");
        const format = element("div");
        format.append(element("strong", "", label), element("small", "", portrait ? "1 : 1" : "9 : 16"));
        dimensions.append(format, size);
        const updateSize = () => {
            const { width, height } = sizes(s.profiles.qi2)[page - 1];
            size.textContent = width + " × " + height + " px";
            if (!showingResult) frameSize.textContent = size.textContent;
        };
        const reset = button("", () => {
            Object.assign(s.profiles.qi2, this.data.profiles.qi2, { seed: 0, seed_mode: "randomize" });
            this.sync();
            settings();
        }, "reset", "plain");
        reset.title = reset.ariaLabel = "Reset settings";
        const settings = () => {
            wrap.replaceChildren();
            this.settings(wrap, "qi2", updateSize);
            wrap.querySelector(".vnccs-creator-resolution-field").after(dimensions);
            updateSize();
        };
        this.$("#heading .meta").replaceWith(reset);
        this.content.append(wrap);
        settings();
        const creator = !portrait && creatorMannequin(m.source, s);
        if (creator && capture.creatorSignature !== creator.signature) {
            const refresh = async job => {
                const frames = [await captureAPose(m.source.image, sizes(s.profiles.qi2)[0], job.signal, job.report, creator)];
                const id = await storePixels(frames, job.signal);
                job.signal.throwIfAborted();
                m.frames = frames;
                s.refs.frames = id;
            };
            if (entering) void this.perform(refresh);
            else this.actions(this.primary("Prepare poses", refresh));
            return;
        }
        const generate = async job => {
            const profile = this.generationProfile("qi2");
            const output = sizes(profile)[page - 1];
            const input = { size: output, reference: m.source.image, capture };
            if (capture && (capture.width !== output.width || capture.height !== output.height)) {
                const image = fitImage(await uc.loadImage(capture.image), output.width, output.height).toDataURL();
                input.capture = { ...capture, ...output, image };
            }
            const result = await draw(this.data, "qi2", profile, portrait ? portraitPrompt : null, job, input);
            await this.commit(key, result, job);
        };
        const target = portrait ? "portrait" : "A-pose";
        if (m[key]) {
            this.actions(
                button("Regenerate " + target, () => this.perform(generate), "redo"),
                button(portrait ? "Head layers" : "Portrait", () => this.go(page + 1), "next", "primary")
            );
        } else this.actions(this.primary("Generate " + target, generate, "spark"));
    }


    inputs(page) {
        const m = this.media;
        if (page === 5) {
            // Refine only the portrait base, in its own pixel coordinates. The other
            // portrait layers have already been successfully separated.
            const base = m.head.find(p => p.name === faceBase);
            return m.body.map((part, index) => ({ ...(part.role === "head" ? base : part), index }))
                .filter(p => p.role === "part");
        }
        return [{ ...(page === 3 ? m.portrait : m.full), index: 0, name: page === 3 ? "Portrait" : "Full body" }];
    }

    mingSettings(wrap, key) {
        const models = this.state.mingModels;
        this.mingCards = new AbortController();
        const { signal } = this.mingCards;
        const cls = "vnccs-creator-model-card";
        const list = element("div", cls + "-list ming-models" + (this.tools ? "" : " fallback"));
        const picker = element("div", "vnccs-creator-model-picker");
        picker.dataset.mode = picker.dataset.sakuraFocusGroup = "ming";
        const menu = element("div", "vnccs-creator-model-picker-menu");
        menu.dataset.sakuraScroll = "model-picker-ming";
        const group = element("div", "vnccs-creator-model-picker-group");
        group.append(element("div", "vnccs-creator-model-picker-group-title", "VNCCS Models"));
        menu.append(group);
        picker.append(menu);
        list.append(picker);
        wrap.append(list);
        this.creatorUI = this.tools?.createSakuraInteractions(list, this.node);
        const entries = new Map();
        const select = profile => {
            const changed = profile !== mingProfile(models, key);
            models[key] = profile;
            if (changed) {
                this.go(this.state.page, true, this.parentIndex);
                return;
            }
            picker.classList.remove("is-open");
            const head = entries.get(profile).head;
            head.ariaExpanded = "false";
            head.focus({ preventScroll: true });
            this.sync();
        };
        for (const [profile, name] of mingModels) {
            const selected = profile === mingProfile(models, key);
            let checked = false;
            function makeCard(head) {
                const card = element("div", cls);
                card.classList.toggle("is-picker-head", head);
                card.classList.toggle("is-selected", head || selected);
                card.dataset.focusKey = "ming-" + profile + (head ? "-head" : "-option");
                card.role = "button";
                card.tabIndex = 0;
                card.ariaLabel = name;
                if (head) {
                    card.dataset.sakuraFocusDefault = "true";
                    card.ariaExpanded = "false";
                    card.onclick = () => { card.ariaExpanded = String(picker.classList.toggle("is-open")); };
                } else {
                    card.ariaPressed = String(selected);
                    card.onclick = () => select(profile);
                }
                card.onkeydown = event => {
                    if (event.target !== card || !["Enter", " "].includes(event.key)) return;
                    event.preventDefault();
                    if (!event.repeat) card.click();
                };
                const top = element("div", cls + "-top");
                const badge = element("span", cls + "-badge");
                const status = element("div", cls + "-status", "Checking…");
                status.role = "status";
                top.append(badge, element("div", cls + "-name", name), status);
                const desc = element("div", cls + "-desc");
                const actions = element("div", cls + "-actions");
                const download = button("Download", () => refresh(checked), null, cls + "-download");
                actions.hidden = true;
                actions.append(download);
                card.append(top, desc, actions);
                return { card, badge, status, desc, actions, download };
            }
            const head = makeCard(true), option = makeCard(false);
            const cards = [head, option];
            if (selected) picker.prepend(head.card);
            group.append(option.card);
            const show = (text, kind) => {
                for (const { badge, status } of cards) {
                    badge.className = cls + "-badge " + kind;
                    status.className = cls + "-status " + kind;
                    status.textContent = text;
                }
            };
            function update({ model, missing, active, failed }, install) {
                checked = true;
                const variant = (profile || model.variant === "int8_convrot") ? "INT8 ConvRot" : model.variant.toUpperCase();
                const size = missing.reduce((total, a) => total + (a.size_gb || 0), 0);
                let description = variant + (model.size_gb ? " · " + model.size_gb + " GB" : "");
                if (model.installed && missing.length) {
                    const files = missing.map(a => a.local_path?.includes("/vae/") ? "VAE" : "text encoder");
                    description += " · Missing " + files.join(", ");
                }
                for (const { card, desc, actions, download } of cards) {
                    card.classList.toggle("is-installed", model.installed);
                    card.classList.toggle("is-missing", !model.installed);
                    desc.textContent = failed?.message || description;
                    actions.hidden = !missing.length;
                    download.disabled = !!active || (install && !!missing.length);
                    download.textContent = "Download";
                    download.title = size ? "Download · " + size.toFixed(2) + " GB" : "Download";
                }
                if (active) show(active.status === "queued" ? "Queued" : "Downloading " + Math.floor(active.progress || 0) + "%", "progress");
                else if (install && missing.length) show("Queued", "progress");
                else if (failed) show("Error", "missing");
                else if (model.installed) show("Installed", "ok");
                else show("Missing", "missing");
            }
            entries.set(profile, { head: head.card, update });
            async function refresh(install) {
                for (const { download } of cards) download.disabled = true;
                show(install ? "Queued" : "Checking…", "progress");
                try {
                    await ming({ signal }, profile, { install, onStatus: data => update(data, install) });
                } catch (error) {
                    if (signal.aborted) return;
                    show(install ? "Download failed" : "Check failed", "missing");
                    for (const { desc, actions, download } of cards) {
                        desc.textContent = error.message;
                        actions.hidden = download.disabled = false;
                        if (!install) download.title = download.textContent = "Retry";
                    }
                }
            }
            void refresh(false);
        }
        return data => entries.get(mingProfile(models, key)).update(data, true);
    }

    layers(page) {
        const s = this.state, key = stages[page];
        const single = page === 5 && this.parentIndex !== undefined;
        const inputs = this.inputs(page).filter(p => !single || p.index === this.parentIndex);
        const profile = mingProfile(s.mingModels, key);
        const planKey = profile || "standard";
        const saved = s.plans[key]?.[planKey];
        const plans = inputs.every(p => saved?.[p.index]) ? saved : null;
        const done = page === 5 ? this.complete() : this.media[key];
        const results = done || (single && this.media["detail_" + this.parentIndex]);
        if (results && !this.review) {
            this.board(page);
            if (single) this.scrollToParent(this.parentIndex);
            this.actions(button("Review prompts", () => this.go(page, true, this.parentIndex), "edit"),
                done && button(["Body layers", "Detail layers", "View result"][page - 3], () => this.go(page + 1), "next", "primary"));
            return;
        }
        this.heading(titles[page] + " layer plan", plans ? (this.standalone ? "Review" : "LLM proposal") : "Ming model");
        const wrap = element("div", "wrap layer-plan");
        this.content.append(wrap);
        this.mingStatus = this.mingSettings(wrap, key);
        const back = results && button("Back", () => this.go(page, false, this.parentIndex));
        const analyze = async job => {
            const proposed = await this.analyzeLayers(job, page, inputs, profile);
            // Keep reviewed edits per model. Old unversioned drafts cannot identify their template.
            if (!s.plans[key] || Object.hasOwn(s.plans[key], 0)) s.plans[key] = {};
            if (single) Object.assign(s.plans[key][planKey] ??= {}, proposed);
            else s.plans[key][planKey] = proposed;
            this.review = true;
        };
        if (!plans) {
            this.actions(back, this.primary("Analyze", analyze, "spark"));
            return;
        }
        wrap.append(element("p", "", "Review the prompts before running Ming. Guide and background layers are excluded from the PSD."));
        for (const parent of inputs) {
            const specs = plans[parent.index];
            wrap.append(element("h3", "", parent.name + " · " + specs.length + " / 16"));
            const list = element("ol", "prompts");
            for (const spec of specs) {
                const row = element("li", "prompt");
                const guide = spec.role === "head" ? " · alignment guide" : spec.role !== "part" ? " · excluded" : "";
                row.append(this.text(spec.name + guide, spec, "description", 1024));
                list.append(row);
            }
            wrap.append(list);
        }
        const confirm = this.primary("Confirm & generate",
            job => this.runSeparation(job, page, inputs, plans, profile), "spark");
        this.actions(back, button("Analyze again", () => this.perform(analyze), "spark"), confirm);
    }

    async analyzeLayers(job, page, inputs, profile) {
        const key = stages[page], wrap = this.$(".layer-plan");
        this.heading(titles[page] + " layer plan", "Visual analysis");
        wrap.replaceChildren();
        const groups = inputs.map(parent => {
            const group = element("div", "analysis-group");
            const art = element("div", "art check");
            art.append(image(parent.image));
            const status = element("p", "", "Waiting");
            const details = element("div");
            details.append(element("h3", "", parent.name), status);
            group.append(art, details);
            wrap.append(group);
            return { group, status };
        });
        const proposed = {};
        for (const [i, parent] of inputs.entries()) {
            const { group, status } = groups[i];
            group.classList.add("active");
            status.textContent = "Identifying layers…";
            if (group.offsetTop + group.offsetHeight > this.content.scrollTop + this.content.clientHeight)
                this.content.scrollTop = group.offsetTop - 16;
            const label = "Analyzing " + parent.name + " · " + (i + 1) + "/" + inputs.length;
            const data = await job.run(label, debug_id => {
                job.report(label, i / inputs.length);
                return this.requestPlan(debug_id, key, profile, parent, job.signal);
            }, false);
            proposed[parent.index] = key === "body" ? planBodyHair(data.layers, this.media.head) : data.layers;
            group.classList.remove("active");
            status.textContent = proposed[parent.index].map(layer => layer.name).join(" · ");
        }
        return proposed;
    }

    requestPlan(debug_id, stage, tachie, parent, signal) {
        const headGuide = stage === "detail" && this.media.body.some(p => p.role === "head");
        return request("flow/plan", { debug_id, stage, tachie, parent: parent.name, image: parent.image,
            head_guide: headGuide }, signal);
    }

    async runSeparation(job, page, inputs, plans, profile) {
        const onStatus = this.mingStatus;
        const s = this.state, key = stages[page];
        if (inputs.some(p => plans[p.index].some(spec => !spec.description.trim()))) throw new Error("Complete the layer descriptions.");
        let selection;
        // Keep the last complete set intact until all of its replacements are ready.
        const pending = { ...this.media };
        const refs = {};
        const empty = [];
        if (page === 5 && this.parentIndex === undefined) this.board(page, undefined, pending);
        for (const [i, parent] of inputs.entries()) {
            const label = "Separating " + parent.name + " · " + (i + 1) + "/" + inputs.length;
            job.report(label, i / inputs.length);
            const specs = plans[parent.index];
            if (key === "body") {
                for (const part of this.media.head.filter(p => p.clipped)) {
                    const name = hairSlot(part.name);
                    if (!specs.some(p => hairSlot(p.name) === name && p.role === "part"))
                        throw new Error("Portrait cuts off " + name + ". Analyze Body again or include the complete hair layer from A-pose.");
                }
            }
            const cacheKey = page === 5 ? "detail_" + parent.index : key;
            // An indivisible parent already has its final RGBA pixels. Avoid a lossy second pass.
            const intact = page === 5 && specs.length === 2 && specs[0].role === "part" &&
                !specs[0].split && specs[1].role === "background" && specs[0].name === parent.name;
            if (!intact) selection ??= await ming(job, profile, { onStatus });
            const guide = page === 5 && specs.some(p => p.role === "discard" && p.name === "Head")
                && this.media.body.find(p => p.role === "head");
            const input = guide ? await upperBody(parent, guide, uc.loadImage) : parent;
            job.signal.throwIfAborted();
            const { parts, skipped } = intact ? { parts: [parent], skipped: [] }
                : await separate(job, selection, input, specs, label, key);
            if (key === "head") {
                for (const part of parts) {
                    if (hairSlot(part.name)) checkHairMask(part, await uc.loadImage(part.image), parent);
                }
            }
            if (key === "body" && skipped.some(name => hairSlot(name) &&
                this.media.head.some(p => p.clipped && hairSlot(p.name) === hairSlot(name))))
                throw new Error("Missing full-length hair in A-pose. Review the Body hair prompt.");
            empty.push(...skipped.map(name => page === 5 ? parent.name + " / " + name : name));
            if (page === 5) {
                labelLegs(parts);
                pending[cacheKey] = parts;
                refs[cacheKey] = await storePixels(parts, job.signal);
                job.signal.throwIfAborted();
                this.board(page, parent.index, pending);
            } else {
                await this.commit(cacheKey, parts, job);
                this.board(page, parent.index);
            }
            if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
                await Promise.all(this.content.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
                job.signal.throwIfAborted();
            }
        }
        if (page === 5) {
            Object.assign(s.refs, refs);
            Object.assign(this.media, pending);
            s.hidden = [];
        }
        if (empty.length) job.notice = "Skipped empty layers · " + empty.join(", ");
        this.review = false;
    }

    tile(layer, parent, count) {
        const tile = element("div", "tile");
        const art = element("div", "art check");
        art.append(image(layer.image));
        const name = element("div", "name");
        name.append(element("span", "", layer.name));
        if (count) name.append(element("small", "", count));
        tile.title = layer.name;
        tile.append(art, name);
        const preview = () => {
            if (this.job) return;
            const box = this.view.querySelector(".composite");
            if (!box) return;
            for (const child of box.children) child.style.opacity =
                (parent ? child.dataset.group === parent : child.dataset.id === layer.id) ? "1" : "0.22";
        };
        tile.onpointerenter = preview;
        tile.onpointerleave = () => {
            for (const child of this.view.querySelectorAll(".composite img")) child.style.opacity = "1";
        };
        return tile;
    }

    layoutLayers() {
        const board = this.content.querySelector(".board.flat");
        if (!board?.clientWidth || !board.clientHeight || !board.children.length) return;
        const count = board.children.length;
        // Balance the rows while keeping previews large enough to read on narrow nodes.
        const ideal = Math.ceil(Math.sqrt(count * board.clientWidth / board.clientHeight));
        const limit = Math.max(1, Math.floor((board.clientWidth - 2 * 14 + 10) / (165 + 10)));
        const rows = Math.ceil(count / Math.min(ideal, limit));
        board.style.setProperty("--columns", Math.ceil(count / rows));
    }

    scrollToParent(index) {
        const board = this.content.querySelector(".board");
        const column = board?.children[index];
        if (column) this.content.scrollTop = Math.max(0, column.offsetTop - board.offsetTop - 14);
    }

    board(page, active, m = this.media) {
        const board = element("div", page === 5 ? "board" : "board flat");
        const previous = this.content.scrollTop;
        this.content.replaceChildren(board);
        const parents = page === 3 ? m.head : m.body;
        const composition = page === 5 && this.complete(m) ? this.composition(m) : null;
        if (composition) this.composite(composition, []);
        let total = 0;
        for (const [i, parent] of parents.entries()) {
            const column = element("div", "column");
            const top = element("div", "parent");
            const children = page !== 5 ? [] : composition?.groups[i].layers ||
                (parent.role === "head" ? portraitParts(m.head, m["detail_" + i], m.body) : m["detail_" + i]) || [];
            const guide = page === 4 && parent.role === "head";
            const tile = this.tile(parent, String(i), guide ? "Guide" : children.length);
            top.append(tile);
            column.append(top);
            board.append(column);
            total += children.length;
            children.forEach(part => column.append(this.tile(part)));
        }
        this.layoutLayers();
        this.content.scrollTop = page === 5 && active !== undefined
            ? Math.max(previous, board.children[active].offsetTop - board.offsetTop - 14) : 0;
        this.heading(page === 5 ? "Layer breakdown" : titles[page] + " layers",
            total ? parents.length + " groups · " + total + " layers" : parents.length + " layers");
        if (active !== undefined && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
            this.reveal(board, page === 5 ? active : null);
        }
    }

    reveal(board, index) {
        const tiles = index === null ? board.querySelectorAll(".parent .tile") : board.children[index].querySelectorAll(":scope > .tile");
        const start = (index === null ? this.view : board.children[index].firstChild).getBoundingClientRect();
        const scale = this.workspace.clientWidth / this.workspace.getBoundingClientRect().width;
        for (const [i, tile] of tiles.entries()) {
            const end = tile.getBoundingClientRect();
            const dx = (start.left + start.width / 2 - end.left - end.width / 2) * scale;
            const dy = (start.top + start.height / 2 - end.top - end.height / 2) * scale;
            tile.animate([{ opacity: 0, transform: "translate(" + dx + "px," + dy + "px) scale(.72)" },
                { opacity: 1, transform: "none" }], { duration: 400, delay: i * 75, easing: "ease-out", fill: "backwards" });
        }
    }

    composition(m = this.media) {
        return assemble(m.body, m.head, m.body.map((_, i) => m["detail_" + i]), m.full);
    }

    composite(composition, hidden) {
        const stack = element("div", "composite");
        const { width, height, groups } = composition;
        stack.dataset.ratio = width / height;
        groups.forEach((group, index) => {
            for (const part of group.layers) {
                const img = image(part.image);
                img.dataset.id = part.id;
                img.dataset.group = index;
                img.hidden = hidden.includes(part.id);
                Object.assign(img.style, { left: part.left / width * 100 + "%", top: part.top / height * 100 + "%",
                    width: part.width / width * 100 + "%", height: part.height / height * 100 + "%" });
                stack.prepend(img);
            }
        });
        this.view.replaceChildren(stack);
        this.layoutComposite();
    }

    layoutComposite() {
        const stack = this.view.querySelector(".composite");
        if (!stack) return;
        const ratio = Number(stack.dataset.ratio);
        const height = Math.min(this.view.clientHeight, this.view.clientWidth / ratio);
        stack.style.width = height * ratio + "px";
        stack.style.height = height + "px";
    }

    result() {
        const composition = this.composition(), s = this.state;
        const parts = composition.groups.flatMap(g => g.layers);
        this.composite(composition, s.hidden);
        const toggles = [];
        const refresh = () => {
            const hidden = new Set(s.hidden);
            this.heading("Layers", parts.filter(p => !hidden.has(p.id)).length + " of " + parts.length + " visible");
            for (const img of this.view.querySelectorAll("[data-id]")) img.hidden = hidden.has(img.dataset.id);
            for (const { eye, list, row } of toggles) {
                const on = list.some(part => !hidden.has(part.id));
                row.classList.toggle("hidden", !on);
                eye.innerHTML = icon(on ? "eye" : "off");
                eye.setAttribute("aria-pressed", String(on));
            }
        };
        const toggle = (row, list, name) => {
            const eye = button("", () => {
                const hidden = new Set(s.hidden);
                const hide = list.some(part => !hidden.has(part.id));
                for (const part of list) hide ? hidden.add(part.id) : hidden.delete(part.id);
                s.hidden = [...hidden];
                refresh(); this.sync();
            }, "eye", "plain eye");
            eye.title = "Toggle " + name;
            eye.setAttribute("aria-label", eye.title);
            row.append(eye);
            toggles.push({ row, eye, list });
        };
        for (const [i, group] of composition.groups.entries()) {
            const details = element("details"), summary = element("summary");
            summary.innerHTML = icon("chev");
            summary.append(image(this.media.body[i].image, "thumb check"), element("strong", "", group.name),
                element("small", "", group.layers.length));
            toggle(summary, group.layers, group.name);
            details.append(summary);
            for (const part of group.layers) {
                const row = element("div", "sub");
                row.append(image(part.image, "thumb check"), element("span", "", part.name));
                toggle(row, [part], part.name);
                details.append(row);
            }
            details.open = i === 0;
            this.content.append(details);
        }
        refresh();
        this.actions(button("Layer breakdown", () => this.go(5), "detail"), this.primary("Save PSD", job => this.savePsd(job), "save"));
    }

    async savePsd(job) {
        const s = this.state, composition = this.composition();
        const parts = composition.groups.flatMap(g => g.layers);
        job.report("Preparing PSD");
        const { writePsd } = await uc.loadAgPsd.call(this);
        const images = new Map();
        for (const part of parts) {
            job.signal.throwIfAborted();
            images.set(part.id, await uc.loadImage(part.image));
        }
        job.signal.throwIfAborted();
        const psd = psdDocument(composition, s.hidden, images);
        uc.downloadBlob(new Blob([writePsd(psd)], { type: "application/octet-stream" }), "VNCCS-Flow.psd");
    }
}

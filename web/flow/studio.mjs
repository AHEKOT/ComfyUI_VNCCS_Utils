import { api } from "../../../scripts/api.js";
import { enableUniCanvasGraphNavigationForwarding } from "../vnccs_unicanvas.js";
import { installCustomSelects } from "../shared/custom_select.mjs?v=20261104-scaled-menu";
import { captureFrames } from "./pose.mjs";
import { assemble, fitImage, psdDocument } from "./layers.mjs";
import { catalog, draw, modelOptions, modes, request, loadPixels, ming, newId, separate,
    sizes, sourceImage, storePixels, uc } from "./runtime.mjs";
import { layout, icon } from "./layout.mjs";

const titles = ["Character", "A-pose", "Portrait", "Head", "Body", "Details", "Result"];
const icons = ["user", "pose", "portrait", "head", "body", "detail", "layers"];
const stages = ["source", "full", "portrait", "head", "body", "detail"];
const posePrompts = [
    "Match the frontal A-pose and framing of image1. Show the full character from head to toe including all accessories.",
    "Match the head and shoulders framing of image1. Keep the entire head, hair and ornaments in frame.",
];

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
        prompts: [...posePrompts], description: "", refs: {}, plans: {}, hidden: [] };
}

function parseState(raw) {
    const state = JSON.parse(raw || "{}");
    if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid Flow state.");
    if (!Object.keys(state).length) return initialState();
    if (state.version !== 1 || !Number.isInteger(state.page) || !titles[state.page] ||
        !Object.hasOwn(modes, state.mode) || !Array.isArray(state.hidden) || !Array.isArray(state.prompts) ||
        !["refs", "plans", "profiles", "styles"].every(k => state[k] && typeof state[k] === "object" && !Array.isArray(state[k])))
        throw new Error("Cannot restore this Flow state.");
    return state;
}

export class FlowStudio {
    constructor(node, field) {
        this.node = node;
        this.field = field;
        this.container = element("div", "vnccs-flow");
        this.root = this.container.attachShadow({ mode: "open" });
        this.root.innerHTML = layout;
        this.$ = selector => this.root.querySelector(selector);
        this.content = this.$("#content");
        this.view = this.$("#view");
        this.workspace = this.$(".workspace");
        this.selects = installCustomSelects(this.workspace, { theme: "unicanvas" });
        this.galleryOffsets = {};
        enableUniCanvasGraphNavigationForwarding(this.workspace);
        this.workspace.addEventListener("keydown", event => event.stopPropagation());
        this.workspace.addEventListener("keyup", event => event.stopPropagation());
        this.installViewport();
        this.restore();
    }

    installViewport() {
        const stage = this.$("#stage"), tools = this.$(".tools");
        const output = element("output");
        let zoom = 1, x = 0, y = 0, drag;
        const update = () => {
            this.view.style.transform = "translate(" + x + "px," + y + "px) scale(" + zoom + ")";
            output.value = Math.round(zoom * 100) + "%";
        };
        this.fit = () => { zoom = 1; x = y = 0; drag = null; update(); };
        const scale = factor => { zoom = Math.min(8, Math.max(0.25, zoom * factor)); update(); };
        const tool = (name, action, key) => {
            const b = button("", action, key, "plain");
            b.title = name;
            b.setAttribute("aria-label", name);
            return b;
        };
        tools.append(tool("Zoom out", () => scale(0.8), "minus"), output, tool("Zoom in", () => scale(1.25), "plus"),
            element("i", "sep"), tool("Fit to view", this.fit, "fit"));
        stage.onwheel = event => {
            event.preventDefault(); event.stopPropagation();
            scale(Math.exp(-event.deltaY * 0.0015));
        };
        stage.onpointerdown = event => {
            if (event.button !== 0) return;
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
        this.observer = new ResizeObserver(() => this.layoutComposite());
        this.observer.observe(this.view);
        this.fit();
    }

    async restore() {
        this.cancel();
        this.loading?.abort();
        const controller = this.loading = new AbortController();
        const { signal } = controller;
        this.workspace.inert = true;
        this.info("Loading Flow…");
        try {
            const state = parseState(this.field.value);
            const media = {};
            const data = await catalog(signal);
            for (const [key, id] of Object.entries(state.refs)) {
                if (!stages.includes(key) && key !== "frames" && !/^detail_\d+$/.test(key)) throw new Error("Invalid Flow stage.");
                const item = await loadPixels(id, signal);
                const items = Array.isArray(item) ? item : [item];
                if (!items.length || items.some(part => !/^data:image\/png;base64,/.test(part?.image)))
                    throw new Error("Damaged Flow image data.");
                for (const part of items) {
                    await uc.loadImage(part.image);
                    signal.throwIfAborted();
                }
                media[key] = item;
            }
            signal.throwIfAborted();
            for (const mode of Object.keys(modes)) {
                state.profiles[mode] = { ...data.profiles[mode], seed: 0, ...state.profiles[mode] };
            }
            this.data = data;
            this.state = state;
            this.media = media;
            this.styles = {};
            this.review = false;
            if (!this.available(state.page)) throw new Error("Flow is missing a required stage.");
            this.render();
            this.workspace.inert = false;
        } catch (error) {
            if (signal.aborted) return;
            this.info("Restore failed. " + (error.message || "Invalid image."), true);
            this.workspace.inert = false;
            this.$("main").inert = this.$("nav").inert = true;
            this.actions(button("Retry", () => this.restore(), "redo"));
        }
    }

    sync() {
        if (this._disposed || this.workspace.inert) return;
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

    heading(title, meta = "") {
        const h = element("h2", "", title);
        h.insertAdjacentHTML("afterbegin", icon(icons[this.state.page]));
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
        this.content.inert = this.$("nav").inert = true;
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
        this.loading?.abort();
        this.cancel();
        this.observer.disconnect();
        this.selects.disconnect();
    }

    async commit(key, pixels, job) {
        job.report("Saving " + key.replace("_", " "));
        const id = await storePixels(pixels, job.signal);
        job.signal.throwIfAborted();
        const state = this.state;
        const chain = ["source", "frames", "full", "portrait", "head", "body"];
        const index = chain.indexOf(key);
        if (index >= 0) {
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

    go(page, review = false) {
        if (this.job || !this.available(page)) return;
        this.state.page = page;
        this.review = review;
        this.fit();
        this.render();
        this.sync();
    }

    render() {
        const s = this.state, p = s.page, m = this.media;
        this.$("main").inert = this.content.inert = this.$("nav").inert = false;
        this.$("nav").replaceChildren(...titles.map((name, i) => {
            const b = button(name, () => this.go(i), icons[i], p === i ? "on" : "");
            b.disabled = !this.available(i);
            return b;
        }));
        this.$(".avatar").hidden = !m.source;
        this.$(".avatar span").textContent = s.name;
        if (m.source) this.$("#avatar").src = m.source.image;
        const title = this.$("#title");
        title.textContent = ["Reference", "A-pose", "Portrait", "Portrait", "Full body", "Full body", "Composite"][p];
        title.insertAdjacentHTML("afterbegin", icon("eye"));
        this.view.replaceChildren();
        this.content.replaceChildren();
        this.content.scrollTop = this.content.scrollLeft = 0;
        this.$("main").classList.toggle("final", p === 6);
        this.$("#empty").hidden = !!m.source;
        const preview = [m.source, m.full || m.frames?.[0], m.portrait || m.frames?.[1], m.portrait, m.full, m.full][p];
        if (preview) this.view.append(image(preview.image));
        this.info(p >= 3 ? "Ming Image 0.2 Layer" : p ? "Pose Studio · Qwen Image 2.1" : "Character Creator");
        if (!p) this.character();
        else if (p <= 2) this.pose(p);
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

    settings(wrap, mode) {
        const profile = this.state.profiles[mode], local = this.data.local;
        const key = mode === "illustrious" ? "ckpt_name" : "diffusion_model_name";
        const options = modelOptions(this.data, mode);
        const row = element("div", "row");
        const set = (field, value) => { profile[field] = value; this.sync(); };
        const model = this.select(modes[mode], options, profile[key], value => {
            set(key, value);
            if (mode === "qi2") {
                const turbo = /qwen[-_]image[-_]2\.1[-_]turbo/i.test(value);
                set("steps", turbo ? 8 : this.data.profiles.qi2.steps);
                this.render();
            }
        });
        if (!options.has(profile[key])) model.querySelector("select").add(new Option("Unavailable · " + profile[key], profile[key], true, true));
        row.append(model);
        for (const [field, label, list] of [["sampler_name", "Sampler", local.samplers], ["scheduler", "Scheduler", local.schedulers]]) {
            row.append(this.select(label, [...new Set([profile[field], ...list])].map(s => [s,s]), profile[field], v => set(field, v)));
        }
        const numbers = element("div", "row");
        for (const [field, label, min, max, step] of [["steps", "Steps", 1, 150, 1], ["cfg", "CFG", 0, 30, 0.1],
            ["seed", "Seed", 0, Number.MAX_SAFE_INTEGER, 1], ["target_size", "Resolution (MP)", 1, 4, 0.1]]) {
            const item = element("label", "block", label), input = element("input");
            const mp = field === "target_size";
            Object.assign(input, { type: "number", min, max, step, value: mp ? (profile[field] / 1024).toFixed(1) : profile[field] });
            input.required = true;
            input.oninput = () => {
                if (input.validity.valid) set(field, mp ? Math.round(input.valueAsNumber * 1024) : input.valueAsNumber);
            };
            input.onblur = () => { if (!input.validity.valid) input.value = mp ? (profile[field] / 1024).toFixed(1) : profile[field]; };
            item.append(input); numbers.append(item);
        }
        wrap.append(row, numbers);
    }

    async styleGallery(holder, mode) {
        const s = this.state;
        const current = () => !this._disposed && s === this.state && this.content.contains(holder);
        try {
            const catalogMode = mode === "qi2" ? mode : "anima";
            const data = this.styles[catalogMode] ||= await request("character_styles?mode=" + catalogMode, undefined, this.loading.signal);
            if (!current()) return;
            const items = data.groups.flatMap(g => g.styles);
            const none = { id: "none", label: "Original", prompt: "" };
            const entries = [none, ...items.filter(i => i.id !== "none")];
            const selected = s.styles[mode]?.id || "none";
            holder.replaceChildren();
            for (const item of entries) {
                const b = button("", () => {
                    holder.querySelector(".chosen")?.classList.remove("chosen");
                    b.classList.add("chosen");
                    s.styles[mode] = { id: item.id, prompt: item.prompt };
                    this.sync();
                }, "", "tile" + (selected === item.id ? " chosen" : ""));
                const preview = item.image?.startsWith("/vnccs/character_styles/preview?");
                const img = preview ? element("img") : element("div", "art check");
                if (preview) Object.assign(img, { loading: "lazy", alt: "", draggable: false, src: api.apiURL(item.image) });
                else img.innerHTML = icon("spark");
                b.title = item.label;
                b.append(img, element("span", "name", item.label));
                holder.append(b);
            }
            const active = holder.querySelector(".chosen");
            holder.scrollLeft = this.galleryOffsets[mode] ?? (active ? active.offsetLeft - holder.firstElementChild.offsetLeft : 0);
            holder.onscroll = () => { this.galleryOffsets[mode] = holder.scrollLeft; };
            holder.onwheel = event => {
                if (holder.scrollWidth <= holder.clientWidth) return;
                event.preventDefault();
                event.stopPropagation();
                holder.scrollLeft += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            };
        } catch (error) {
            if (current()) holder.textContent = "Character Creator styles unavailable.";
        }
    }

    async choose(job, file, name) {
        job.report("Loading character");
        const data = await sourceImage(file, name);
        await this.commit("source", { image: data }, job);
        this.state.name = name;
    }

    character() {
        const s = this.state, m = this.media;
        this.heading("Character setup", "Character Creator");
        const wrap = element("div", "wrap"), row = element("div", "row");
        this.content.append(wrap);
        wrap.append(row);
        for (const name of ["VNCCS", "Upload", "Create"]) {
            const b = button(name, () => {
                s.sourceMode = name; this.sync(); this.render();
                if (name === "Upload") this.$('input[type="file"]').click();
            }, name === "Upload" ? "upload" : name === "Create" ? "spark" : "user", s.sourceMode === name ? "chosen" : "");
            row.append(b);
        }
        const file = element("input");
        file.type = "file"; file.accept = "image/png,image/jpeg,image/webp"; file.hidden = true;
        file.onchange = () => {
            const f = file.files[0];
            if (f && !this.job && this.content.contains(file)) this.perform(job => this.choose(job, f, f.name));
        };
        wrap.append(file);
        const actions = [];
        if (s.sourceMode === "VNCCS") {
            const names = this.data.characters;
            if (names.length) wrap.append(this.select("Character reference", [["", "Choose a character"], ...names.map(n => [n,n])],
                names.includes(s.name) ? s.name : "", name => { if (name) this.perform(job => this.choose(job, null, name)); }));
            else wrap.append(element("p", "", "No VNCCS characters available. Upload an image or create a character."));
        } else if (s.sourceMode === "Upload") {
            wrap.append(element("p", "", m.source ? s.name : "Choose a full-body PNG, JPEG or WebP image."));
        } else {
            const models = element("div", "row");
            models.id = "model";
            for (const [id, name] of Object.entries(modes)) models.append(button(name, () => {
                s.mode = id; this.sync(); this.render();
            }, "", s.mode === id ? "chosen" : ""));
            const gallery = element("div", "stylegrid", "Loading styles…");
            wrap.append(models, gallery);
            void this.styleGallery(gallery, s.mode);
            this.settings(wrap, s.mode);
            wrap.append(this.text("Character prompt", s, "description"));
            actions.push(this.primary("Create character", async job => {
                const prompt = s.description.trim();
                if (!prompt) throw new Error("Describe the character first.");
                const positive = [s.profiles[s.mode].aesthetics, s.styles[s.mode]?.prompt, prompt,
                    "solo, standing, full body, front view, simple white background"].filter(Boolean).join(", ");
                const result = await draw(this.data, s.mode, s.profiles[s.mode], positive, job);
                await this.commit("source", result, job);
                s.name = "New character";
            }, "spark"));
        }
        if (m.source) {
            if (m.frames) actions.push(button("A-pose", () => this.go(1), "next"));
            else actions.push(this.primary("Prepare poses", async job => {
                const captures = await captureFrames(m.source.image, sizes(s.profiles.qi2), job.signal, job.report);
                await this.commit("frames", captures, job);
                s.page = 1;
            }));
        }
        this.actions(...actions);
    }

    pose(page) {
        const s = this.state, m = this.media;
        const key = stages[page], capture = m.frames[page - 1];
        const wrap = element("div", "wrap"), samples = element("div", "row");
        this.content.append(wrap);
        this.heading(titles[page] + " framing", "Pose Studio");
        for (const src of [capture.image, m.source.image]) {
            const frame = element("div", "sample check");
            frame.append(image(src));
            samples.append(frame);
        }
        wrap.append(samples);
        this.settings(wrap, "qi2");
        wrap.append(this.text("Pose prompt", s.prompts, page - 1));
        this.actions(this.primary("Generate " + titles[page].toLowerCase(), async job => {
            const prompt = [s.prompts[page - 1], "Preserve identity, outfit, colors and hairstyle from image2. Plain white background."].join(" ");
            const output = sizes(s.profiles.qi2)[page - 1];
            const pose = capture.width === output.width && capture.height === output.height ? capture :
                { ...output, image: fitImage(await uc.loadImage(capture.image), output.width, output.height).toDataURL() };
            const result = await draw(this.data, "qi2", s.profiles.qi2, prompt, job, pose, m.source.image);
            await this.commit(key, result, job);
        }, "spark"), m[key] && button(page === 1 ? "Portrait" : "Head layers", () => this.go(page + 1), "next"));
    }


    inputs(page) {
        const m = this.media;
        if (page === 5) return m.body.map((part, index) => ({ ...part, index })).filter(p => p.role === "part");
        return [{ ...(page === 3 ? m.portrait : m.full), index: 0, name: page === 3 ? "Portrait" : "Full body" }];
    }

    layers(page) {
        const s = this.state, key = stages[page], inputs = this.inputs(page);
        const plans = s.plans[key];
        const done = page === 5 ? this.complete() : this.media[key];
        if (done && !this.review) {
            this.board(page);
            this.actions(button("Review prompts", () => this.go(page, true), "edit"),
                button(["Body layers", "Detail layers", "View result"][page - 3], () => this.go(page + 1), "next", "primary"));
            return;
        }
        this.heading(titles[page] + " layer plan", plans ? "LLM proposal" : "Visual analysis");
        const wrap = element("div", "wrap");
        this.content.append(wrap);
        const analyze = this.primary(plans ? "Analyze again" : "Analyze layers", async job => {
            const proposed = {};
            for (const [i, parent] of inputs.entries()) {
                const label = "Planning " + parent.name + " · " + (i + 1) + "/" + inputs.length;
                const data = await job.run(label, debug_id => request("flow/plan", {
                    debug_id, stage: key, parent: parent.name, image: parent.image,
                }, job.signal), false);
                proposed[parent.index] = data.layers;
            }
            s.plans[key] = proposed;
            this.review = true;
        }, "spark");
        if (!plans) {
            wrap.append(element("p", "", "Analyze the image to propose layers. You can edit the prompts before generation."));
            if (page === 5) this.board(page);
            this.actions(analyze);
            return;
        }
        wrap.append(element("p", "", "Review the prompts before running Ming. Guide and background layers are excluded from the PSD."));
        for (const parent of inputs) {
            const specs = plans[parent.index];
            wrap.append(element("h3", "", parent.name + " · " + specs.length + " / 16"));
            for (const spec of specs) {
                const row = element("div", "prompt");
                const guide = spec.role === "head" ? " · alignment guide" : spec.role !== "part" ? " · excluded" : "";
                row.append(image(parent.image), this.text(spec.name + guide, spec, "description", 1024));
                wrap.append(row);
            }
        }
        const confirm = this.primary("Confirm & generate", async job => {
            if (inputs.some(p => plans[p.index].some(spec => !spec.description.trim()))) throw new Error("Complete the layer descriptions.");
            const selection = await ming(job);
            // Keep the last complete set intact until all of its replacements are ready.
            const pending = { body: this.media.body, head: this.media.head, full: this.media.full };
            const refs = {};
            if (page === 5) this.board(page, undefined, pending);
            for (const [i, parent] of inputs.entries()) {
                const label = "Separating " + parent.name + " · " + (i + 1) + "/" + inputs.length;
                const specs = plans[parent.index];
                const cacheKey = page === 5 ? "detail_" + parent.index : key;
                const parts = await separate(job, selection, parent, specs, label);
                if (page === 5) {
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
            this.review = false;
        }, "spark");
        this.actions(done && button("Back", () => this.go(page)), analyze, confirm);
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

    board(page, active, m = this.media) {
        const board = element("div", "board");
        const previous = this.content.scrollLeft;
        this.content.replaceChildren(board);
        const parents = page === 3 ? m.head : m.body;
        const composition = page === 5 && this.complete(m) ? this.composition(m) : null;
        if (composition) this.composite(composition, []);
        let total = 0;
        for (const [i, parent] of parents.entries()) {
            const column = element("div", "column");
            const top = element("div", "parent");
            const children = page !== 5 ? [] : composition?.groups[i].layers ||
                (parent.role === "head" ? m.head : m["detail_" + i]) || [];
            const guide = page === 4 && parent.role === "head";
            const tile = this.tile(parent, String(i), guide ? "Guide" : children.length);
            top.append(tile);
            column.append(top);
            board.append(column);
            total += children.length;
            children.forEach(part => column.append(this.tile(part)));
            if (i === active) this.content.scrollLeft = Math.max(previous, column.offsetLeft - board.offsetLeft - 12);
        }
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
        this.actions(button("Layer breakdown", () => this.go(5), "detail"), this.primary("Save PSD", async job => {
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
        }, "save"));
    }
}

import { api } from "../../../scripts/api.js";
import { request } from "./runtime.mjs?v=20261212-tachie";

const traits = [
    ["race", "Race"], ["skin_color", "Skin"], ["body", "Body"], ["breast_size", "Breast size"],
    ["face", "Face"], ["hair", "Hair"], ["eyes", "Eyes"], ["additional_details", "Details"],
];
const garments = [
    ["top", "Top", "e.g. White t-shirt"], ["bottom", "Bottom", "e.g. Blue jeans"],
    ["shoes", "Shoes", "e.g. Sneakers"], ["head", "Head", "e.g. Hat"],
    ["face", "Face accessories", "e.g. Glasses"],
];

// Resolve the installed extension by its entry point. ComfyUI directory names vary by installation.
export async function creatorTools(signal) {
    const extensions = api.getExtensions ? await api.getExtensions() : await (await api.fetchApi("/extensions", { signal })).json();
    const entry = extensions.find(path => /\/vnccs_character_creator_v2\.js(?:\?|$)/.test(path));
    if (!entry) return null;
    const folder = entry.split("/").at(-2);
    if (!/^[\w.-]+$/.test(folder) || folder === "." || folder === "..") return null;
    const base = new URL("../../" + folder + "/", import.meta.url);
    const [common, presets, styles, transport, interactions] = await Promise.all([
        import(new URL("vnccs_common.js", base).href),
        import(new URL("character_presets.mjs?v=legacy-tags-1", base).href),
        import(new URL("character_styles.mjs?v=style-mix-9", base).href),
        import(new URL("vnccs_transport.js", base).href),
        import(new URL("sakura_interactions.mjs", base).href),
    ]);
    return { ...common, ...presets, ...styles, ...transport, ...interactions };
}

function make(tag, cls, text = "") {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
}

export function resolutionControl(tools, profile, set) {
    const field = make("label", "vnccs-creator-resolution-field");
    const head = make("div", "vnccs-creator-resolution-head");
    const output = make("output", "vnccs-creator-resolution-value");
    head.append(make("span", "vnccs-creator-label", "Resolution scale"), output);
    const slider = make("input", "vnccs-creator-resolution-slider");
    Object.assign(slider, { type: "range", min: tools?.RESOLUTION_SCALE_MIN_MP ?? 1,
        max: tools?.RESOLUTION_SCALE_MAX_MP ?? 4, step: tools?.RESOLUTION_SCALE_STEP_MP ?? 0.1,
        value: tools?.resolutionScaleMegapixels(profile.target_size) ?? profile.target_size / 1024 });
    slider.setAttribute("aria-label", "Resolution scale in megapixels");
    const update = () => { output.value = tools?.resolutionScaleText(profile.target_size) ?? slider.valueAsNumber.toFixed(1) + " MP"; };
    slider.oninput = () => {
        set("target_size", tools?.resolutionScaleValue(slider.value) ?? Math.round(slider.valueAsNumber * 1024));
        update();
    };
    update();
    field.append(head, slider);
    return field;
}

async function chooseTags(studio, panel, key, label, input) {
    const tools = studio.tools;
    const modern = studio.state.mode === "qi2" || ["body", "skin_color"].includes(key);
    const path = "get_tags" + (modern ? "?catalog=creator_v2" : "");
    const picker = make("section", "presets");
    const header = make("div", "row"), list = make("div", "preset-list", "Loading presets…");
    const cancel = make("button", "", "Cancel"), apply = make("button", "primary", "Apply");
    const close = () => { picker.remove(); panel.inert = false; panel.querySelector('[data-key="' + key + '"] .vnccs-creator-trait-add')?.focus(); };
    cancel.onclick = close;
    picker.onkeydown = event => { if (event.key === "Escape") close(); };
    header.append(make("h3", "", label), cancel, apply);
    apply.disabled = true;
    picker.append(header, list);
    panel.inert = true;
    panel.after(picker);
    cancel.focus();
    try {
        const catalog = studio.tags[path] ||= await request(path, undefined, studio.loading.signal);
        if (!picker.isConnected) return;
        const category = key === "body" ? "body_type" : key === "breast_size" ? key : null;
        const groups = category ? [{ header: label, items: catalog.tags[category] || [] }] : tools.presetGroups(catalog, key);
        const selected = tools.presetSelection(input.value, groups);
        list.replaceChildren();
        for (const { header, items } of groups) {
            list.append(make("h3", "", header));
            for (const item of items) {
                const option = make("button", "", item.label || item.tag);
                const paint = () => {
                    option.classList.toggle("chosen", selected.has(item));
                    option.setAttribute("aria-pressed", String(selected.has(item)));
                };
                option.onclick = () => { selected.toggle(item); paint(); };
                paint();
                list.append(option);
            }
        }
        apply.disabled = false;
        apply.onclick = () => {
            input.value = selected.value();
            input.dispatchEvent(new Event("input", { bubbles: true }));
            close();
        };
    } catch (error) { list.textContent = error.message; }
}

export function attributes(studio, clothes) {
    const info = studio.state.character, costume = studio.state.costume ||= {};
    const tools = studio.tools, ui = studio.creatorUI;
    const panel = make("div", "attributes vnccs-creator-col");
    function segmented(label, options, change) {
        const field = make("div", "vnccs-creator-field");
        const group = make("div", "vnccs-creator-segmented-field");
        group.style.setProperty("--segments", options.length);
        group.classList.toggle("is-three", options.length === 3);
        for (const [value, name] of options) {
            const button = make("button", "vnccs-creator-segmented-btn", name);
            button.value = value;
            button.onclick = () => { change(value); studio.sync(); };
            group.append(button);
        }
        field.append(make("div", "vnccs-creator-label", label), group);
        field.setValue = value => {
            for (const [index, button] of [...group.children].entries()) {
                const active = button.value === value;
                if (active) group.style.setProperty("--selected", index);
                button.classList.toggle("is-active", active);
                button.setAttribute("aria-pressed", String(active));
                if (button.value === "Transparent") {
                    button.disabled = studio.state.mode !== "qi2";
                    button.title = button.disabled ? "Native transparency requires Qwen Image 2.1" : "Native transparency";
                }
            }
        };
        return field;
    }
    const background = segmented("Background", [["Green", "Green"], ["Blue", "Blue"], ["Transparent", "Alpha"]], value => {
        info.background_color = value;
        if (value !== "Transparent") studio.state.previousBackground = value;
        background.setValue(value);
    });
    panel.updateBackground = changed => {
        if (studio.state.mode === "qi2" && (changed || !info.background_color)) info.background_color = "Transparent";
        if (studio.state.mode !== "qi2" && !["Green", "Blue"].includes(info.background_color))
            info.background_color = studio.state.previousBackground || "Green";
        background.setValue(info.background_color);
    };
    const gender = segmented("Gender", [["male", "Male"], ["female", "Female"]], setSex);
    function setSex(sex) {
        info.sex = sex;
        gender.setValue(sex);
        panel.querySelector('[data-key="breast_size"]').inert = sex !== "female";
    }
    const framing = make("div", "vnccs-creator-field vnccs-creator-framing-field");
    const options = [{ label: "Cowboy shot", value: "cowboy_shot" }, { label: "Full body", value: "Full_body" }];
    const setFraming = value => { info.framing = value; studio.sync(); };
    info.framing ||= "Full_body";
    if (tools) {
        const select = tools.createSakuraSelect(ui, "flow-framing-" + studio.node.id, options,
            info.framing, setFraming, "vnccs-creator-select");
        select.ariaLabel = "Framing";
        framing.append(make("div", "vnccs-creator-label", "Framing"), select);
    } else framing.append(studio.select("Framing", options.map(o => [o.value, o.label]), info.framing, setFraming));
    const age = make("div", "vnccs-creator-field"), controls = make("div", "vnccs-creator-slider-container");
    const range = make("input", "vnccs-creator-slider"), exact = make("input", "vnccs-creator-slider-val");
    for (const [input, type] of [[range, "range"], [exact, "number"]]) {
        Object.assign(input, { type, min: 1, max: 100, step: 1, value: info.age, required: true });
        input.setAttribute("aria-label", "Age");
        input.oninput = () => {
            if (!input.validity.valid) return;
            info.age = input.valueAsNumber;
            (input === range ? exact : range).value = info.age;
            studio.sync();
        };
        input.onblur = () => { input.value = info.age; };
        controls.append(input);
    }
    age.append(make("div", "vnccs-creator-label", "Age"), controls);
    const row = make("div", "vnccs-creator-framing-age-row");
    row.append(framing, age);
    const list = make("div", "vnccs-creator-trait-list");
    panel.append(make("div", "vnccs-creator-section-title", "Attributes"));
    if (tools) {
        const wizard = make("button", "vnccs-creator-btn vnccs-creator-btn-primary vnccs-creator-character-wizard-btn", "Character wizard");
        wizard.onclick = () => openWizard(studio, panel);
        panel.append(wizard);
    }
    panel.append(background, gender, row, make("div", "style-picker"), list);
    const fields = [];
    for (const [key, label] of traits) {
        let field, input;
        if (tools) {
            const control = tools.createTraitInput({ prefix: "vnccs-creator", key, label, target: info, removable: true,
                motion: ui._playMotion, save: () => studio.sync(), choose: input => chooseTags(studio, panel, key, label, input) });
            field = control.element;
            field._vnccsWizardRevealTarget = control.display;
            input = control.input;
        } else {
            field = make("label", "vnccs-creator-trait-row", label);
            input = make("input", "");
            input.value = info[key] || "";
            input.oninput = () => { info[key] = input.value; studio.sync(); };
            field.append(input);
        }
        input.maxLength = 2048;
        field.dataset.key = key;
        fields.push({ field, key, input, target: info });
        list.append(field);
    }
    setSex(info.sex);
    clothes.append(make("div", "vnccs-creator-section-title", "Clothes Designer"));
    for (const [key, label, placeholder] of garments) {
        const field = make("label", "vnccs-clothes-field vnccs-creator-field");
        const input = make("textarea", "vnccs-clothes-textarea vnccs-creator-textarea");
        Object.assign(input, { placeholder, value: costume[key] || "", rows: 1, maxLength: 2048 });
        input.dataset.focusKey = "costume-" + key;
        input.oninput = () => { costume[key] = input.value; studio.sync(); };
        field.append(make("span", "vnccs-clothes-label vnccs-creator-label", label), input);
        field._vnccsWizardRevealTarget = input;
        fields.push({ field, key, input, target: costume });
        clothes.append(field);
    }
    if (tools) panel.applyWizard = (body, outfit) => {
        panel.scrollTop = 0;
        return tools.animateWizardRows(fields.map(f => f.field), () => {
            if (body.sex) setSex(/^m/i.test(body.sex) ? "male" : "female");
            if (body.age != null) range.value = exact.value = info.age = Math.round(tools.normalizeAgeValue(body.age));
            for (const { target, input, key } of fields) {
                const value = String((target === info ? body : outfit)[key] || "").slice(0, input.maxLength);
                target[key] = value;
                if (input.setValue) input.setValue(value);
                else input.value = value;
            }
            studio.sync();
        });
    };
    return panel;
}

function openWizard(studio, panel) {
    const { tools, node } = studio;
    // The shared dialog manages focus in the document. Project it into the widget's shadow root.
    tools.injectStyles(`.vnccs-flow {
        ${tools.SAKURA_THEME_CSS}
        ${tools.SAKURA_CREATOR_CONTROL_CSS}
        textarea { width:100%; box-sizing:border-box; resize:vertical }
        .wizard-error { color:var(--error) }
        .wizard-progress div:nth-child(2) { height:3px; background:var(--accent) }
    }`, "vnccs-flow-wizard");
    const input = make("textarea", "vnccs-common-creator-textarea");
    input.placeholder = "Describe the character and outfit together…";
    input.rows = 6;
    const error = make("div", "wizard-error");
    error.setAttribute("role", "alert");
    const dialog = tools.showModal(studio.container, "Character & clothes wizard", () => {
        const content = make("div", "flow-wizard-content");
        content.append(input, error);
        return content;
    }, [{ text: "Cancel" }, {
        text: "Fill fields", class: "primary",
        action: async (overlay, btn) => {
            const description = input.value.trim();
            if (!description) { input.focus(); return true; }
            const current = () => overlay.isConnected && !overlay.inert && panel.isConnected &&
                studio.wizard === overlay && !studio._disposed && !studio.loading.signal.aborted;
            error.textContent = "";
            input.readOnly = true;
            try {
                btn.innerText = "Checking model…";
                studio.ensureWizard ||= tools.createQwenVLModelLoader(node, () => {
                    const box = make("div", "wizard-progress"), statusEl = make("div", ""), barEl = make("div", ""), pctEl = make("span", "");
                    box.append(statusEl, barEl, pctEl);
                    studio.wizard?.querySelector(".flow-wizard-content")?.append(box);
                    return { overlay: box, statusEl, barEl, pctEl, completedMessage: "Model ready" };
                });
                if (!await studio.ensureWizard() || !current()) return true;
                const results = [];
                for (const [route, label] of [["character", "Character"], ["clothes", "Clothes"]]) {
                    const stage = text => { btn.innerText = label + " · " + text; };
                    stage("Thinking…");
                    const response = await tools.requestWizard(node, "/vnccs/" + route + "_wizard", { description }, current, stage);
                    const data = await response.json();
                    if (!current()) return false;
                    if (!response.ok || data.error) throw new Error(data.message || data.error || "Wizard failed");
                    results.push(data);
                }
                panel.applyWizard(...results);
                return false;
            } catch (e) {
                if (current()) error.textContent = e.message;
                return true;
            } finally {
                btn.innerText = "Fill fields";
                input.readOnly = false;
            }
        },
    }]);
    studio.wizard = dialog.overlay;
    dialog.overlay.classList.add("vnccs-common-creator-container");
    dialog.overlay.slot = "wizard";
    dialog.overlay.addEventListener("keydown", e => e.stopPropagation());
    dialog.overlay.addEventListener("keyup", e => e.stopPropagation());
}

export async function mountStyles(studio, holder) {
    const s = studio.state, mode = s.mode, tools = studio.tools;
    const name = mode === "qi2" ? mode : "anima";
    const path = "character_styles?mode=" + name;
    const info = s.styles[mode] ||= { style: "none" };
    if (!info.style) Object.assign(info, { style: info.id || "none", style_prompt: info.prompt || "" });
    try {
        const catalog = studio.styles[name] ||= await request(path, undefined, studio.loading.signal);
        if (!holder.isConnected || studio._disposed || studio.state !== s) return;
        if (!tools) {
            const styles = catalog.groups.flatMap(g => g.styles);
            holder.replaceChildren(studio.select("Style", [["none", "None"], ...styles.map(i => [i.id, i.label])],
                info.style, id => {
                    info.style = id; info.style_prompt = styles.find(i => i.id === id)?.prompt || "";
                    studio.sync();
                }));
            return;
        }
        const picker = tools.createStylePicker({
            host: studio.workspace, catalog, getInfo: () => info, save: () => studio.sync(),
            fetchApi: tools.vnccsApi.fetchApi, imageURL: tools.mediaURL, allowNone: () => true,
            catalogURL: () => "/vnccs/" + path, cleanup: fn => { studio.releasePicker = fn; },
        });
        holder.replaceChildren(picker.root);
    } catch (error) { holder.textContent = "Styles unavailable · " + error.message; }
}

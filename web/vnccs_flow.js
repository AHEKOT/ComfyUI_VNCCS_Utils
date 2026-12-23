import { app } from "../../scripts/app.js";
import { FlowStudio } from "./flow/studio.mjs?v=20261212-pose-panels";
import { registerFlowSidebar } from "./flow/standalone.mjs?v=20261212-pose-panels";

const minimum = [1020, 900];
const sidebarId = "VNCCS.Flow.StandaloneSidebar";
let removeSidebar;

function syncSidebar(enabled) {
    if (enabled) {
        removeSidebar ??= registerFlowSidebar(app.extensionManager, FlowStudio);
    } else {
        removeSidebar?.();
        removeSidebar = null;
    }
}

app.registerExtension({
    name: "VNCCS.Flow",
    settings: [{
        id: sidebarId,
        category: ["VNCCS", "Flow", "Standalone sidebar"],
        name: "Show the standalone Flow sidebar tab",
        tooltip: "Open Flow from the ComfyUI sidebar without adding a node.",
        type: "boolean",
        defaultValue: true,
        onChange: syncSidebar,
    }],
    setup() {
        const enabled = app.extensionManager?.setting?.get?.(sidebarId)
            ?? app.ui?.settings?.getSettingValue?.(sidebarId, true);
        syncSidebar(enabled !== false);
    },
    beforeRegisterNodeDef(type, data) {
        if (data.name !== "VNCCS_Flow") return;
        const proto = type.prototype;
        const created = proto.onNodeCreated, configured = proto.onConfigure;
        const removed = proto.onRemoved, resize = proto.onResize;
        proto.onNodeCreated = function () {
            const result = created?.apply(this, arguments);
            const field = this.widgets.find(w => w.name === "flow_state");
            field.type = "hidden";
            field.hidden = true;
            field.computeSize = () => [0, -4];
            if (field.element) field.element.style.display = "none";
            this.flowStudio = new FlowStudio(this, field);
            const widget = this.addDOMWidget("flow_ui", "ui", this.flowStudio.container, {
                serialize: false, hideOnZoom: false, getMinHeight: () => minimum[1] - 64,
            });
            Object.defineProperty(widget, "width", { configurable: true, get: () => this.size?.[0], set() {} });
            this.setSize([1440, 960]);
            return result;
        };
        proto.onResize = function (size) {
            if (size) minimum.forEach((v, i) => { size[i] = Math.max(size[i], v); });
            return resize?.apply(this, arguments);
        };
        proto.onConfigure = function () {
            const result = configured?.apply(this, arguments);
            if (minimum.some((v, i) => this.size[i] < v)) this.setSize(minimum.map((v, i) => Math.max(this.size[i], v)));
            void this.flowStudio?.restore();
            return result;
        };
        proto.onRemoved = function () {
            this.flowStudio?.dispose();
            return removed?.apply(this, arguments);
        };
    },
});

import { standaloneWorkspace } from "../unicanvas/modes.mjs?v=1797092400000";
import { STANDALONE_TOKENS, standaloneSelectStyles } from "../unicanvas/standalone_theme.mjs?v=1797092400000";
import { attachVnccsMcp } from "../shared/mcp.mjs";
import { flowCommand } from "./mcp.mjs?v=20261212-sidebar";
import { theme } from "./standalone_theme.mjs?v=20261212-sidebar";

const tabId = "vnccs-flow-standalone";
const iconClass = "vnccs-flow-sidebar-icon";
const bodyClass = "vnccs-flow-standalone-mode";

function createEditor(FlowStudio) {
    // Flow state contains references to the existing server pixel cache.
    const field = { value: "{}" };
    let storageFailed = false;
    try { field.value = localStorage.getItem(tabId) || "{}"; }
    catch { storageFailed = true; }
    const studio = new FlowStudio({ flowStandalone: true }, field);
    studio.container.classList.add("vnccs-flow-standalone");
    const styles = document.createElement("style");
    styles.textContent = `:host { ${STANDALONE_TOKENS} }${theme}`;
    studio.root.append(styles);
    const menu = document.createElement("style");
    menu.textContent = `body.${bodyClass} .vnccs-custom-select-menu { ${STANDALONE_TOKENS} }
        ${standaloneSelectStyles("body." + bodyClass)}`;
    studio.container.append(menu);

    const status = document.createElement("output");
    status.className = "activity";
    studio.$("header").append(status);
    const show = text => {
        status.textContent = status.title = storageFailed ? "Local save unavailable" : text;
    };
    show("");
    studio.node.setDirtyCanvas = () => {
        try { localStorage.setItem(tabId, field.value); }
        catch { storageFailed = true; show(""); }
    };
    studio.activity = show;
    return studio;
}

async function runCommand(studio, tool, args) {
    const action = args.action;
    const stage = args.stage ? " · " + args.stage : "";
    // Polling should not replace the operation the user is watching.
    if (action !== "inspect" || !studio.job) studio.activity("MCP · " + action + stage);
    try {
        const response = await flowCommand(studio, tool, args);
        if (action === "preview" && studio.container.isConnected && response.revision === studio._mcpRevision) {
            studio.showPreview(response.image, args);
        }
        return response;
    } catch (error) {
        studio.activity("MCP · " + error.message);
        throw error;
    }
}

export function registerFlowSidebar(manager, FlowStudio) {
    if (!manager?.registerSidebarTab) return;
    let studio;
    const workspace = standaloneWorkspace(tabId, iconClass, active => {
        document.body.classList.toggle(bodyClass, active);
        if (active) {
            studio.detachMcp = attachVnccsMcp(studio, "flow", runCommand);
        } else {
            studio.detachMcp?.();
            studio.detachMcp = null;
        }
    });
    manager.registerSidebarTab({
        id: tabId, title: "VNCCS Flow", tooltip: "VNCCS Flow",
        icon: "pi pi-sitemap " + iconClass, type: "custom",
        render(container) {
            studio ??= createEditor(FlowStudio);
            workspace.mount(container, studio);
        },
        destroy() {
            workspace.unmount();
            studio?.dispose();
            studio = null;
        },
    });
}

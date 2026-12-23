import { standaloneWorkspace } from "../unicanvas/modes.mjs?v=1797092400000";
import { STANDALONE_TOKENS, standaloneSelectStyles } from "../unicanvas/standalone_theme.mjs?v=1797092400000";
import { attachVnccsMcp } from "../shared/mcp.mjs";
import { flowCommand } from "./mcp.mjs?v=20261212-pose-panels";
import { theme } from "./standalone_theme.mjs?v=20261212-pose-panels";

const tabId = "vnccs-flow-standalone";
const iconClass = "vnccs-flow-sidebar-icon";
const bodyClass = "vnccs-flow-standalone-mode";

const butterfly = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" fill="none"><defs><g id="wing" fill="black"><path d="M18.9 19Q14 7 1 4Q1 22 18.9 22Z"/><path d="M18.9 24Q6 20 4 30L12 28 11 36Q17 34 18.9 24Z"/></g></defs><use href="#wing"/><use href="#wing" transform="translate(40 0) scale(-1 1)"/><path d="M15 5 Q20 9 20 17 Q20 9 25 5" stroke="black" stroke-width="1.4"/></svg>`;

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
    const icon = document.createElement("style");
    icon.textContent = `.${iconClass}::before {
        content:""; display:block; width:1.15em; height:1.15em; background:currentColor;
        mask:url("data:image/svg+xml,${encodeURIComponent(butterfly)}") center/contain no-repeat;
    }`;
    document.head.append(icon);
    const destroy = () => {
        workspace.unmount();
        studio?.dispose();
        studio?.container.remove();
        studio = null;
    };
    manager.registerSidebarTab({
        id: tabId, title: "Flow", tooltip: "Flow",
        icon: iconClass, type: "custom",
        render(container) {
            studio ??= createEditor(FlowStudio);
            workspace.mount(container, studio);
        },
        destroy,
    });
    return () => {
        destroy();
        manager.unregisterSidebarTab?.(tabId);
        icon.remove();
    };
}

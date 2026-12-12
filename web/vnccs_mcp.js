import { app } from "../../scripts/app.js";
import { installCustomSelects } from "./shared/custom_select.mjs?v=20261104-scaled-menu";
import { MCP_ROOT, setVnccsMcpEnabled } from "./shared/mcp.mjs";

const ROUTE = MCP_ROOT + "/settings";

async function mcpSettingsRequest(action) {
  const response = await fetch(ROUTE, {
    cache: "no-store",
    ...(action ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) } : {}),
  });
  if (!response.ok) throw new Error((await response.text()) || "Could not load MCP settings.");
  return response.json();
}

export function formatMcpConnection(connection, format) {
  if (format === "json") {
    const config = connection.url ? { type: "http", ...connection } : connection;
    return JSON.stringify({ mcpServers: { vnccs: config } }, null, 2);
  }
  const quote = JSON.stringify;
  if (connection.url) return [
    "[mcp_servers.vnccs]",
    "url = " + quote(connection.url),
    "",
    "[mcp_servers.vnccs.http_headers]",
    ...Object.entries(connection.headers).map(([name, value]) => quote(name) + " = " + quote(value)),
  ].join("\n");
  return [
    "[mcp_servers.vnccs]",
    "command = " + quote(connection.command),
    "args = " + quote(connection.args),
  ].join("\n");
}

function settingsButton(text) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.style.cssText = "padding:6px 14px; border-radius:8px;";
  return button;
}

function buildMcpSettings() {
  const panel = document.createElement("div");
  panel.style.cssText = "display:grid; gap:8px; min-width:0; width:min(30rem, 100%);";
  const toolbar = document.createElement("div");
  toolbar.style.cssText = "display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; justify-content:flex-end;";
  const label = document.createElement("label");
  label.style.cssText = "display:inline-flex; align-items:center; gap:6px;";
  const enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.setAttribute("aria-label", "Enable VNCCS MCP server");
  label.append(enabled, document.createTextNode("Enable"));
  const open = settingsButton("Connection config…");
  open.setAttribute("aria-expanded", "false");
  const summary = document.createElement("div");
  summary.style.cssText = "text-align:right; font-size:.875em; overflow-wrap:anywhere;";
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  message.textContent = "Loading MCP settings…";
  const endpoint = document.createElement("span");
  summary.append(endpoint, message);
  toolbar.append(label, open);
  panel.append(toolbar, summary);

  const details = document.createElement("div");
  details.hidden = true;
  const options = toolbar.cloneNode(false);
  const formatLabel = document.createElement("label");
  formatLabel.style.cssText = "display:inline-flex; align-items:center; gap:6px;";
  const format = document.createElement("select");
  for (const [value, text] of [["toml", "Codex (TOML)"], ["json", "MCP JSON"]]) {
    format.add(new Option(text, value));
  }
  formatLabel.append(document.createTextNode("Client format"), format);
  const copy = settingsButton("Copy configuration");
  const output = document.createElement("textarea");
  output.readOnly = true;
  output.rows = 8;
  output.spellcheck = false;
  output.setAttribute("aria-label", "MCP client configuration");
  output.style.cssText = "box-sizing:border-box; width:100%; min-width:0; margin-top:8px; padding:8px; font-family:monospace; resize:vertical;";
  options.append(formatLabel, copy);
  details.append(options, output);
  panel.append(details);

  let state = null;
  let connection = null;
  let loading = false;

  const paint = () => {
    if (!loading) enabled.checked = state?.enabled === true;
    enabled.disabled = loading || !state;
    open.disabled = loading || !state?.enabled;
    panel.setAttribute("aria-busy", String(loading));
    endpoint.textContent = state ? state.url : "";
    message.style.marginInlineStart = state && message.textContent ? "8px" : "";
  };
  const close = () => {
    details.hidden = true;
    output.value = "";
    connection = null;
    open.setAttribute("aria-expanded", "false");
    open.textContent = "Connection config…";
  };
  const run = async (task) => {
    loading = true;
    paint();
    try {
      await task();
      message.textContent = "";
    } catch (error) {
      message.textContent = error.message || String(error);
    } finally {
      loading = false;
      paint();
    }
  };
  enabled.addEventListener("change", () => {
    const value = enabled.checked;
    void run(async () => {
      state = await mcpSettingsRequest({ action: "set_enabled", enabled: value });
      setVnccsMcpEnabled(state.enabled);
      if (!state.enabled) close();
    });
  });
  open.addEventListener("click", () => {
    if (!details.hidden) {
      close();
      message.textContent = "";
      paint();
      return;
    }
    void run(async () => {
      connection = await mcpSettingsRequest({ action: "connection" });
      output.value = formatMcpConnection(connection, format.value);
      details.hidden = false;
      open.setAttribute("aria-expanded", "true");
      open.textContent = "Hide configuration";
    });
  });
  format.addEventListener("change", () => {
    if (!connection) return;
    output.value = formatMcpConnection(connection, format.value);
    message.textContent = "";
    paint();
  });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(output.value);
      message.textContent = "Configuration copied.";
    } catch {
      output.focus();
      output.select();
      message.textContent = document.execCommand?.("copy") ? "Configuration copied." : "Copy the selected configuration.";
    }
    paint();
  });
  void run(async () => { state = await mcpSettingsRequest(); });
  installCustomSelects(panel);
  return panel;
}

export const vnccsMcpSetting = {
  id: "VNCCS.MCP.Connection",
  category: ["VNCCS", "MCP", "MCP server"],
  name: "VNCCS MCP server",
  tooltip: "Connect an agent to open VNCCS editors, then copy the configuration into your MCP client.",
  type: buildMcpSettings,
  defaultValue: null,
};

app.registerExtension({
  name: "VNCCS.MCP",
  settings: [vnccsMcpSetting],
});

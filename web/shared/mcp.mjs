export const MCP_ROOT = "/vnccs/mcp";
const CONNECTION_TIMEOUT = 8000;
const HTTP_POLL_DELAY = 1000;
const widgets = new Map();
let socket, httpChannel, connecting, reconnect, handshake, heartbeat, editorEvents;
let enabled;
let httpSupported = false;
let suspended = false;
let nextWidgetId = 0;
const settingsChannel = typeof window !== "undefined" && typeof BroadcastChannel === "function"
  ? new BroadcastChannel("vnccs-mcp") : null;
settingsChannel?.addEventListener("message", event => {
  if (typeof event.data === "boolean") applyEnabled(event.data);
});

function applyEnabled(value) {
  enabled = value;
  clearTimeout(reconnect);
  if (value) resumeConnection();
  else {
    closeConnection();
    scheduleConnectionCheck(5000);
  }
}

function closeSocket() {
  const connection = socket;
  socket = null;
  clearTimeout(handshake);
  clearTimeout(heartbeat);
  connection?.close();
}

function closeConnection() {
  closeSocket();
  const channel = httpChannel;
  httpChannel = null;
  if (!channel) return;
  clearTimeout(channel.timer);
  for (const request of channel.requests) request.abort();
  if (channel.id) void postHttp({ action: "close", browser_id: channel.id }, { keepalive: true }).catch(() => {});
}

function scheduleConnectionCheck(delay = 1500) {
  clearTimeout(reconnect);
  if (!widgets.size || suspended) return;
  reconnect = setTimeout(() => {
    enabled = undefined;
    connect();
  }, delay);
}

export function setVnccsMcpEnabled(value) {
  applyEnabled(value);
  settingsChannel?.postMessage(value);
}

export function attachVnccsMcp(widget, mode, execute) {
  const id = String(++nextWidgetId);
  widgets.set(id, { widget, mode, execute });
  widget._mcpRevision = 0;
  if (!editorEvents) {
    editorEvents = new AbortController();
    const options = { signal: editorEvents.signal };
    window.addEventListener("online", resumeConnection, options);
    window.addEventListener("focus", resumeConnection, options);
    window.addEventListener("blur", () => { if (httpChannel) resumeConnection(); }, options);
    window.addEventListener("pageshow", () => {
      suspended = false;
      resumeConnection();
    }, options);
    window.addEventListener("pagehide", () => {
      suspended = true;
      clearTimeout(reconnect);
      closeConnection();
    }, options);
    document.addEventListener("visibilitychange", () => {
      if (httpChannel || document.visibilityState === "visible") resumeConnection();
    }, options);
  }
  resumeConnection();
  return () => {
    if (!widgets.delete(id) || widgets.size) return;
    editorEvents.abort();
    editorEvents = null;
    clearTimeout(reconnect);
    closeConnection();
    enabled = undefined;
    suspended = false;
  };
}

function resumeConnection() {
  if (suspended || !widgets.size) return;
  if (httpChannel) {
    clearTimeout(httpChannel.timer);
    void pollHttp(httpChannel);
    return;
  }
  if (connecting || socket) return;
  clearTimeout(reconnect);
  enabled = undefined;
  connect();
}

async function connectionRequest(path, options, requests) {
  const controller = new AbortController();
  requests?.add(controller);
  const timeout = setTimeout(() => controller.abort(), CONNECTION_TIMEOUT);
  try {
    const response = await fetch(MCP_ROOT + path, { cache: "no-store", ...options, signal: controller.signal });
    if (!response.ok) throw Object.assign(new Error(`VNCCS MCP request failed (${response.status}).`), {
      status: response.status,
    });
    return response.status === 204 ? null : await response.json();
  } finally {
    clearTimeout(timeout);
    requests?.delete(controller);
  }
}

function postHttp(message, options, requests) {
  return connectionRequest("/editor/http", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message), ...options,
  }, requests);
}

function editorSessions() {
  const foreground = document.visibilityState === "visible" && document.hasFocus();
  return [...widgets].filter(([, entry]) => !entry.widget._disposed).map(([id, { widget: w, mode }]) => ({
    id, mode, canvas_id: w.canvasId ?? null, node_id: w.node?.id ?? null,
    ready: w.container.isConnected && !w._isRestoring, foreground,
  }));
}

async function replyHttp(channel, request) {
  const reply = await executeRequest(request);
  if (httpChannel === channel) await postHttp({ action: "reply", browser_id: channel.id, reply }, {}, channel.requests);
}

async function pollHttp(channel) {
  if (httpChannel !== channel || channel.polling) return;
  channel.polling = true;
  try {
    const update = await postHttp({ action: "poll", browser_id: channel.id, sessions: editorSessions() }, {}, channel.requests);
    if (httpChannel !== channel) return;
    if (typeof update?.browser_id !== "string" || (channel.id && channel.id !== update.browser_id)) {
      throw new Error("Invalid VNCCS HTTP connection.");
    }
    channel.id = update.browser_id;
    if (update.command) void replyHttp(channel, update.command).catch(() => {});
    channel.timer = setTimeout(() => void pollHttp(channel), update.command ? 0 : HTTP_POLL_DELAY);
  } catch (error) {
    if (httpChannel !== channel) return;
    closeConnection();
    if (error?.status === 410 && channel.id) startHttpOrRetry();
    else scheduleConnectionCheck();
  } finally {
    channel.polling = false;
  }
}

function startHttpOrRetry() {
  if (httpSupported && enabled && !suspended && widgets.size) {
    httpChannel = { id: null, requests: new Set() };
    void pollHttp(httpChannel);
  } else {
    scheduleConnectionCheck();
  }
}

function connect() {
  if (connecting || socket || httpChannel || !widgets.size || enabled === false || suspended) return;
  connecting = (async () => {
    if (enabled === undefined) {
      const status = await connectionRequest("/enabled");
      if (typeof status?.enabled !== "boolean") throw new Error("Invalid VNCCS MCP status response.");
      httpSupported = status.http_editor === true;
      if (enabled === undefined) enabled = status.enabled;
    }
    if (!widgets.size || suspended) return;
    if (!enabled) {
      scheduleConnectionCheck(5000);
      return;
    }
    const url = new URL(MCP_ROOT + "/editor", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let connection;
    try { connection = socket = new WebSocket(url); } catch { startHttpOrRetry(); return; }
    const useFallback = () => {
      if (socket !== connection) return;
      closeSocket();
      startHttpOrRetry();
    };
    const ping = () => {
      if (socket !== connection) return;
      handshake = setTimeout(useFallback, CONNECTION_TIMEOUT);
      try { connection.send(JSON.stringify({ type: "ping" })); } catch { useFallback(); }
    };
    handshake = setTimeout(useFallback, CONNECTION_TIMEOUT);
    connection.addEventListener("open", () => {
      if (socket !== connection) return;
      clearTimeout(handshake);
      if (httpSupported) ping();
    }, { once: true });
    connection.addEventListener("message", async event => {
      if (socket !== connection) return;
      let request;
      try { request = JSON.parse(event.data); } catch { return; }
      if (request?.type === "pong") {
        clearTimeout(handshake);
        clearTimeout(heartbeat);
        heartbeat = setTimeout(ping, 12000);
      } else if (typeof request?.id === "string") {
        const output = await executeRequest(request);
        if (socket === connection && connection.readyState === WebSocket.OPEN) connection.send(JSON.stringify(output));
      }
    });
    connection.addEventListener("error", useFallback, { once: true });
    connection.addEventListener("close", useFallback, { once: true });
  })().catch(() => scheduleConnectionCheck()).finally(() => { connecting = null; });
}

async function executeRequest(request) {
  const output = { id: request.id };
  try {
    if (request.tool === "sessions") {
      output.result = { sessions: editorSessions() };
    } else {
      const { widget, execute } = widgets.get(request.session) ?? {};
      if (!widget || widget._disposed) throw new Error("Editor closed. List sessions again.");
      if (!widget.container.isConnected) throw new Error("Editor is temporarily detached. Try again when the session is ready.");
      output.result = await execute(widget, request.tool, request.args);
    }
  } catch (error) {
    output.error = error.message || String(error);
  }
  return output;
}

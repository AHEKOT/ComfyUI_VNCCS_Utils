import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("MCP rediscovers mounted and temporarily detached editors after status changes", async ({ page }) => {
  const origin = "http://mcp-discovery.test";
  const prefix = "/extensions/vnccs-utils/";
  const root = "/vnccs/mcp";
  let statusChecks = 0;
  let socket;
  let resolveReply;
  await page.routeWebSocket(`ws://mcp-discovery.test${root}/editor`, connection => {
    socket = connection;
    socket.onMessage(message => resolveReply(JSON.parse(message)));
  });
  await page.route(`${origin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${root}/enabled`) {
      statusChecks++;
      if (statusChecks === 1) return route.fulfill({ status: 503 });
      return route.fulfill({ json: { enabled: statusChecks >= 3 } });
    }
    if (path.startsWith(prefix)) return route.fulfill({ contentType: "text/javascript",
      body: await readFile(new URL(`../../web/${path.slice(prefix.length)}`, import.meta.url)) });
    if (path === "/scripts/app.js") return route.fulfill({ contentType: "text/javascript", body: "export const app = {};" });
    return route.fulfill({ contentType: "text/html", body: `
      <section id="editor"></section>
      <script type="module">
        import { attachUniCanvasMcp } from "${prefix}unicanvas/mcp_editor.mjs";
        delete AbortSignal.timeout;
        window.editor = document.getElementById("editor");
        window.attachEditor = () => attachUniCanvasMcp({ container: editor, node: { id: 41 } });
        window.detachEditor = attachEditor();
      </script>` });
  });
  await page.goto(origin);
  await expect.poll(() => Boolean(socket), { timeout: 8500 }).toBe(true);
  expect(statusChecks).toBe(3);

  async function discover() {
    const reply = new Promise(resolve => { resolveReply = resolve; });
    socket.send(JSON.stringify({ id: "discovery", tool: "sessions" }));
    return (await reply).result.sessions;
  }

  expect(await discover()).toEqual([expect.objectContaining({ id: "1", node_id: 41, ready: true })]);
  await page.evaluate(() => editor.remove());
  expect(await discover()).toEqual([expect.objectContaining({ id: "1", node_id: 41, ready: false })]);
  await page.evaluate(() => document.body.append(editor));
  expect(await discover()).toEqual([expect.objectContaining({ id: "1", node_id: 41, ready: true })]);

  const originalSocket = socket;
  await page.evaluate(() => {
    detachEditor();
    editor.remove();
    const RoutedWebSocket = window.WebSocket;
    window.WebSocket = class extends RoutedWebSocket {
      constructor() {
        window.WebSocket = RoutedWebSocket;
        return Object.assign(new EventTarget(), {
          readyState: RoutedWebSocket.CONNECTING,
          close() { window.stalledMcpSocketClosed = true; },
        });
      }
    };
    document.body.append(editor);
    window.detachEditor = attachEditor();
  });
  await expect.poll(() => socket !== originalSocket, { timeout: 12000 }).toBe(true);
  expect(await page.evaluate(() => window.stalledMcpSocketClosed)).toBe(true);
  expect(await discover()).toEqual([expect.objectContaining({ id: "2", node_id: 41, ready: true })]);

  await page.evaluate(async prefix => {
    const { attachVnccsMcp } = await import(prefix + "shared/mcp.mjs");
    const widget = { container: editor, node: { id: 52 } };
    window.detachFlow = attachVnccsMcp(widget, "flow", (w, tool) => ({ node: w.node.id, tool }));
  }, prefix);
  expect(await discover()).toEqual([
    expect.objectContaining({ id: "2", mode: "node" }),
    expect.objectContaining({ id: "3", mode: "flow" }),
  ]);
  const answer = new Promise(resolve => { resolveReply = resolve; });
  socket.send(JSON.stringify({ id: "flow-check", session: "3", tool: "flow", args: { action: "inspect" } }));
  expect((await answer).result).toEqual({ node: 52, tool: "flow" });
  await page.evaluate(() => detachFlow());
  expect(await discover()).toEqual([expect.objectContaining({ id: "2", mode: "node" })]);
});

test("a reopened editor responds over HTTP when its WebSocket is silent", async ({ browser }) => {
  const origin = "http://mcp-handoff.test";
  const prefix = "/extensions/vnccs-utils/";
  const root = "/vnccs/mcp";
  const first = await browser.newContext();
  const next = await browser.newContext();
  try {
    const open = async (context, canvasId) => {
      const page = await context.newPage();
      await page.route(`${origin}/**`, async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === `${root}/enabled`) return route.fulfill({ json: { enabled: true, http_editor: true } });
        if (path === `${root}/editor/http`) {
          const message = route.request().postDataJSON();
          if (message.action === "poll") {
            if (expireChannel && message.browser_id) {
              expireChannel = false;
              return route.fulfill({ status: 410 });
            }
            if (!message.browser_id) httpOpenings++;
            reported = message.sessions;
            return route.fulfill({ json: {
              browser_id: message.browser_id ?? `http-tab-${httpOpenings}`, command: message.browser_id ? null : probe,
            } });
          }
          if (message.action === "reply") reply = message.reply;
          return route.fulfill({ status: 204 });
        }
        if (path.startsWith(prefix)) return route.fulfill({ contentType: "text/javascript",
          body: await readFile(new URL(`../../web/${path.slice(prefix.length)}`, import.meta.url)) });
        if (path === "/scripts/app.js") return route.fulfill({ contentType: "text/javascript", body: "export const app = {};" });
        return route.fulfill({ contentType: "text/html", body: `<div id="editor"></div>
          <script type="module">
            import { attachUniCanvasMcp } from "${prefix}unicanvas/mcp_editor.mjs";
            attachUniCanvasMcp({ container: document.getElementById("editor"), standalone: true, canvasId: ${JSON.stringify(canvasId)} });
          </script>` });
      });
      return page;
    };

    const probe = { id: "test-discovery", tool: "sessions" };
    let reply;
    let reported;
    let httpOpenings = 0;
    let expireChannel = false;
    let socketAttempts = 0;
    const oldPage = await open(first, "previous-canvas");
    await oldPage.routeWebSocket(`ws://mcp-handoff.test${root}/editor`, connection => {
      connection.onMessage(raw => {
        if (JSON.parse(raw).type === "ping") {
          connection.send(JSON.stringify({ type: "pong" }));
          connection.send(JSON.stringify(probe));
        } else {
          reply = JSON.parse(raw);
        }
      });
    });
    await oldPage.goto(origin);
    await expect.poll(() => reply?.result.sessions[0]).toMatchObject({ canvas_id: "previous-canvas", ready: true });
    await oldPage.close();

    reply = null;
    const page = await open(next, "current-canvas");
    await page.routeWebSocket(`ws://mcp-handoff.test${root}/editor`, () => { socketAttempts++; });
    await page.goto(origin);
    await expect.poll(() => reply?.result.sessions[0], { timeout: 12000 }).toMatchObject({ canvas_id: "current-canvas", ready: true });
    expect(reported).toEqual([expect.objectContaining({ canvas_id: "current-canvas", ready: true })]);
    expireChannel = true;
    await expect.poll(() => httpOpenings).toBe(2);
    expect(socketAttempts).toBe(1);
  } finally {
    await Promise.all([first.close(), next.close()]);
  }
});

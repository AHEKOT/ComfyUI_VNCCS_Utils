import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("MCP rediscovers mounted and temporarily detached editors after status changes", async ({ page }) => {
  const origin = "http://mcp-discovery.test";
  const prefix = "/extensions/vnccs-utils/";
  const root = "/vnccs/unicanvas/mcp";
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
        window.editor = document.getElementById("editor");
        attachUniCanvasMcp({ container: editor, node: { id: 41 } });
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
});

import { test, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";

test("decomposition adds layers directly and supports Undo and MCP", async ({ page }, testInfo) => {
  const errors = [];
  const requests = [];
  const installs = [];
  const installed = new Set();
  let release;
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route("http://decompose.test/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/scripts/app.js") return route.fulfill({
      contentType: "text/javascript", body: "export const app = {registerExtension() {}, ui: {settings: {getSettingValue() {}}}};",
    });
    if (path === "/scripts/api.js") return route.fulfill({
      contentType: "text/javascript", body: "export const api = Object.assign(new EventTarget(), {fetchApi: fetch});",
    });
    const prefix = "/extensions/vnccs/";
    if (path.startsWith(prefix)) {
      const file = path.slice(prefix.length);
      let body = await readFile(new URL(`../../web/${file}`, import.meta.url));
      if (file === "vnccs_unicanvas.js") body = `${body}\nexport { UniCanvasWidget };`;
      return route.fulfill({ body, contentType: file.endsWith(".svg") ? "image/svg+xml" : "text/javascript" });
    }
    if (path.endsWith("/decompose/assets")) {
      const variants = (role, weights) => weights.map(([variant, size_gb]) => {
        const key = `${role}:${variant}`;
        return { variant, size_gb, installed: installed.has(key), status: installed.has(key) ? "installed" : "missing" };
      });
      return route.fulfill({ json: {
        max_layers: 16, missing_nodes: [],
        assets: { model: variants("model", [["int8_convrot", 6.18], ["bf16", 12.3]]),
          encoder: variants("encoder", [["w4a8", 12.8], ["int8_convrot", 19.5], ["bf16", 36.7]]),
          vae: variants("vae", [["bf16", 0.254]]) },
      } });
    }
    if (path.endsWith("/decompose/install")) {
      const selection = route.request().postDataJSON();
      installs.push(selection);
      installed.add(`model:${selection.model}`);
      installed.add(`encoder:${selection.encoder}`);
      installed.add("vae:bf16");
      return route.fulfill({ json: { queued: [] } });
    }
    if (path.endsWith("/decompose")) {
      const payload = route.request().postDataJSON();
      requests.push(payload);
      await new Promise(resolve => { release = resolve; });
      return route.fulfill({ json: {
        layers: Array.from({ length: payload.layer_count }, (_, index) => ({
          name: payload.layers?.[index].name || `Part ${index + 1}`, description: "Visible detail.",
          image: index ? opaque : transparent,
        })),
      } });
    }
    if (path.endsWith("/interrupt")) {
      release?.();
      return route.fulfill({ json: { interrupted: true } });
    }
    if (path === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html>
      <style>body { margin:0; background:#242424; } #host { width:1180px; height:780px; }</style>
      <div id="host"></div><script type="module">
      import { UniCanvasWidget } from "${prefix}vnccs_unicanvas.js";
      import { executeUniCanvasMcp } from "${prefix}unicanvas/mcp_editor.mjs";
      import { STANDALONE_STYLES } from "${prefix}unicanvas/standalone_theme.mjs";
      const style = document.createElement("style");
      style.textContent = ":root { --base-background:#1b1b1b; --interface-panel-surface:#242424; --secondary-background:#333; --secondary-background-hover:#444; --interface-panel-selected-surface:#233a4e; --interface-stroke:#515158; --base-foreground:#fff; --muted-foreground:#b4b4b4; --p-primary-color:#55b5f7; --primary-background:#1682cc; --primary-fg:white; --p-green-400:#9bd3aa; }" + STANDALONE_STYLES;
      document.head.append(style);
      const widget = new UniCanvasWidget({ id: 41, widgets: [] });
      window.widget = widget;
      document.querySelector("#host").append(widget.container);
      widget.container.style.height = "100%";
      widget.resize();
      const initialize = () => {
        if (widget._isRestoring) return requestAnimationFrame(initialize);
        const layer = widget.activeLayer;
        const ctx = layer.canvas.getContext("2d");
        ctx.fillStyle = "#e69e65";
        ctx.fillRect(512, 512, 64, 48);
        widget.invalidateLayerCaches(layer);
        widget.requestRender();
        widget._mcpRevision = 10;
        window.mcp = (tool, args) => executeUniCanvasMcp(widget, tool, args);
        window.sourceId = layer.id;
      };
      initialize();
      </script>` });
    if (path.endsWith("/presets")) return route.fulfill({ json: { presets: [] } });
    if (path.endsWith("/prompt_enhance_defaults")) return route.fulfill({ json: { prompts: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto("http://decompose.test/");
  await page.waitForFunction(() => window.sourceId);
  const transparent = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#335bc080";
    ctx.fillRect(0, 0, 8, 8);
    return canvas.toDataURL("image/png");
  });
  const opaque = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e69e65";
    ctx.fillRect(0, 0, 16, 16);
    return canvas.toDataURL("image/png");
  });
  const layerId = await page.evaluate(() => sourceId);
  const open = async () => {
    await page.locator(`[data-layer-id="${layerId}"]`).first().click({ button: "right" });
    await page.getByRole("button", { name: "Decompose into Layers…" }).click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "Decompose into Layers" });
  const slider = dialog.getByRole("slider", { name: "Number of layers" });
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const download = dialog.getByRole("button", { name: "Download & continue" });
  await expect(download).toBeEnabled();
  await expect(slider).toBeHidden();
  await dialog.getByRole("group", { name: "Diffusion model" }).getByRole("radio", { name: /BF16/ }).check();
  await dialog.getByRole("group", { name: "Text encoder" }).getByRole("radio", { name: /INT8 ConvRot/ }).check();
  const modalBeforeInstall = await dialog.boundingBox();
  await page.locator("#host").screenshot({ path: testInfo.outputPath("after-model-files.png") });
  await download.click();
  await expect(slider).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(modalBeforeInstall);
  expect(installs).toEqual([{ model: "bf16", encoder: "int8_convrot" }]);
  await cancel.click();

  const clearPreference = () => page.evaluate(() => localStorage.removeItem("vnccs.unicanvas.decompose.models"));
  await clearPreference();
  await open();
  await expect(slider).toBeVisible();
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Change model files" })).toBeHidden();
  await cancel.click();

  installed.add("encoder:w4a8");
  const unresolved = await page.evaluate(async () => {
    const { revision } = await mcp("inspect");
    return mcp("decompose_layers", { action: "start", revision, layer_id: sourceId, layer_count: 1,
      layers: [{ name: "Scarf", description: "Red silk." }] });
  });
  expect(Object.keys(unresolved.selection_required)).toEqual(["encoder"]);
  expect(unresolved.selection_required.encoder.map(asset => asset.variant)).toEqual(["w4a8", "int8_convrot"]);
  expect(requests).toHaveLength(0);

  await open();
  await expect(dialog.getByRole("group", { name: "Text encoder" }).getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("group", { name: "Diffusion model" })).toBeHidden();
  await dialog.getByRole("radio", { name: /INT8 ConvRot/ }).check();
  await dialog.getByRole("button", { name: "Continue to layers" }).click();
  await expect(slider).toBeVisible();
  await cancel.click();
  await open();
  await expect(slider).toBeVisible();
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByText("BF16 model · INT8 ConvRot encoder")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Request" })).toHaveCount(0);

  await slider.press("Home");
  await dialog.getByRole("textbox", { name: "Layer 1", exact: true }).fill("Only the scarf");
  const modalBeforeDrag = await dialog.boundingBox();
  const track = await slider.boundingBox();
  await page.mouse.move(track.x + 7, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width - 7, track.y + track.height / 2, { steps: 4 });
  await expect(dialog.getByRole("textbox", { name: "Layer 16", exact: true })).toHaveCount(1);
  expect(await dialog.boundingBox()).toEqual(modalBeforeDrag);
  expect(await dialog.getByRole("group", { name: "Layer instructions" }).evaluate(list => list.scrollHeight > list.clientHeight)).toBe(true);
  await page.mouse.up();
  await slider.press("Home");
  await slider.press("ArrowRight");
  await expect(dialog.getByRole("textbox", { name: "Layer 1", exact: true })).toHaveValue("Only the scarf");
  await expect(dialog.getByRole("textbox", { name: "Layer 3", exact: true })).toHaveCount(0);
  const geometry = [];
  for (const [width, height, standalone] of [[1180, 780, false], [420, 440, false], [820, 620, true]]) {
    await page.locator("#host").evaluate((host, [w, h]) => Object.assign(host.style, { width: `${w}px`, height: `${h}px` }), [width, height]);
    await page.evaluate(value => { widget.container.classList.toggle("vnccs-uc-standalone", value); widget.resize(); }, standalone);
    const host = await page.locator("#host").boundingBox();
    const modal = await dialog.boundingBox();
    expect(modal.x).toBeGreaterThanOrEqual(host.x);
    expect(modal.y).toBeGreaterThanOrEqual(host.y);
    expect(modal.x + modal.width).toBeLessThanOrEqual(host.x + host.width);
    expect(modal.y + modal.height).toBeLessThanOrEqual(host.y + host.height);
    const field = await dialog.getByRole("textbox", { name: "Layer 1", exact: true }).boundingBox();
    const list = await dialog.getByRole("group", { name: "Layer instructions" }).boundingBox();
    expect(field.x + field.width).toBeLessThan(list.x + list.width);
    if (standalone) expect(await slider.evaluate(el => getComputedStyle(el).outlineStyle)).toBe("none");
    geometry.push({ host, modal, standalone });
    await page.locator("#host").screenshot({ path: testInfo.outputPath(`after-${width}.png`) });
  }
  await writeFile(testInfo.outputPath("after.geometry.json"), JSON.stringify(geometry, null, 2));
  await dialog.getByRole("button", { name: "Decompose", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ layer_count: 2, instructions: ["Only the scarf", ""], model: "bf16", encoder: "int8_convrot" });
  expect(requests[0]).not.toHaveProperty("request");
  expect(await page.evaluate(() => widget.editingBlocked)).toBe(true);
  release();
  await expect(page.getByText("Decomposition complete (2 layers added)", { exact: true })).toBeVisible();
  await expect(page.locator(".vnccs-uc-staging-popover.visible")).toHaveCount(0);
  await page.locator("#host").screenshot({ path: testInfo.outputPath("after-layers-added.png") });
  expect(await page.evaluate(() => widget.layers.filter(layer => layer.type === "raster").map(layer => [layer.name, layer.visible])))
    .toEqual([["Part 1", true], ["Part 2", true], ["Base Layer", false]]);
  expect(await page.evaluate(() => widget.layers.find(layer => layer.name === "Part 1").hiresCanvas.getContext("2d").getImageData(0, 0, 1, 1).data[3]))
    .toBe(128);
  await page.evaluate(() => widget.undo());
  expect(await page.evaluate(() => [widget.layers.length, widget.activeLayer.visible, widget.stagingItems.length])).toEqual([2, true, 0]);

  const job = await page.evaluate(async () => {
    const { revision } = await mcp("preview", { target: "layer", layer_id: sourceId });
    const args = { action: "start", layer_id: sourceId, layer_count: 1, layers: [{ name: "Scarf", description: "Red silk." }] };
    await mcp("decompose_layers", { ...args, revision: revision - 1 }).then(
      () => { throw new Error("Accepted a stale preview"); },
      error => { if (!error.message.includes("revision changed")) throw error; },
    );
    return mcp("decompose_layers", { ...args, revision });
  });
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({ layer_count: 1, layers: [{ name: "Scarf", description: "Red silk." }] });
  expect(requests[1]).not.toHaveProperty("enhance_model");
  release();
  await expect.poll(() => page.evaluate(id => mcp("decompose_layers", { action: "status", job_id: id }), job.job_id))
    .toMatchObject({ stage: "complete", running: false, layer_ids: [expect.any(String)] });
  const completed = await page.evaluate(id => mcp("decompose_layers", { action: "status", job_id: id }), job.job_id);
  expect(completed.layer_ids).toEqual(await page.evaluate(() => [widget.layers.find(layer => layer.name === "Scarf").id]));

  const cancelledJob = await page.evaluate(async () => {
    const { revision } = await mcp("inspect");
    return mcp("decompose_layers", { action: "start", revision, layer_id: sourceId, layer_count: 1,
      layers: [{ name: "Scarf", description: "Red silk." }] });
  });
  await expect.poll(() => requests.length).toBe(3);
  await page.evaluate(id => mcp("decompose_layers", { action: "stop", job_id: id }), cancelledJob.job_id);
  await expect.poll(() => page.evaluate(id => mcp("decompose_layers", { action: "status", job_id: id }).then(state => state.stage), cancelledJob.job_id))
    .toBe("cancelled");
  expect(await page.evaluate(() => [widget.layers.length, widget.stagingItems.length, widget.editingBlocked])).toEqual([3, 0, false]);
  expect(errors).toEqual([]);
});

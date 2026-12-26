import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

for (const standalone of [false, true]) {
  test(`MCP reviews and prepares a pose with a reference in ${standalone ? "standalone" : "node"} mode`, async ({ page }) => {
    await exercisePose(page, standalone);
  });
}

async function exercisePose(page, standalone) {
  const prefix = "/extensions/vnccs/";
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("http://pose.test/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/scripts/app.js") return route.fulfill({ contentType: "text/javascript",
      body: "export const app = {registerExtension() {}, ui: {settings: {getSettingValue() {}}}};" });
    if (path === "/scripts/api.js") return route.fulfill({ contentType: "text/javascript",
      body: "export const api = Object.assign(new EventTarget(), {fetchApi: fetch});" });
    if (path.startsWith(prefix)) {
      const name = path.slice(prefix.length);
      let body = await readFile(new URL("../../web/" + name, import.meta.url));
      if (name === "vnccs_unicanvas.js") body = body + "\nexport { UniCanvasWidget };";
      const contentType = name.endsWith(".gz") ? "application/octet-stream" : name.endsWith(".png") ? "image/png"
        : name.endsWith(".json") ? "application/json" : "text/javascript";
      return route.fulfill({ contentType, body });
    }
    if (path === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html>
      <div id="host" style="width:1320px;height:900px"></div>
      <script type="module">
        import { UniCanvasWidget } from "${prefix}vnccs_unicanvas.js";
        import { executeUniCanvasMcp } from "${prefix}unicanvas/mcp_editor.mjs";
        const w = new UniCanvasWidget({ id: 42, widgets: [], unicanvasStandalone: ${standalone} });
        document.querySelector("#host").append(w.container);
        w.container.style.height = "100%";
        w.resize();
        window.w = w;
        window.mcp = (tool, args) => executeUniCanvasMcp(w, tool, args);
      </script>` });
    if (path.endsWith("/presets")) return route.fulfill({ json: { presets: [] } });
    if (path.endsWith("/prompt_enhance_defaults")) return route.fulfill({ json: { prompts: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto("http://pose.test/");
  await page.waitForFunction(() => window.w?.activeLayer && !window.w._isRestoring);
  const context = await page.evaluate(async () => {
    const raster = w.activeLayer;
    w.bbox = { x: -137, y: 61, width: 1313, height: 743 };
    const ctx = raster.canvas.getContext("2d");
    ctx.fillStyle = "#da693a";
    ctx.fillRect(w.bbox.x - w.origin.x, w.bbox.y - w.origin.y, 656, w.bbox.height);
    w.markLayerPixelsChanged(raster);
    const { layer_id } = await mcp("layer", { action: "add", layer_type: "pose" });
    window.pose = (action, extra = {}) => mcp("pose", { layer_id, action, ...extra });
    await pose("open");
    await pose("character", { reference: { layer_id: raster.id } });
    const { items } = await pose("emotions", { offset: 40 });
    const data = await pose("context", { geometry: true });
    return { layer_id, bounds: data.bounds, scene: data.review_views[0], reference: raster.id, bound: data.character_layer_id, revision: data.revision,
      pose_revision: data.pose_revision, head: data.joints.head.px, expression: items.find(x => x.preset === "shocked-silence") };
  });
  expect(context.bound).toBe(context.reference);
  expect(context.bounds).toEqual({ x: -137, y: 61, width: 1313, height: 743 });
  expect(context.scene).toMatchObject({ view: "scene", size: [1313, 743] });
  expect(context.expression.description).toContain("Emotion Tags:");
  const result = await page.evaluate(async ctx => {
    const editor = w.poseEditor, viewer = editor.studio.viewer;
    const before = () => JSON.stringify([w.activeLayer.pose, viewer.getPose(), viewer.history, editor.snapshotViewerCamera()]);
    const original = before();
    const picked = await pose("inspect", { picks: [ctx.head], measure: [[{ bone: "head" }, { bone: "pelvis" }]] });
    const goal = { point: { bone: "hand_r" }, delta_cm: [0, 2, -1], joints: ["upperarm_r", "lowerarm_r", "hand_r"] };
    const solve = await pose("solve", { revision: picked.revision,
      locks: { chains: ["foot_l"] }, items: [{ id: ctx.layer_id, preset: ctx.expression.preset, edit: { revision: ctx.pose_revision,
        goals: [goal], fingers: [{ tip: "index_03_r", curl: 0.2 }] } }] });
    const unchanged = before() === original;
    const image = new Image();
    image.src = solve.image;
    await image.decode();
    const surface = document.createElement("canvas");
    surface.width = image.width;
    surface.height = image.height;
    const drawing = surface.getContext("2d");
    drawing.drawImage(image, 0, 0);
    const pixel = xy => Array.from(drawing.getImageData(...xy, 1, 1).data);
    window.proposal = solve;
    return { pick: picked.picks[0], length: picked.measure[0].distance_cm, unchanged,
      sameRevision: solve.revision === picked.revision, feedback: solve.feedback, solution: solve.solution_id,
      count: solve.review_images.length, views: solve.review_views.map(item => item.view),
      head: pixel(solve.joints.head.px), corner: pixel([10, 10]) };
  }, context);
  expect(result.pick.bone).toBe("head");
  expect(result.length).toBeGreaterThan(20);
  expect(result.unchanged).toBe(true);
  expect(result.sameRevision).toBe(true);
  expect(result.head).not.toEqual(result.corner);
  expect(result.corner).toEqual([218, 105, 58, 255]);
  expect(result.head[3]).toBeGreaterThan(0);
  expect(result.feedback.frame.bounds_px[0]).toBeGreaterThan(650);
  expect(result.feedback.met, result.feedback.warnings.join(", ")).toBe(true);
  expect(result.feedback.goals[0].error_cm).toBeLessThan(0.01);
  expect(result.feedback.search.r.candidates).toBeGreaterThan(1);
  expect(result.solution).toBeTruthy();
  expect(result.views).toEqual(["before_after", "angle", "left_hand", "right_hand"]);
  expect(result.count).toBe(4);
  const saved = await page.evaluate(async () => {
    const result = await pose("prepare", { revision: proposal.revision, solution_id: proposal.solution_id });
    const status = await pose("status", { include_preview: true });
    const bound = w.activeLayer.pose.character.layerId;
    const closed = !w.poseEditSession;
    const savedCamera = w.activeLayer.pose.viewport;
    const rect = w.activeLayer.pose.rect;
    await pose("open");
    const current = await pose("context", { geometry: true });
    const request = await w.poseEditor.generation(w.activeLayer, { width: 256, height: 256 }, "Original instruction");
    return { state: result.state, closed, bound, rect, bbox: w.bbox, samePreview: status.image === proposal.image,
      head: current.joints.head.px, expectedHead: proposal.joints.head.px,
      expression: current.draft, positive: request.positive, reference: request.pose_edit.image2.slice(0, 22),
      wrist: current.joints.hand_r.cm, expected: proposal.joints.hand_r.cm,
      savedZoom: savedCamera.zoom, expectedZoom: proposal.camera.zoom };
  });
  expect(saved.state).toBe("ready");
  expect(saved.closed).toBe(true);
  expect(saved.rect).toEqual(context.bounds);
  expect(saved.bbox).toEqual(context.bounds);
  expect(saved.head).toEqual(saved.expectedHead);
  expect(saved.bound).toBe(context.reference);
  expect(saved.expression.preset).toBe(context.expression.preset);
  expect(saved.positive).toContain(context.expression.description);
  expect(saved.positive).toContain("Original instruction");
  expect(saved.reference).toBe("data:image/png;base64,");
  expect(saved.samePreview).toBe(true);
  expect(saved.wrist).toEqual(saved.expected);
  expect(saved.savedZoom).toBeCloseTo(saved.expectedZoom, 6);
  const rejected = await page.evaluate(async () => {
    const ctx = await pose("context");
    const head = w.poseEditor.studio.viewer.bones.head;
    const before = head.quaternion.clone();
    const edit = { revision: ctx.pose_revision, local: { head: [5, 8, 0] } };
    const denied = await pose("prepare", { edit, locks: { bones: ["head"] }, views: [], compare: false });
    const unchanged = head.quaternion.equals(before) && !!w.poseEditSession && denied.revision === ctx.revision;
    const preview = await pose("solve", { edit, views: [], compare: false });
    await pose("joint", { joint: "head", rotation: [1, 0, 0] });
    const error = await pose("prepare", { solution_id: preview.solution_id }).catch(e => e.message);
    return { unchanged, denied: denied.preview_only && !denied.solution_id, moved: denied.feedback.locks.moved,
      error, live: head.rotation.x * 180 / Math.PI };
  });
  expect(rejected.unchanged).toBe(true);
  expect(rejected.denied).toBe(true);
  expect(rejected.moved).toContain("head");
  expect(rejected.error).toMatch(/changed solution/);
  expect(rejected.live).toBeCloseTo(1, 6);
  if (standalone) {
    const wide = await page.evaluate(async () => {
      await pose("cancel");
      const bounds = { x: -417, y: 181, width: 4433, height: 631 };
      await mcp("view", { action: "bbox", bbox: bounds });
      const { layer_id } = await mcp("layer", { action: "add", layer_type: "pose" });
      const current = await mcp("pose", { layer_id, action: "open", geometry: true });
      const region = { x: 3690, y: 255, width: 245, height: 391 };
      const solve = await mcp("pose", { layer_id, action: "solve", edit: { revision: current.pose_revision },
        frame: { region }, compare: false, views: [] });
      const unmodified = { ...w.activeLayer.pose.rect };
      await mcp("pose", { layer_id, action: "prepare", solution_id: solve.solution_id });
      const layer = w.activeLayer, [x, y] = solve.joints.head.px;
      const canvas = w._createCanvas(...solve.image_size);
      const ctx = canvas.getContext("2d");
      w.drawRasterLayerToWorldRect(ctx, layer, w.bbox, { x: 0, y: 0, width: canvas.width, height: canvas.height });
      return { bounds, unmodified, saved: w.bbox, poseRect: layer.pose.rect, preview: solve.pose_rect,
        headX: w.bbox.x + x * w.bbox.width / canvas.width, alpha: ctx.getImageData(x, y, 1, 1).data[3] };
    });
    expect(wide.unmodified).toEqual(wide.bounds);
    expect(wide.saved).toEqual(wide.bounds);
    expect(wide.poseRect).toEqual(wide.preview);
    expect(wide.poseRect.width).toBe(wide.bounds.width);
    expect(wide.headX).toBeGreaterThan(3690);
    expect(wide.headX).toBeLessThan(3935);
    expect(wide.alpha).toBeGreaterThan(0);
  }
  expect(errors).toEqual([]);
}

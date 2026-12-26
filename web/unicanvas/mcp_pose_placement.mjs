/** A scene-based starting point for the agent. All rectangles use canvas coordinates.
 * Only the cost map is small. Never allocate a bitmap the size of the world bbox. */
export function sceneSample(editor) {
  const { host, layer } = editor, { width, height } = host.bbox;
  // Sample each axis independently so a panorama still has vertical detail.
  const size = { width: Math.min(96, width), height: Math.min(96, height) };
  const canvas = host.makeExportCanvas("image", size, { replaceLayer: layer });
  return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
}

// Prefer clear space. Alpha finds empty areas, contrast and edges distinguish detail
// on opaque backgrounds. A summed-area table lets us compare many sizes cheaply.
export function sceneRegion(scene, bbox, aspect) {
  const { width: w, height: h, data } = scene;
  const stride = w + 1, sums = new Float64Array(stride * (h + 1));
  const colors = new Map();
  let background = 0, count = 0, minAlpha = 255;
  for (let i = 0; i < data.length; i += 4) {
    minAlpha = Math.min(minAlpha, data[i + 3]);
    const key = (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);
    const n = (colors.get(key) || 0) + 1;
    colors.set(key, n);
    if (n > count) { background = i; count = n; }
  }
  const difference = (i, j) => Math.max(...[0, 1, 2].map(k => Math.abs(data[i + k] - data[j + k]))) / 255;
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const edge = Math.max(x ? difference(i, i - 4) : 0, y ? difference(i, i - w * 4) : 0);
      row += (data[i + 3] - minAlpha) / 255 + data[i + 3] / 255 * (2 * edge + difference(i, background));
      sums[(y + 1) * stride + x + 1] = row + sums[y * stride + x + 1];
    }
  }
  if (!sums.at(-1)) return bbox;
  const fullHeight = Math.min(bbox.height, bbox.width / aspect);
  let best = -Infinity, region;
  for (let step = 20; step > 0; step--) {
    const scale = step / 20, height = scale * fullHeight, width = height * aspect;
    const cols = Math.min(w, Math.ceil(w * width / bbox.width));
    const rows = Math.min(h, Math.ceil(h * height / bbox.height));
    for (let y = 0; y <= h - rows; y++) for (let x = 0; x <= w - cols; x++) {
      const a = y * stride + x, b = a + rows * stride;
      const cost = (sums[b + cols] - sums[b] - sums[a + cols] + sums[a]) / (cols * rows);
      const cx = (x + cols / 2) / w, cy = (y + rows / 2) / h;
      const score = scale - 3 * cost - 0.4 * Math.hypot(cx - 0.5, cy - 0.5);
      if (score <= best) continue;
      best = score;
      region = { x: bbox.x + cx * bbox.width - width / 2, y: bbox.y + cy * bbox.height - height / 2, width, height };
    }
  }
  return region;
}

import { Box2, Matrix4, PerspectiveCamera, Raycaster, Spherical, Vector2, Vector3 } from "../vendor/three/three.module.js";
import { CM, handBones, RAD, restore, round, sides, snapshot, triple } from "./mcp_pose_surface.mjs";
import { sceneRegion } from "./mcp_pose_placement.mjs";

const clamp = (x, min, max) => Math.max(min, Math.min(max, x));

// Preview limits apply to the transported PNG only. The camera and fitting math
// remain in the native pose layer's coordinate system, even for a shifted bbox.
function previewSize({ width, height }) {
  const scale = Math.min(1, 1536 / Math.max(width, height), 1024 / Math.sqrt(width * height));
  return new Vector2(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
}

export class PoseView {
  constructor(rig, rect, viewport, options = {}, bbox = rect) {
    this.rig = rig;
    this.original = viewport;
    this.bounds = { x: 0, y: 0, ...bbox };
    this.rect = { x: 0, y: 0, ...rect };
    this.size = previewSize(bbox);
    this.inspection = !!(options.focus || options.yaw || options.pitch || options.zoom);
    this.target = new Vector3().fromArray(viewport.target);
    const camera = this.camera = new PerspectiveCamera(viewport.fov, rect.width / rect.height, 0.01, 1000);
    camera.position.fromArray(viewport.position);
    const orbit = new Spherical().setFromVector3(camera.position.clone().sub(this.target));
    if (options.focus) this.target.copy(rig.at(options.focus)).applyMatrix4(rig.world);
    if (options.yaw || options.pitch || options.focus) {
      orbit.theta += (options.yaw || 0) * RAD;
      orbit.phi = clamp(orbit.phi + (options.pitch || 0) * RAD, RAD, Math.PI - RAD);
      camera.position.setFromSpherical(orbit).add(this.target);
    }
    camera.zoom = (viewport.zoom || 1) * (options.zoom || 1);
    this.update();
  }

  update() {
    const c = this.camera;
    const { rect, bounds } = this;
    if (this.inspection) c.aspect = bounds.width / bounds.height;
    else c.setViewOffset(rect.width, rect.height, bounds.x - rect.x, bounds.y - rect.y, bounds.width, bounds.height);
    c.lookAt(this.target);
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
    this.distance = this.target.distanceTo(c.position);
    this.unit = (this.inspection ? bounds.height : rect.height) * c.zoom / (2 * this.distance * Math.tan(c.fov * RAD / 2));
    this.pxUnit = this.unit * this.size.y / bounds.height;
    this.modelView = new Matrix4().multiplyMatrices(c.matrixWorldInverse, this.rig.world);
  }

  viewport() {
    const { position, fov, zoom } = this.camera;
    return { position: position.toArray(), target: this.target.toArray(), fov, zoom };
  }

  pixel(p) {
    const q = p.clone().applyMatrix4(this.modelView);
    if (q.z >= -this.camera.near) return null;
    q.applyMatrix4(this.camera.projectionMatrix);
    return new Vector2((1 + q.x) * this.size.x / 2, (1 - q.y) * this.size.y / 2);
  }

  project(p) {
    const px = this.pixel(p);
    return { cm: triple(p, CM), px: px && px.toArray().map(n => round(n, 2)),
      in_frame: !!px && px.x >= 0 && px.y >= 0 && px.x < this.size.x && px.y < this.size.y };
  }

  pick(px) {
    const [x, y] = px;
    if (x < 0 || x >= this.size.x || y < 0 || y >= this.size.y) throw new Error("Pick inside the primary PNG.");
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(2 * x / this.size.x - 1, 1 - 2 * y / this.size.y), this.camera);
    return this.rig.pick(ray.ray, px);
  }

  // Perspective fit of the posed, indexed silhouette in canvas coordinates.
  fit(f, scene, margins) {
    const { rect, bounds: bbox } = this;
    const points = this.rig.visible.map(i => {
      const p = this.rig.vertex(i).clone().applyMatrix4(this.modelView);
      if (p.z >= -this.camera.near) throw new Error("Move the camera back to include the mannequin.");
      return new Vector3(p.x, -p.y, this.distance / -p.z);
    });
    const bounds = offset => {
      const box = new Box2(), v = new Vector2();
      for (const p of points) box.expandByPoint(v.set(p.x, p.y).sub(offset).multiplyScalar(p.z));
      return box;
    };
    const offset = new Vector2();
    const extent = bounds(offset).getSize(new Vector2());
    const region = f.region ?? (scene ? sceneRegion(scene, bbox, extent.x / extent.y) : bbox);
    const [l, t, r, b] = margins;
    const left = Math.max(region.x, l != null ? bbox.x + l * bbox.width : -Infinity);
    const top = Math.max(region.y, t != null ? bbox.y + t * bbox.height : -Infinity);
    const right = Math.min(region.x + region.width, r != null ? bbox.x + (1 - r) * bbox.width : Infinity);
    const bottom = Math.min(region.y + region.height, b != null ? bbox.y + (1 - b) * bbox.height : Infinity);
    if (!(left < right && top < bottom)) throw new Error("Margins leave no space in the proposed region.");
    const center = new Vector2(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const shift = new Vector2((left + right) / 2 + (f.offset_x ?? 0), (top + bottom) / 2 + (f.offset_y ?? 0)).sub(center);
    // For distant placements, translate the native layer like the Move tool. A
    // large lateral camera move would view a small figure almost from the side.
    if (shift.length() > Math.max(right - left, bottom - top)
        || Math.abs(shift.x) > rect.width / 2 || Math.abs(shift.y) > rect.height / 2) {
      // In a close-up the body centre can be outside the shot. Keep the layer
      // intersecting the bbox so native generation can still use it.
      const move = shift.clone().add(center).clamp(new Vector2(bbox.x, bbox.y),
        new Vector2(bbox.x + bbox.width, bbox.y + bbox.height)).sub(center).round();
      rect.x += move.x;
      rect.y += move.y;
      shift.sub(move);
    }
    const baseUnit = this.unit / this.camera.zoom;
    for (let step = 0; step < 10; step++) {
      const box = bounds(offset);
      box.getSize(extent);
      const scale = Math.min((right - left) / extent.x, (bottom - top) / extent.y);
      this.camera.zoom = f.zoom ?? scale / baseUnit;
      const delta = box.getCenter(new Vector2()).addScaledVector(shift, -1 / (baseUnit * this.camera.zoom));
      if (delta.length() * baseUnit * this.camera.zoom < 0.001) break;
      offset.add(delta);
    }
    const delta = new Vector3(offset.x, -offset.y, 0).applyQuaternion(this.camera.quaternion);
    this.camera.position.add(delta);
    this.target.add(delta);
    this.update();
    return region;
  }

  arrange(options, scene) {
    const f = options || {}, auto = !!options && f.auto_frame !== false;
    const margins = ["left", "top", "right", "bottom"].map(k => f["margin_" + k]);
    if ((margins[0] ?? 0) + (margins[2] ?? 0) >= 1 || (margins[1] ?? 0) + (margins[3] ?? 0) >= 1) {
      throw new Error("Margins must leave room for the mannequin.");
    }
    let region;
    if (auto) region = this.fit(f, scene, margins);
    else if (options) {
      if (f.region) throw new Error("A placement region requires auto_frame.");
      if (f.zoom != null) this.camera.zoom = f.zoom;
      this.rect.x += f.offset_x ?? 0;
      this.rect.y += f.offset_y ?? 0;
      this.update();
    }
    const extent = new Box2();
    for (const i of this.rig.visible) {
      const p = this.pixel(this.rig.vertex(i));
      if (!p) throw new Error("Move the camera back to include the mannequin.");
      extent.expandByPoint(p);
    }
    const { min: lo, max: hi } = extent;
    const [width, height] = this.size.toArray();
    const gaps = [lo.x, lo.y, width - hi.x, height - hi.y];
    const parts = {};
    for (const key of ["head", "hand_l", "hand_r"]) {
      const box = new Box2();
      const bones = key === "head" ? [key] : [key, ...handBones(key.at(-1))];
      for (const name of bones) for (const i of this.rig.vertices.get(name)) box.expandByPoint(this.pixel(this.rig.vertex(i)));
      parts[key] = box.getSize(new Vector2()).round().toArray();
    }
    const landmarks = {};
    for (const name of ["head", "upperarm_l", "upperarm_r", "pelvis", "calf_l", "calf_r", "foot_l", "foot_r"]) {
      landmarks[name] = this.pixel(this.rig.point(name))?.divide(this.size).toArray();
    }
    return { width, height, bounds_px: [...lo.toArray(), ...hi.toArray()], margins_px: gaps,
      fill_x: (hi.x - lo.x) / width, fill_y: (hi.y - lo.y) / height, clipped: gaps.some(n => n < -0.5),
      margins_met: margins.every((n, i) => n == null || gaps[i] >= n * (i % 2 ? height : width) - 0.5),
      zoom: this.camera.zoom, region, parts_px: parts,
      registration: { size: this.size.toArray(), landmarks } };
  }

  describe(args, feedback) {
    const r = this.rig, joints = {}, tips = {}, hands = {};
    for (const bone of r.bones) joints[bone.name] = this.project(r.point(bone.name));
    for (const tip of r.tips.keys()) tips[tip] = this.project(r.at({ tip }));
    for (const s of sides) {
      const { palm_normal, finger_direction } = feedback.screen[s];
      const { wrist_bend, elbow_flex } = feedback.comfort[s].degrees;
      hands[s] = { palm_normal, finger_direction, wrist_bend_deg: wrist_bend, elbow_flex_deg: elbow_flex,
        forearm_direction: triple(r.direction("lowerarm_" + s, "hand_" + s)) };
    }
    const picks = (args.picks || []).map(px => this.pick(px));
    const measure = (args.measure || []).map(([a, b]) => {
      const delta = r.at(b).sub(r.at(a)).multiplyScalar(CM);
      return { distance_cm: round(delta.length()), delta_cm: triple(delta) };
    });
    const clearance = (args.clearance || []).map(([from, against]) => {
      if (from === against) throw new Error("Choose different segments for clearance.");
      const gap = r.gap([from], r.region(against, 3));
      if (gap < -0.05) { feedback.met = false; feedback.warnings.push(from + " may penetrate " + against); }
      return { bones: [from, against], gap_cm: Number.isFinite(gap) ? round(gap) : null, search_cm: 3 };
    });
    return { image_size: this.size.toArray(), units: "Model cm, +X character left, +Y up, +Z forward. PNG pixels from top left.",
      camera: this.viewport(), joints, tips, hands, picks, measure, clearance, feedback };
  }
}

function pair(create, a, b) {
  const w = Math.min(1024, Math.max(a.width, b.width)), h = Math.min(1024, Math.max(a.height, b.height));
  const output = create(w * 2 + 4, h), ctx = output.getContext("2d");
  ctx.fillStyle = "#353a43";
  ctx.fillRect(0, 0, output.width, h);
  for (const [index, frame] of [a, b].entries()) {
    const factor = Math.min(w / frame.width, h / frame.height);
    const width = frame.width * factor, height = frame.height * factor;
    ctx.drawImage(frame, index * (w + 4) + (w - width) / 2, (h - height) / 2, width, height);
  }
  return output;
}

// Capture all views synchronously in a single renderer batch. Never borrow the orbit camera or live bones.
export function review(editor, primary, original, views, compare, showScene) {
  const rig = primary.rig, v = editor.studio.viewer, saved = snapshot(rig.bones);
  const create = (w, h) => editor.host._createCanvas(w, h);
  const hidden = [v.skinnedMesh, editor.wall?.mesh].filter(Boolean);
  const visibility = hidden.map(m => m.visible), clamp = editor.backdrop?.suppressClamp;
  const composite = replacement => editor.host.makeExportCanvas("image",
    { width: primary.size.x, height: primary.size.y }, { replaceLayer: editor.layer, replacement });
  const render = (view, inScene = false) => {
    const [width, height] = view.size.toArray();
    rig.mesh.matrix.copy(rig.world);
    rig.mesh.matrixAutoUpdate = false;
    const image = v.capture(width, height, 1, [53, 58, 67], 0, 0, 0, 0,
      { camera: view.camera, transparent: inScene, viewport: true, hideReference: true, targetCanvas: create(width, height) });
    rig.mesh.matrixAutoUpdate = true;
    rig.refresh();
    if (!image) throw new Error("Pose Studio could not render the preview.");
    return inScene ? composite(image) : image;
  };
  const prior = fn => {
    restore(rig.bones, original);
    rig.refresh();
    const image = fn();
    restore(rig.bones, saved);
    rig.refresh();
    return image;
  };
  const review_views = [], review_images = [];
  const add = (view, canvas, paired, relative_yaw = 0) => {
    review_views.push({ view, size: [canvas.width, canvas.height], paired, relative_yaw });
    review_images.push(canvas.toDataURL("image/png"));
  };
  if (v._captureBatch) throw new Error("Pose Studio is already capturing.");
  try {
    if (editor.backdrop) editor.backdrop.suppressClamp = true;
    hidden.forEach(m => { m.visible = false; });
    v.scene.add(rig.mesh);
    v.beginCaptureBatch(...primary.size.toArray());
    const image = render(primary, !primary.inspection);
    if (showScene) add("scene", composite(), false);
    if (compare) {
      const previous = prior(() => render(new PoseView(rig, editor.layer.pose.rect, primary.original, {}, primary.bounds), true));
      add("before_after", pair(create, previous, image), true);
    }
    for (const name of views) {
      const yaw = { angle: 32, profile: 90, back: 180, left_hand: 28, right_hand: -28 }[name];
      const hand = name.endsWith("_hand"), side = name === "left_hand" ? "l" : "r";
      const handView = () => {
        const focus = { bone: "middle_01_" + side };
        const view = new PoseView(rig, { width: 384, height: 384 }, primary.viewport(), { yaw, focus });
        const span = view.target.distanceTo(rig.point("hand_" + side).applyMatrix4(rig.world));
        view.camera.zoom *= 192 / (view.pxUnit * Math.max(0.1, 1.65 * span));
        view.update();
        return view;
      };
      const view = hand ? handView() : new PoseView(rig, primary.bounds, primary.viewport(), { yaw });
      if (!hand) view.arrange({});
      let canvas = render(view);
      if (hand && compare) canvas = pair(create, prior(() => render(handView())), canvas);
      add(name, canvas, hand && compare, yaw);
    }
    return { image: image.toDataURL("image/png"), review_views, review_images };
  } finally {
    v.scene.remove(rig.mesh);
    hidden.forEach((m, i) => { m.visible = visibility[i]; });
    try { v.endCaptureBatch(); }
    finally { if (editor.backdrop) editor.backdrop.suppressClamp = clamp; }
  }
}

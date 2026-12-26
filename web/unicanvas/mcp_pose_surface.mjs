/** A private copy of the morphed skeleton. Geometry and materials stay shared with Pose Studio. */
import { Box3, Quaternion, Skeleton, SkinnedMesh, Triangle, Vector3 } from "../vendor/three/three.module.js";

export const CM = 10; // MakeHuman units are decimetres.
export const RAD = Math.PI / 180;
export const sides = ["l", "r"];
export const digits = ["thumb", "index", "middle", "ring", "pinky"];
export const limbs = {
  hand_l: ["upperarm_l", "lowerarm_l"], hand_r: ["upperarm_r", "lowerarm_r"],
  foot_l: ["thigh_l", "calf_l"], foot_r: ["thigh_r", "calf_r"],
};
export const round = (n, places = 3) => Number(n.toFixed(places));
export const triple = (p, scale = 1) => p.toArray().map(n => round(n * scale, 5));
export const vector = xyz => new Vector3().fromArray(xyz);
export const between = (a, b) => new Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());
export const turn = (axis, angle) => new Quaternion().setFromAxisAngle(axis, angle);
export const fingerBones = tip => [1, 2, 3].map(i => tip.replace("_03_", "_0" + i + "_"));
export const handBones = side => digits.flatMap(digit => fingerBones(digit + "_03_" + side));

export function snapshot(bones) {
  return bones.map(b => ({ position: b.position.clone(), quaternion: b.quaternion.clone() }));
}

export function restore(bones, state) {
  bones.forEach((bone, i) => {
    bone.position.copy(state[i].position);
    bone.quaternion.copy(state[i].quaternion);
  });
}

function append(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

export class PoseSurface {
  constructor(viewer) {
    const source = viewer.skinnedMesh;
    source.updateWorldMatrix(true, true);
    this.world = source.matrixWorld.clone();
    this.inverse = this.world.clone().invert();
    this.mesh = new SkinnedMesh(source.geometry, source.material);
    this.mesh.frustumCulled = false;
    const original = source.skeleton.bones;
    this.bones = original.map(b => b.clone(false));
    this.byName = new Map(this.bones.map(b => [b.name, b]));
    this.rest = viewer.shapedBoneRestPositions;
    original.forEach((b, i) => (b.parent.isBone ? this.bone(b.parent.name) : this.mesh).add(this.bones[i]));
    // Keep the source skinning space. refresh() updates the inverse for the private mesh.
    this.mesh.skeleton = new Skeleton(this.bones, source.skeleton.boneInverses);
    this.mesh.bindMode = source.bindMode;
    this.mesh.bindMatrix.copy(source.bindMatrix);
    this.refresh();
    const { position, skinIndex, skinWeight } = source.geometry.attributes;
    this.indices = source.geometry.index.array;
    this.vertices = new Map();
    this.faces = new Map();
    this.drivers = [];
    this.areas = new Float32Array(position.count);
    this.tips = new Map();
    this.visible = [...new Set(this.indices)];
    for (const i of this.visible) {
      let best = i * 4;
      for (let j = best + 1; j < i * 4 + 4; j++) {
        if (skinWeight.array[j] > skinWeight.array[best]) best = j;
      }
      const driver = this.bones[skinIndex.array[best]].name;
      this.drivers[i] = driver;
      append(this.vertices, driver, i);
    }
    // Shared edges belong to both regions. Invisible helper vertices never enter a measurement.
    const bind = i => new Vector3().fromBufferAttribute(position, i);
    for (let t = 0; t < this.indices.length / 3; t++) {
      const ids = this.face(t);
      const area = new Triangle(...ids.map(bind)).getArea() * CM * CM / 3;
      for (const i of ids) this.areas[i] += area;
      for (const name of new Set(ids.map(i => this.drivers[i]))) append(this.faces, name, t);
    }
    for (const side of sides) for (const digit of digits) {
      const tip = digit + "_03_" + side;
      const axis = this.rest[tip].clone().normalize();
      let far = -Infinity;
      for (const i of this.vertices.get(tip) || []) {
        const distance = bind(i).dot(axis);
        if (distance > far) { far = distance; this.tips.set(tip, i); }
      }
    }
  }

  refresh() {
    this.mesh.updateMatrixWorld(true);
    this.points = [];
  }

  bone(name) {
    const bone = this.byName.get(name);
    if (!bone) throw new Error("Unknown Pose Studio joint: " + name);
    return bone;
  }

  point(name) { return new Vector3().setFromMatrixPosition(this.bone(name).matrixWorld); }
  direction(a, b) { return this.point(b).sub(this.point(a)).normalize(); }
  rotation(name) { return this.bone(name).getWorldQuaternion(new Quaternion()); }

  rotate(name, delta) {
    const bone = this.bone(name);
    const parent = bone.parent.getWorldQuaternion(new Quaternion());
    bone.quaternion.premultiply(parent.clone().invert().multiply(delta).multiply(parent)).normalize();
    this.refresh();
  }

  vertex(i) {
    return this.points[i] ??= this.mesh.getVertexPosition(i, new Vector3());
  }

  face(t) {
    if (!Number.isInteger(t) || t < 0 || t * 3 >= this.indices.length) throw new Error("Invalid skin triangle.");
    return [this.indices[t * 3], this.indices[t * 3 + 1], this.indices[t * 3 + 2]];
  }

  triangle(t) { return new Triangle(...this.face(t).map(i => this.vertex(i))); }

  driver(p) {
    if (p.bone) return this.bone(p.bone).name;
    if (p.tip) {
      if (!this.tips.has(p.tip)) throw new Error("Choose a distal finger bone such as index_03_r.");
      return p.tip;
    }
    if (p.cm) return null;
    const w = p.weights;
    if (!w || w.some(n => n < 0) || Math.abs(w[0] + w[1] + w[2] - 1) > 0.0001) {
      throw new Error("Use triangle and barycentric weights from a pick.");
    }
    return this.drivers[this.face(p.triangle)[w.indexOf(Math.max(...w))]];
  }

  at(p) {
    const name = this.driver(p);
    if (p.bone) return this.point(name);
    if (p.tip) return this.vertex(this.tips.get(name)).clone();
    if (p.cm) return vector(p.cm).divideScalar(CM);
    const result = new Vector3();
    this.face(p.triangle).forEach((i, k) => result.addScaledVector(this.vertex(i), p.weights[k]));
    return result.divideScalar(p.weights.reduce((sum, w) => sum + w, 0));
  }

  pick(ray, px) {
    ray.applyMatrix4(this.inverse);
    let depth = Infinity, result = { px, hit: false };
    const hit = new Vector3();
    for (let t = 0; t < this.indices.length / 3; t++) {
      const tri = this.triangle(t);
      if (!ray.intersectTriangle(tri.a, tri.b, tri.c, false, hit)) continue;
      const d = hit.distanceTo(ray.origin);
      if (d >= depth) continue;
      const weights = tri.getBarycoord(hit, new Vector3())?.max(new Vector3());
      if (!weights || !weights.lengthSq()) continue;
      depth = d;
      const anchor = { triangle: t, weights: triple(weights) };
      result = { px, hit: true, anchor, bone: this.driver(anchor), cm: triple(hit, CM),
        normal: triple(tri.getNormal(new Vector3())), depth_cm: round(depth * CM) };
    }
    return result;
  }

  // Index nearby posed triangles once per target. A finger sweep reuses the stationary region.
  region(target, radiusCm, adjacent = false) {
    if (!this.faces.has(target)) throw new Error("No skin on segment: " + target);
    let names = [target];
    if (adjacent && /^(upperarm|lowerarm|hand)_/.test(target)) names = ["hand_", "upperarm_", "lowerarm_"].map(k => k + target.at(-1));
    if (adjacent && /^(spine_|pelvis)/.test(target)) names = ["pelvis", "spine_01", "spine_02", "spine_03"];
    const radius = radiusCm / CM, cell = Math.max(0.4, radius);
    const grid = new Map(), box = new Box3(), nearest = new Vector3(), delta = new Vector3();
    const key = (x, y, z) => x + "," + y + "," + z;
    for (const t of new Set(names.flatMap(n => this.faces.get(n)))) {
      const tri = this.triangle(t);
      const normal = tri.getNormal(new Vector3());
      if (!normal.lengthSq()) continue;
      const entry = { tri, normal };
      box.setFromPoints([tri.a, tri.b, tri.c]).expandByScalar(radius);
      const lo = box.min.divideScalar(cell).floor(), hi = box.max.divideScalar(cell).floor();
      for (let x = lo.x; x <= hi.x; x++) for (let y = lo.y; y <= hi.y; y++) {
        for (let z = lo.z; z <= hi.z; z++) append(grid, key(x, y, z), entry);
      }
    }
    return p => {
      let best = radius * radius, sign = 1;
      const bucket = grid.get(key(Math.floor(p.x / cell), Math.floor(p.y / cell), Math.floor(p.z / cell)));
      if (!bucket) return Infinity;
      for (const { tri, normal } of bucket) {
        const h = delta.subVectors(p, tri.a).dot(normal);
        if (h * h >= best) continue;
        const d = tri.closestPointToPoint(p, nearest).distanceToSquared(p);
        if (d >= best) continue;
        best = d;
        // A glancing sample beyond a cut edge cannot establish penetration.
        sign = h < 0 && h * h > 0.25 * d ? -1 : 1;
      }
      return best < radius * radius ? sign * Math.sqrt(best) * CM : Infinity;
    };
  }

  gap(names, distance) {
    let best = Infinity;
    for (const name of names) {
      if (!this.vertices.has(name)) throw new Error("No skin on segment: " + name);
      for (const i of this.vertices.get(name)) best = Math.min(best, distance(this.vertex(i)));
    }
    return best;
  }

  palm(side) {
    const wrist = this.point("hand_" + side);
    return this.point("pinky_01_" + side).sub(wrist).cross(this.point("index_01_" + side).sub(wrist))
      .normalize().multiplyScalar(side === "l" ? 1 : -1);
  }

  kind(name, p) {
    if (name.startsWith("hand_")) {
      const side = name.at(-1), wrist = this.point(name);
      if (this.palm(side).dot(p.clone().sub(wrist)) > 0) return "palm";
      return p.distanceTo(wrist) > 0.8 * wrist.distanceTo(this.point("middle_01_" + side)) ? "knuckle" : "back_of_hand";
    }
    if (this.tips.has(name)) {
      const tip = this.at({ tip: name });
      return tip.distanceTo(p) < 0.38 * tip.distanceTo(this.point(name)) ? "tip" : "pad_or_side";
    }
    return /_0[12]_/.test(name) ? "knuckle_or_phalanx" : "surface";
  }

  contact({ from, against, gap_cm, tolerance_cm = 0.2, whole_hand = false, min_area_cm2 = 0, parts = [] }, radius) {
    if (from === against || !this.vertices.has(from) || (whole_hand && !/^hand_[lr]$/.test(from)) || (parts.length && !whole_hand)) {
      throw new Error("Choose different skin regions. Whole hand and parts require a wrist.");
    }
    const goal = gap_cm ?? 0, range = radius ?? Math.max(2, goal + tolerance_cm + 0.2);
    const distance = this.region(against, range, from.slice(-2) !== against.slice(-2));
    const names = whole_hand ? [from, ...handBones(from.at(-1))] : [from];
    const center = new Vector3(), areas = {}, gaps = {};
    let area = 0, samples = 0, best = Infinity, nearest, segment;
    for (const name of names) for (const i of this.vertices.get(name)) {
      const p = this.vertex(i), d = distance(p);
      if (!Number.isFinite(d)) continue;
      const part = name.startsWith("hand_") ? this.kind(name, p) : name.split("_")[0];
      gaps[part] = Math.min(gaps[part] ?? Infinity, d);
      if (d < best) { best = d; nearest = p; segment = name; }
      if (Math.abs(d - goal) <= 0.15) {
        samples++;
        area += this.areas[i];
        center.addScaledVector(p, this.areas[i]);
        areas[part] = (areas[part] || 0) + this.areas[i];
      }
    }
    const missing = parts.filter(part => !areas[part]);
    return { bones: [from, against], search_cm: range, gap_cm: nearest ? round(best) : null,
      samples, area_cm2_estimate: round(area, 2), whole_hand, clothing_cm: goal, part_areas_cm2: areas,
      part_gaps_cm: gaps, penetration_cm: Math.max(0, -best), missing_parts: missing,
      met: best >= -0.05 && (gap_cm == null || Math.abs(best - goal) <= tolerance_cm) && !missing.length && area >= min_area_cm2,
      ...(nearest && { segment, contact: this.kind(segment, nearest), nearest_cm: triple(nearest, CM) }),
      ...(area > 0 && { patch_center_cm: triple(center.divideScalar(area), CM) }) };
  }
}

import { Quaternion, Vector3 } from "../vendor/three/three.module.js";
import { AnalyticIKSolver } from "../pose_studio/core.js?v=20261226.1";
import { HAND_PRESETS } from "../pose_studio/hand_presets.js";
import { between, CM, fingerBones, handBones, limbs, RAD, round, sides, triple, turn, vector } from "./mcp_pose_surface.mjs";

export function rememberLocks(rig, locks = {}) {
  const names = new Set(locks.bones);
  for (const tip of locks.chains || []) {
    for (const name of [...limbs[tip], tip]) names.add(name);
    if (tip.startsWith("hand_")) for (const name of handBones(tip.at(-1))) names.add(name);
  }
  const frames = [...names].map(name => [name, rig.bone(name).matrixWorld.clone()]);
  const pins = (locks.points || []).map(p => {
    if (p.cm) throw new Error("Lock an attached point.");
    return [p, rig.at(p)];
  });
  return () => {
    const moved = [];
    for (const [name, matrix] of frames) {
      const now = rig.bone(name).matrixWorld.elements;
      if (matrix.elements.some((n, i) => Math.abs(n - now[i]) > 1e-5)) moved.push(name);
    }
    for (const [p, original] of pins) if (rig.at(p).distanceTo(original) * CM > 0.01) moved.push(rig.driver(p));
    return { joints: frames.length, points: pins.length, moved };
  };
}

function fingerShape(tip, curl, spread) {
  return fingerBones(tip).map(name => {
    const preset = key => new Quaternion().fromArray(HAND_PRESETS[key]["preset_" + tip.at(-1)][name.slice(0, -2)]);
    return preset("CHOP").slerp(preset("OPEN"), spread).slerp(preset("FIST"), curl).normalize();
  });
}

function localRotations(rig, local = {}) {
  for (const [name, degrees] of Object.entries(local)) {
    if (!degrees.every(Number.isFinite) || vector(degrees).length() > 3600) throw new Error("Invalid XYZ rotation for " + name);
    rig.bone(name).rotation.set(...degrees.map(n => n * RAD), "XYZ");
  }
  rig.refresh();
}

// A complete rotation map has RenDot's relaxed defaults. A local patch never resets omitted bones.
export function fullPose(rig, rotations, relaxed = true) {
  for (const b of rig.bones) {
    b.position.copy(rig.rest[b.name]);
    b.quaternion.identity();
  }
  rig.refresh();
  if (relaxed) for (const s of sides) {
    const outward = s === "l" ? 1 : -1;
    const forearm = new Vector3(0.08 * outward, -1, 0.12);
    const aim = (a, b, dir) => rig.rotate(a + s, between(rig.direction(a + s, b + s), dir));
    aim("upperarm_", "lowerarm_", new Vector3(0.23 * outward, -1, -0.08));
    aim("lowerarm_", "hand_", forearm);
    aim("hand_", "middle_01_", forearm);
    for (const tip of rig.tips.keys()) if (tip.endsWith(s)) {
      const shape = fingerShape(tip, 0.2, 0.16);
      fingerBones(tip).forEach((bone, i) => rig.bone(bone).quaternion.copy(shape[i]));
    }
  }
  localRotations(rig, rotations);
}

function configure(rig, input) {
  const { point, to, joints, pole_cm, direction, gap_cm } = input;
  const name = rig.driver(point);
  if (!name) throw new Error("A moving point must be attached to the mannequin.");
  const target = to && rig.driver(to);
  const contact = to?.triangle != null && !point.bone && target !== name;
  if (gap_cm != null && !contact) throw new Error("gap_cm needs a tip or skin anchor and a different target triangle.");
  const chain = [];
  for (let b = rig.bone(name); b?.isBone; b = b.parent) if (joints.includes(b.name)) chain.push(b.name);
  if (!chain.length || chain.length !== joints.length) throw new Error("List unique joints on the moving point's parent chain.");
  const limb = Object.keys(limbs).find(end => limbs[end].every(n => chain.includes(n))
    && (chain.includes(end) || point.bone === end));
  if (pole_cm && !limb) throw new Error("A pole requires a movable two-bone limb.");
  if (direction && (!limb?.startsWith("hand_") || !chain.includes(limb) || point.bone === limb || !vector(direction).lengthSq())) {
    throw new Error("Direction needs a hand surface or digit and an editable shoulder, elbow and wrist.");
  }
  return { point, to, name, target, contact, chain, limb, initial: rig.at(point), lift: 0, gap: gap_cm,
    delta: vector(input.delta_cm || [0, 0, 0]).divideScalar(CM), tolerance: input.tolerance_cm ?? 0.25,
    pole: pole_cm && vector(pole_cm).divideScalar(CM), direction: direction && vector(direction).normalize() };
}

export class PoseEdit {
  constructor(rig, edit, THREE) {
    this.rig = rig;
    this.THREE = THREE;
    this.ik = new AnalyticIKSolver(THREE);
    // Capture pins before changing any parent.
    this.goals = (edit.goals || []).map(goal => configure(rig, goal));
    localRotations(rig, edit.local);
    if (edit.shift_cm) {
      const shift = vector(edit.shift_cm);
      if (shift.length() > 1000) throw new Error("Invalid pelvis shift.");
      const pelvis = rig.bone("pelvis");
      pelvis.position.add(shift.divideScalar(CM).applyQuaternion(pelvis.parent.getWorldQuaternion(new Quaternion()).invert()));
      rig.refresh();
    }
    for (const [side, value] of Object.entries(edit.roll_deg || {})) {
      const elbow = "lowerarm_" + side;
      rig.rotate(elbow, turn(rig.direction(elbow, "hand_" + side), value * RAD));
    }
    if (this.goals.length) this.solve();
    this.fingers = (edit.fingers || []).map(input => this.bend(input));
  }

  destination(g) {
    const p = (g.to ? this.rig.at(g.to) : g.initial.clone()).add(g.delta);
    if (g.lift) p.addScaledVector(this.rig.triangle(g.to.triangle).getNormal(new Vector3()), g.lift / CM);
    return p;
  }

  skinGap(g) {
    const radius = 2 + g.lift;
    return this.rig.gap([g.name], this.rig.region(g.target, radius, g.target.slice(-2) !== g.name.slice(-2)));
  }

  reach(end, target, pole, preserve) {
    const r = this.rig, [a, b] = limbs[end];
    const orientation = preserve && r.rotation(end);
    const origin = r.point(a), middle = r.point(b);
    const min = Math.abs(origin.distanceTo(middle) - middle.distanceTo(r.point(end))) + 1e-5;
    if (origin.distanceTo(target) < min) {
      const axis = target.clone().sub(origin);
      if (!axis.lengthSq()) axis.copy(r.direction(a, end));
      target = origin.addScaledVector(axis.normalize(), min);
    }
    this.ik.solve2Bone(r.bone(a), r.bone(b), r.bone(end), target, pole || middle, this.THREE);
    r.refresh();
    if (preserve) r.rotate(end, orientation.multiply(r.rotation(end).invert()));
  }

  steer(g) {
    const r = this.rig;
    if (g.limb) {
      const wrist = r.point(g.limb);
      let offset = r.at(g.point).sub(wrist);
      if (g.direction && offset.lengthSq()) {
        r.rotate(g.limb, between(offset, g.direction));
        offset = r.at(g.point).sub(wrist);
      }
      this.reach(g.limb, this.destination(g).sub(offset), g.pole, g.chain.includes(g.limb));
    }
    for (const name of g.chain) {
      if (g.limb && (name === g.limb || limbs[g.limb].includes(name))) continue;
      const p = r.at(g.point), target = this.destination(g);
      if (p.distanceTo(target) * CM <= Math.max(0.005, g.tolerance / 4)) break;
      const pivot = r.point(name);
      if (p.sub(pivot).lengthSq() && target.sub(pivot).lengthSq()) {
        r.rotate(name, new Quaternion().rotateTowards(between(p, target), 0.35));
      }
    }
  }

  solve() {
    for (let pass = 0; pass <= 6; pass++) {
      for (let i = 0; i < 14; i++) {
        for (const goal of this.goals) this.steer(goal);
        if (this.goals.every(g => this.rig.at(g.point).distanceTo(this.destination(g)) * CM <= Math.max(0.005, g.tolerance / 4))) break;
      }
      if (pass === 6) break;
      let changed = false;
      for (const g of this.goals) {
        if (g.gap == null) continue;
        const gap = this.skinGap(g);
        if (!Number.isFinite(gap) || Math.abs(g.gap - gap) < 0.01) continue;
        const lift = Math.max(0, Math.min(g.gap + 1.5, g.lift + g.gap - gap));
        changed ||= lift !== g.lift;
        g.lift = lift;
      }
      if (!changed) break;
    }
  }

  bend({ tip, against, curl = 1, spread = 0.16, gap_cm = 0 }) {
    const r = this.rig;
    r.driver({ tip });
    const names = fingerBones(tip);
    if (names.includes(against)) throw new Error("Choose a surface outside the moving finger.");
    const start = names.map(n => r.bone(n).quaternion.clone()), end = fingerShape(tip, curl, spread);
    const flex = t => {
      names.forEach((n, i) => r.bone(n).quaternion.slerpQuaternions(start[i], end[i], t));
      r.refresh();
    };
    let travel = 1;
    if (against) {
      const distance = r.region(against, gap_cm + 1.5, against.slice(-2) !== tip.slice(-2));
      // Sweep up to the first crossing, then bisect that interval.
      for (let i = 0; i <= 32; i++) {
        flex(i / 32);
        if (r.gap(names, distance) > gap_cm) continue;
        let high = i / 32;
        travel = Math.max(0, (i - 1) / 32);
        for (let j = 0; j < 8; j++) {
          const mid = (travel + high) / 2;
          flex(mid);
          if (r.gap(names, distance) > gap_cm) travel = mid;
          else high = mid;
        }
        break;
      }
    }
    flex(travel);
    return { tip, names, travel, against, wanted: gap_cm };
  }

  evaluate() {
    const r = this.rig, warnings = [];
    const goals = this.goals.map(g => {
      const p = r.at(g.point), target = this.destination(g), d = p.distanceTo(target) * CM;
      const row = { point: g.point, actual_cm: triple(p, CM), target_cm: triple(target, CM),
        remaining_cm: triple(target.sub(p), CM), error_cm: round(d), met: d <= Math.max(g.tolerance, 0.001) };
      if (g.contact) {
        const gap = this.skinGap(g);
        row.gap_cm = Number.isFinite(gap) ? round(gap) : null;
        row.anchor_distance_cm = round(p.distanceTo(r.at(g.to)) * CM);
        row.lift_cm = round(g.lift);
        if (gap < -0.05) warnings.push(g.name + " may penetrate " + g.target);
        row.met &&= gap >= -0.05 && (g.gap == null || Math.abs(gap - g.gap) <= 0.05);
      }
      return row;
    });
    const fingers = this.fingers.map(({ tip, names, against, wanted, travel }) => {
      const row = { tip, travel: round(travel) };
      if (against) {
        const gap = r.gap(names, r.region(against, wanted + 1.5, against.slice(-2) !== tip.slice(-2)));
        Object.assign(row, { against, gap_cm: Number.isFinite(gap) ? round(gap) : null, met: Math.abs(gap - wanted) <= 0.05 });
        if (gap < -0.05) warnings.push(tip + " may penetrate " + against);
      }
      return row;
    });
    return { goals, fingers, warnings, met: [...goals, ...fingers].every(row => row.met !== false) };
  }
}

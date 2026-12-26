/** RenDot's staging heuristics and bounded search around the requested arm pose. */
import { Quaternion, Ray, Vector2, Vector3 } from "../vendor/three/three.module.js";
import { between, CM, handBones, RAD, restore, round, sides, snapshot, triple, turn, vector } from "./mcp_pose_surface.mjs";

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const signed = (a, b, axis) => Math.atan2(a.clone().cross(b).dot(axis), a.dot(b));
const slide = (a, axis) => a.clone().projectOnPlane(axis).normalize();
const empty = () => ({ degrees: {}, strained: [], blocked: [], cost: 0 });
function zone(report, name, angle, soft, hard) {
  const over = Math.max(0, (Math.abs(angle) - soft) / (hard - soft));
  report.degrees[name] = round(angle, 1);
  report.cost += over ** 2 + 0.025 * (angle / soft) ** 2;
  if (Math.abs(angle) > hard) report.blocked.push(name);
  else if (over) report.strained.push(name);
}

function arm(r, s) {
  const result = empty();
  const upper = "upperarm_" + s, lower = "lowerarm_" + s, wrist = "hand_" + s, middle = "middle_01_" + s;
  const u = r.direction(upper, lower), f = r.direction(lower, wrist), d = r.direction(wrist, middle);
  const twist = (name, child) => {
    const q = r.bone(name).quaternion;
    const amount = new Vector3(q.x, q.y, q.z).dot(r.rest[child].clone().normalize());
    const value = 2 * Math.atan2(amount, q.w);
    return Math.atan2(Math.sin(value), Math.cos(value)) / RAD;
  };
  const flat = slide(r.palm(s), d).applyQuaternion(between(d, f));
  const neutral = u.clone().cross(f).normalize().multiplyScalar(s === "l" ? 1 : -1);
  const elbow = u.angleTo(f) / RAD;
  result.roll_reliable = elbow > 12 && elbow < 165;
  const roll = result.roll_reliable ? signed(neutral, flat, f) / RAD : 0;
  const flex = Math.asin(clamp(flat.dot(d), -1, 1)) / RAD;
  const deviation = Math.asin(clamp(flat.clone().cross(f).normalize().dot(d), -1, 1)) / RAD;
  zone(result, "shoulder_twist", twist(upper, lower), 72, 155);
  zone(result, "shoulder_swing", u.angleTo(new Vector3(0, -1, 0).applyQuaternion(r.rotation("spine_03"))) / RAD, 95, 178);
  zone(result, "elbow_flex", elbow, 133, 157);
  zone(result, "forearm_roll", roll, 66, 115);
  zone(result, "wrist_twist", twist(wrist, middle), 16, 46);
  zone(result, "wrist_flex", flex, 34, 78);
  zone(result, "wrist_deviation", deviation, 20, 45);
  zone(result, "wrist_bend", f.angleTo(d) / RAD, 40, 82);
  const combined = Math.hypot(roll / 110, flex / 80, deviation / 47);
  result.combined = round(combined);
  result.cost += 4 * Math.max(0, combined - 0.72) ** 2;
  if (combined > 1.28) result.blocked.push("combined_rotation");
  else if (combined > 0.9) result.strained.push("combined_rotation");
  return result;
}

function comfort(r) {
  const body = empty(), result = { l: arm(r, "l"), r: arm(r, "r"), body, strained: [], blocked: [] };
  const joint = (name, soft, hard) => zone(body, name, r.bone(name).quaternion.angleTo(new Quaternion()) / RAD, soft, hard);
  for (const name of ["spine_01", "spine_02", "spine_03"]) joint(name, 20, 52);
  for (const name of ["neck_01", "head"]) joint(name, 38, 78);
  for (const s of sides) {
    joint("clavicle_" + s, 25, 58);
    joint("thigh_" + s, 90, 150);
    joint("foot_" + s, 34, 75);
    const thigh = r.direction("thigh_" + s, "calf_" + s), calf = r.direction("calf_" + s, "foot_" + s);
    zone(body, "knee_" + s, thigh.angleTo(calf) / RAD, 120, 162);
    for (const name of handBones(s)) joint(name, 90, 130);
  }
  for (const key of ["l", "r", "body"]) {
    result[key].cost = round(result[key].cost);
    for (const state of ["strained", "blocked"]) result[state].push(...result[key][state].map(name => key + "." + name));
  }
  result.zone = result.blocked.length ? "limit" : result.strained.length ? "strained" : "comfortable";
  return result;
}

function armIssue(r) {
  const width = r.rest.clavicle_l.clone().add(r.rest.upperarm_l).sub(r.rest.clavicle_r).sub(r.rest.upperarm_r).length();
  const core = [["neck_01", "spine_03", 0.24], ["spine_03", "pelvis", 0.24],
    ["thigh_l", "calf_l", 0.15], ["thigh_r", "calf_r", 0.15]];
  for (const s of sides) {
    const names = ["upperarm_", "lowerarm_", "hand_", "middle_01_"].map(k => k + s);
    if (r.direction(names[1], names[2]).dot(r.direction(names[2], names[3])) < -0.17) return names[2] + " folds back onto the forearm.";
    for (let i = 0; i < 3; i++) {
      const a = r.point(names[i]), b = r.point(names[i + 1]);
      const ray = new Ray(a, b.clone().sub(a).normalize()), nearest = new Vector3();
      for (const [start, end, radius] of core) {
        const p = r.point(start), q = r.point(end);
        let d = ray.distanceSqToSegment(p, q, nearest);
        if (a.distanceToSquared(nearest) > a.distanceToSquared(b)) {
          const v = q.clone().sub(p);
          d = b.distanceToSquared(p.addScaledVector(v, clamp(b.clone().sub(p).dot(v) / v.lengthSq(), 0, 1)));
        }
        if (d < (radius * width) ** 2) return names[i] + " passes inside the body.";
      }
    }
  }
}

function metrics(view, s) {
  const r = view.rig;
  const pixel = p => view.pixel(p) || new Vector2(-10000, -10000);
  const mark = name => pixel(r.point(name));
  const w = r.point("hand_" + s), e = r.point("lowerarm_" + s), hand = pixel(w), elbow = pixel(e);
  const tips = [], samples = [hand];
  let separation = Infinity;
  for (const digit of ["thumb", "index", "middle", "ring", "pinky"]) {
    const tip = pixel(r.at({ tip: digit + "_03_" + s }));
    for (const other of tips) separation = Math.min(separation, tip.distanceTo(other));
    tips.push(tip);
    samples.push(tip, mark(digit + "_01_" + s), mark(digit + "_02_" + s));
  }
  const rise = tips[4].y - tips[0].y;
  const left = mark("upperarm_l"), right = mark("upperarm_r"), shoulders = left.distanceTo(right);
  const chest = left.lerp(right, 0.5), axis = mark("pelvis").sub(chest);
  const u = clamp(elbow.clone().sub(chest).dot(axis) / Math.max(axis.lengthSq(), 1e-9), 0, 1);
  const head = r.point("head"), length = head.distanceTo(r.point("neck_01"));
  const mouth = pixel(head.addScaledVector(new Vector3(0, -0.34, 0.92).applyQuaternion(r.rotation("head")), length));
  const edge = Math.min(...samples.map(p => Math.min(p.x, p.y, view.size.x - p.x, view.size.y - p.y)));
  const palm = r.palm(s), world = w.clone().applyMatrix4(r.world);
  const armLength = world.distanceTo(e.applyMatrix4(r.world));
  const facing = palm.clone().transformDirection(r.world).dot(view.camera.position.clone().sub(world).normalize());
  return { thumb_rise_px: round(rise, 2), hand_tilt_deg: round(Math.atan2(rise, Math.abs(tips[0].x - tips[4].x)) / RAD, 1),
    elbow_px: elbow.toArray(), elbow_clearance_px: round(elbow.distanceTo(chest.addScaledVector(axis, u)) - shoulders * 0.57, 1),
    mouth_clearance_px: round(Math.min(...samples.map(p => p.distanceTo(mouth))) - shoulders * 0.14, 1),
    finger_gap_px: round(separation, 1), forearm_ratio: round(elbow.distanceTo(hand) / Math.max(0.001, view.pxUnit * armLength)),
    hand_scale: round(view.distance / Math.max(0.01, -w.applyMatrix4(view.modelView).z)),
    hand_extent_px: round(Math.max(...samples.map(p => p.distanceTo(hand))), 1), frame_margin_px: round(edge, 1),
    palm_facing: round(facing), palm_normal: triple(palm), finger_direction: triple(r.direction("hand_" + s, "middle_01_" + s)) };
}

function constraints(m, opt) {
  const misses = [];
  let cost = 0;
  const check = (key, diff, unit, tolerance = unit) => {
    if (diff > tolerance) misses.push(key);
    cost += (diff / unit) ** 2;
  };
  if (opt.thumb_above_pinky != null) {
    const rise = m.thumb_rise_px * (opt.thumb_above_pinky ? 1 : -1);
    if (rise < 1) misses.push("thumb_above_pinky");
    cost += (Math.max(0, 0.14 * m.hand_extent_px - rise) / Math.max(2, 0.12 * m.hand_extent_px)) ** 2;
  }
  if (opt.palm_facing != null) check("palm_facing", Math.abs(opt.palm_facing - m.palm_facing), 0.1);
  if (opt.tilt_deg != null) check("tilt_deg", Math.abs(opt.tilt_deg - m.hand_tilt_deg), 12);
  for (const key of ["palm_normal", "finger_direction"]) {
    if (opt[key]) check(key, vector(m[key]).angleTo(vector(opt[key])) / RAD, 14, opt.orientation_tolerance_deg ?? 25);
  }
  if (opt.elbow_box_px) {
    const [l, t, r, b] = opt.elbow_box_px, [x, y] = m.elbow_px;
    check("elbow_box_px", Math.hypot(x - clamp(x, l, r), y - clamp(y, t, b)), 12, 0);
  }
  if (opt.avoid_mouth) check("mouth_clearance_px", Math.max(0, -m.mouth_clearance_px), 8, 0);
  for (const key of ["finger_gap_px", "elbow_clearance_px", "forearm_ratio"]) {
    const min = opt["min_" + key];
    if (min != null) check(key, Math.max(0, min - m[key]), key === "forearm_ratio" ? 0.12 : 8, 0);
  }
  if (opt.max_hand_scale != null) check("hand_scale", Math.max(0, m.hand_scale - opt.max_hand_scale), 0.05, 0);
  return { misses, cost };
}

// Redistribute twist without changing the wrist position or the world orientation of the hand.
function balance(r, s) {
  const upper = "upperarm_" + s, lower = "lowerarm_" + s, wrist = "hand_" + s, middle = "middle_01_" + s;
  const u = r.direction(upper, lower), f = r.direction(lower, wrist), bend = u.clone().cross(f);
  if (bend.length() > 0.25) {
    const rest = r.rest[lower].clone().cross(r.rest[wrist]).normalize().applyQuaternion(r.rotation(upper));
    const delta = turn(u, signed(rest, bend.normalize(), u));
    r.rotate(upper, delta);
    r.rotate(lower, delta.invert());
  }
  const basis = r.rotation(lower);
  const ref = r.rest["pinky_01_" + s].clone().cross(r.rest["index_01_" + s]).normalize().applyQuaternion(basis);
  const from = ref.applyQuaternion(between(r.rest[middle].clone().applyQuaternion(basis), f));
  const to = r.palm(s).multiplyScalar(s === "l" ? 1 : -1).applyQuaternion(between(r.direction(wrist, middle), f));
  const delta = turn(f, signed(from, to, f));
  r.rotate(lower, delta);
  r.rotate(wrist, delta.invert());
}

export class HandSearch {
  constructor(edit, view, args) {
    this.edit = edit;
    this.view = view;
    this.rig = edit.rig;
    this.summary = {};
    this.hands = new Map();
    for (const opt of args.hands || []) {
      if (this.hands.has(opt.hand)) throw new Error("Provide one intent per hand.");
      for (const dir of [opt.palm_normal, opt.finger_direction]) if (dir && !vector(dir).lengthSq()) throw new Error("Use nonzero hand directions.");
      const box = opt.elbow_box_px;
      if (box && (box[0] >= box[2] || box[1] >= box[3])) throw new Error("Use [left, top, right, bottom] for the elbow box.");
      this.hands.set(opt.hand, opt);
    }
    this.checks = [...(args.contacts || [])];
    const add = (name, target) => {
      const s = name.at(-1), from = "hand_" + s;
      if (!handBones(s).includes(name) || target === from || handBones(s).includes(target)) return;
      if (!this.checks.some(c => c.from === from && c.against === target && c.whole_hand)) {
        this.checks.push({ from, against: target, whole_hand: true });
      }
    };
    for (const g of edit.goals) {
      if (g.contact) add(g.name, g.target);
      if (g.limb?.startsWith("hand_") && g.chain.includes(g.limb)) {
        const s = g.limb.at(-1);
        if (!this.hands.has(s)) this.hands.set(s, { hand: s });
      }
    }
    for (const f of edit.fingers) if (f.against) add(f.tip, f.against);
    for (const s of this.hands.keys()) for (const g of edit.goals) {
      const arm = ["hand_" + s, "lowerarm_" + s, "upperarm_" + s];
      if (arm.some(n => g.chain.includes(n)) && !arm.every(n => g.chain.includes(n))) {
        throw new Error("Hand search needs a movable wrist, elbow and shoulder on related goals.");
      }
    }
  }

  contacts() {
    const reports = this.checks.map(c => this.rig.contact(c));
    for (const s of this.hands.keys()) {
      for (const [from, against] of [["lowerarm_" + s, "spine_02"], ["hand_" + s, "spine_02"], ["hand_" + s, "head"]]) {
        reports.push(this.rig.contact({ from, against, whole_hand: from.startsWith("hand_") }, 1.6));
      }
    }
    return reports;
  }

  goalCost() {
    let cost = 0;
    for (const g of this.edit.goals) {
      const p = this.rig.at(g.point), delta = p.distanceTo(this.edit.destination(g)) * CM;
      cost += 10 * (delta / Math.max(0.02, g.tolerance)) ** 2;
      if (g.direction) cost += (p.sub(this.rig.point(g.limb)).angleTo(g.direction) / (2 * RAD)) ** 2;
    }
    return cost;
  }

  search(s, opt) {
    const r = this.rig, saved = snapshot(r.bones);
    const hand = "hand_" + s, base = r.point("upperarm_" + s), w = r.point(hand), e = r.point("lowerarm_" + s);
    const d = r.direction(hand, "middle_01_" + s), axis = w.clone().sub(base).normalize();
    const freedom = (opt.rotation_freedom_deg ?? 50) * RAD, elbow = (opt.elbow_freedom_deg ?? 20) * RAD;
    const aim = new Quaternion();
    if (opt.finger_direction) aim.rotateTowards(between(d, vector(opt.finger_direction)), freedom);
    const direction = d.applyQuaternion(aim);
    const angles = new Set([0]);
    if (opt.palm_normal) {
      const a = slide(r.palm(s).applyQuaternion(aim), direction), b = slide(vector(opt.palm_normal), direction);
      angles.add(clamp(signed(a, b, direction), -freedom, freedom));
    }
    for (let i = -4; i <= 4; i++) angles.add(i * freedom / 4);
    const arcs = elbow ? [0, -elbow, elbow, -elbow / 2, elbow / 2] : [0];
    const goal = this.edit.goals.find(g => g.limb === hand);
    const shortlist = [], before = metrics(this.view, s), initial_comfort = arm(r, s);
    const load = state => { restore(r.bones, state); r.refresh(); };
    for (const angle of angles) for (const arc of arcs) {
      load(saved);
      const pole = e.clone().sub(base).applyQuaternion(turn(axis, arc)).add(base);
      r.rotate(hand, turn(direction, angle).multiply(aim));
      const target = goal ? this.edit.destination(goal).sub(r.at(goal.point)).add(w) : w;
      this.edit.reach(hand, target, pole, true);
      balance(r, s);
      const composition = constraints(metrics(this.view, s), opt);
      const loadReport = arm(r, s), drift = r.point(hand).distanceTo(w) * CM, bend = r.point("lowerarm_" + s).distanceTo(e) * CM;
      const score = this.goalCost() + 0.002 * (drift ** 2 + bend ** 2) + 0.08 * (angle ** 2 + arc ** 2)
        + 4 * (opt.comfort_weight ?? 0.8) * loadReport.cost + 100000 * loadReport.blocked.length
        + composition.cost + 8000 * composition.misses.length;
      shortlist.push({ state: snapshot(r.bones), score, angle, arc, drift, bend });
    }
    // Only competitive candidates need expensive skin measurements.
    let checked = 0, best, limit = Infinity;
    for (const entry of shortlist.sort((a, b) => a.score - b.score)) {
      if (checked >= 6 || entry.score >= limit) break;
      load(entry.state);
      let score = entry.score;
      for (const hit of this.contacts()) if (!hit.met) score += 20000 + Math.abs(hit.gap_cm ?? 5);
      if (!this.edit.evaluate().met) score += 30000;
      checked++;
      if (score < limit) { limit = score; best = entry; }
    }
    if (!best) throw new Error("No finite arm configuration.");
    load(best.state);
    this.summary[s] = { candidates: shortlist.length, mesh_checked: checked, roll_change_deg: round(best.angle / RAD, 1),
      elbow_orbit_deg: round(best.arc / RAD, 1), wrist_shift_cm: round(best.drift), elbow_shift_cm: round(best.bend), before, initial_comfort };
  }

  run() {
    for (const [s, opt] of this.hands) this.search(s, opt);
  }

  feedback(locks, frame, enforceMargins) {
    const report = this.edit.evaluate();
    Object.assign(report, { comfort: comfort(this.rig), screen: {}, search: this.summary, contacts: this.contacts(), locks, frame });
    const fail = text => { report.warnings.push(text); report.met = false; };
    for (const s of sides) {
      const m = report.screen[s] = metrics(this.view, s);
      if (this.hands.has(s)) {
        m.unmet = constraints(m, this.hands.get(s)).misses;
        if (m.unmet.length) fail(s + " hand targets missed: " + m.unmet.join(", "));
      }
    }
    if (report.comfort.strained.length) report.warnings.push("Review joint tension: " + report.comfort.strained.join(", "));
    if (report.comfort.blocked.length) fail("Outside staging limits: " + report.comfort.blocked.join(", "));
    for (const hit of report.contacts) if (!hit.met) fail("Check surface gap: " + hit.bones.join(" / "));
    if (locks.moved.length) fail("Locked pose changed: " + locks.moved.join(", "));
    if (enforceMargins && !frame.margins_met) fail("The silhouette crosses a requested margin.");
    const issue = armIssue(this.rig);
    if (issue) fail(issue);
    return report;
  }
}

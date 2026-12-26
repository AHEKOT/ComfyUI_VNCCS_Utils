import test from "node:test";
import assert from "node:assert/strict";
import { createScene } from "./helpers/pose_studio_scene.mjs";
import { PoseSurface, RAD } from "../web/unicanvas/mcp_pose_surface.mjs";
import { PoseEdit, fullPose, rememberLocks } from "../web/unicanvas/mcp_pose_edit.mjs";
import { HandSearch } from "../web/unicanvas/mcp_pose_search.mjs";
import { PoseView } from "../web/unicanvas/mcp_pose_view.mjs";

function mannequin() {
  const { viewer } = createScene({ skinned: true });
  viewer.skinnedMesh.position.set(1.5, -0.3, 2);
  viewer.skinnedMesh.scale.setScalar(1.4);
  viewer.skinnedMesh.rotation.y = 0.1;
  const rig = new PoseSurface(viewer);
  const view = new PoseView(rig, { width: 640, height: 1024 }, {
    position: viewer.camera.position.toArray(), target: viewer.orbit.target.toArray(), fov: viewer.camera.fov,
  });
  return { rig, view, viewer, patch: edit => new PoseEdit(rig, edit, viewer.THREE) };
}

test("skin anchors track the posed body independently of the character transform", () => {
  const { rig, view, viewer, patch } = mannequin();
  const original = viewer.getPose();
  view.arrange({ auto_frame: true });
  const pick = view.pick(view.project(rig.point("head")).px);
  assert.equal(pick.bone, "head");
  const p = rig.at(pick.anchor);
  assert.ok(p.distanceTo(rig.point("head")) > 0.1);
  const distance = rig.region("head", 3);
  const normal = rig.triangle(pick.anchor.triangle).getNormal(new viewer.THREE.Vector3());
  assert.ok(distance(p.clone().addScaledVector(normal, 0.005)) > 0);
  assert.ok(distance(p.clone().addScaledVector(normal, -0.005)) < 0);
  const locks = rememberLocks(rig, { points: [pick.anchor], chains: ["foot_l"] });
  patch({ local: { head: [0, 15, 0] } });
  assert.ok(rig.at(pick.anchor).distanceTo(p) > 0.05);
  assert.deepEqual(locks().moved, ["head"]);
  assert.deepEqual(viewer.getPose(), original);
  assert.throws(() => rig.at({ ...pick.anchor, weights: [1, 1, 0] }), /weights/);
  assert.throws(() => view.pick([-1, 0]), /inside/);
});

test("pins precede pelvis shifts and only the allowed limb and fingers move", () => {
  const { rig, patch } = mannequin();
  const fixed = rememberLocks(rig, { points: [{ bone: "foot_l" }] });
  const wrist = rig.bone("hand_r").quaternion.clone();
  const tip = rig.at({ tip: "index_03_r" });
  const result = patch({ shift_cm: [0, -1.5, 0], roll_deg: { l: 8 },
    goals: [{ point: { bone: "foot_l" }, joints: ["thigh_l", "calf_l"], pole_cm: [10, -40, 45] }],
    fingers: [{ tip: "index_03_r", curl: 0.8, spread: 0.1, against: "head" }] }).evaluate();
  assert.ok(result.goals[0].error_cm < 0.01);
  assert.deepEqual(fixed().moved, []);
  assert.ok(wrist.equals(rig.bone("hand_r").quaternion));
  assert.ok(tip.distanceTo(rig.at({ tip: "index_03_r" })) > 0.2);
  assert.equal(result.fingers[0].travel, 1);
  assert.equal(result.fingers[0].met, false);
  assert.equal(result.met, false);
  assert.throws(() => patch({ goals: [{ point: { bone: "foot_l" }, joints: ["hand_r"] }] }), /parent chain/);
  assert.throws(() => patch({ fingers: [{ tip: "hand_l" }] }), /distal/);
});

test("hand intent limits, skin contact and frame margins are evaluated on the candidate", () => {
  const { rig, patch, view } = mannequin();
  fullPose(rig, { head: [0, 5, 0] });
  const locks = rememberLocks(rig, { chains: ["hand_l"] });
  const search = new HandSearch(patch({}), view, { hands: [{ hand: "r", min_finger_gap_px: 2000,
    rotation_freedom_deg: 0, elbow_freedom_deg: 0 }], contacts: [{ from: "hand_r", against: "head",
    gap_cm: 0.3, whole_hand: true, parts: ["thumb", "palm"], min_area_cm2: 1 }] });
  search.run();
  const frame = view.arrange({ margin_top: 0.13, margin_bottom: 0.07 });
  const feedback = search.feedback(locks(), frame, true);
  assert.equal(feedback.met, false);
  assert.equal(feedback.search.r.candidates, 1);
  assert.ok(feedback.screen.r.unmet.includes("finger_gap_px"));
  assert.deepEqual(feedback.contacts[0].missing_parts, ["thumb", "palm"]);
  assert.equal(feedback.contacts[0].gap_cm, null);
  assert.equal(frame.margins_met, true);
  assert.ok(frame.margins_px[1] >= frame.height * 0.13 - 0.5);
  assert.deepEqual(feedback.locks.moved, []);
  assert.ok(Math.abs(rig.bone("head").rotation.y / RAD - 5) < 1e-6);
});

test("a missed hand target or a joint outside staging limits cannot produce positive feedback", () => {
  const { rig, patch, view } = mannequin();
  const search = new HandSearch(patch({ local: { head: [85, 0, 0] }, goals: [{
    point: { bone: "hand_l" }, to: { cm: [200, 100, 50] }, joints: ["upperarm_l", "lowerarm_l"],
  }] }), view, {});
  search.run();
  const result = search.feedback(rememberLocks(rig)(), view.arrange(), false);
  assert.equal(result.met, false);
  assert.ok(result.comfort.blocked.includes("body.head"));
  assert.ok(result.goals[0].error_cm > 100);
});

test("world-space placement and picks survive a large offset bbox that differs from the pose rect", () => {
  const { rig, view } = mannequin();
  const bbox = { x: -80001, y: 125000, width: 14021, height: 7183 };
  const rect = { x: -78321, y: 124313, width: 9753, height: 8236 };
  const shot = new PoseView(rig, rect, view.viewport(), {}, bbox);
  const region = { x: -72451, y: 126500, width: 4351, height: 3851 };
  const frame = shot.arrange({ region });
  const [l, t, r, b] = frame.bounds_px;
  assert.ok(Math.abs((l + r) * bbox.width / frame.width / 2 + bbox.x - (region.x + region.width / 2)) < 1);
  assert.ok(Math.abs((t + b) * bbox.height / frame.height / 2 + bbox.y - (region.y + region.height / 2)) < 1);
  assert.ok(frame.width < bbox.width);
  const head = shot.project(rig.point("head")).px;
  assert.equal(shot.pick(head).bone, "head");
  const reopened = new PoseView(rig, rect, shot.viewport(), {}, bbox);
  assert.deepEqual(reopened.project(rig.point("head")).px, head);
  const native = new PoseView(rig, rect, shot.viewport());
  const local = native.pixel(rig.point("head"));
  assert.ok(Math.abs(rect.x + local.x * rect.width / native.size.x - bbox.x - head[0] * bbox.width / frame.width) < 1);
  assert.ok(Math.abs(rect.y + local.y * rect.height / native.size.y - bbox.y - head[1] * bbox.height / frame.height) < 1);
});

test("visible content determines how much space is available on the canvas", () => {
  const { rig, view } = mannequin();
  const bbox = { x: -300, y: 1250, width: 900, height: 900 };
  function place(emptyWidth, mirror) {
    const data = new Uint8ClampedArray(80 * 80 * 4);
    for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) {
      if ((mirror ? 79 - x : x) >= emptyWidth) data[(y * 80 + x) * 4 + 3] = 255;
    }
    const shot = new PoseView(rig, bbox, view.viewport());
    return shot.arrange({}, { width: 80, height: 80, data });
  }
  const left = place(40, false), right = place(40, true), narrow = place(12, false);
  assert.ok(left.bounds_px[2] <= 451);
  assert.ok(right.bounds_px[0] >= 449);
  assert.ok(narrow.fill_y < left.fill_y);
});

test("intentional cropping is allowed while explicit margins remain constraints", () => {
  const { rig, view, patch } = mannequin();
  const search = new HandSearch(patch({}), view, { hands: [{ hand: "r" }] });
  const frame = view.arrange({ region: { x: -500, y: 0, width: 1640, height: 3000 } });
  assert.equal(frame.clipped, true);
  assert.equal(search.feedback(rememberLocks(rig)(), frame, true).met, true);
  const limited = view.arrange({ auto_frame: false, margin_bottom: 0.1 });
  assert.equal(search.feedback(rememberLocks(rig)(), limited, true).met, false);
});

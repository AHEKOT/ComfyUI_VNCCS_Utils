// PoseScript joint order follows SMPL-H's 22 body and 30 hand joints.
const BODY_JOINTS = [
    "pelvis", "thigh_l", "thigh_r", "spine_01", "calf_l", "calf_r", "spine_02",
    "foot_l", "foot_r", "spine_03", "ball_l", "ball_r", "neck_01", "clavicle_l",
    "clavicle_r", "head", "upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "hand_l", "hand_r",
];
const SIDES = ["l", "r"];
const DIGITS = ["index", "middle", "pinky", "ring", "thumb"];
const JOINTS = BODY_JOINTS.concat(SIDES.flatMap(side => DIGITS.flatMap(digit =>
    [1, 2, 3].map(segment => `${digit}_0${segment}_${side}`),
)));
const PARENTS = [
    -1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19,
    20, 22, 23, 20, 25, 26, 20, 28, 29, 20, 31, 32, 20, 34, 35,
    21, 37, 38, 21, 40, 41, 21, 43, 44, 21, 46, 47, 21, 49, 50,
];
const FLOOR_JOINTS = ["foot_l", "foot_r", "ball_l", "ball_r", "calf_l", "calf_r"];

function armAndHandBasis(THREE, restPoints) {
    const basis = new Map();
    const direction = (from, to) => restPoints.get(to).clone().sub(restPoints.get(from)).normalize();
    for (const side of SIDES) {
        const outward = new THREE.Vector3(side === "l" ? 1 : -1, 0, 0);
        const arm = [`upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`, `middle_01_${side}`];
        for (let i = 0; i < arm.length - 1; i++) {
            basis.set(arm[i], new THREE.Quaternion().setFromUnitVectors(outward, direction(arm[i], arm[i + 1])));
        }
        const palm = basis.get(`hand_${side}`);
        const palmOutward = outward.clone().applyQuaternion(palm);
        for (const digit of DIGITS) {
            const first = `${digit}_01_${side}`, second = `${digit}_02_${side}`, third = `${digit}_03_${side}`;
            basis.set(first, new THREE.Quaternion().setFromUnitVectors(palmOutward, direction(first, second)).multiply(palm));
            basis.set(second, new THREE.Quaternion().setFromUnitVectors(palmOutward, direction(second, third)).multiply(palm));
            basis.set(third, basis.get(second));
        }
    }
    return basis;
}

export function retargetPromptPose(THREE, rig, rotations, prompt) {
    if (!Array.isArray(rotations) || rotations.length !== JOINTS.length
        || rotations.some(matrix => !Array.isArray(matrix) || matrix.length !== 3
            || matrix.some(row => !Array.isArray(row) || row.length !== 3 || !row.every(Number.isFinite)))) {
        throw new Error("PoseScript returned invalid joint rotations.");
    }

    const restPoints = new Map();
    for (const { name, parent, position } of rig) {
        const point = position.clone();
        if (parent) point.add(restPoints.get(parent));
        restPoints.set(name, point);
    }
    if (!restPoints.has("Root") || JOINTS.some(name => !restPoints.has(name))) {
        throw new Error("Pose Studio's MakeHuman skeleton is incomplete.");
    }
    const basis = armAndHandBasis(THREE, restPoints);
    const amassToStudio = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    const smplWorld = [];
    const studioWorld = new Map();
    for (let i = 0; i < JOINTS.length; i++) {
        const [x, y, z] = rotations[i];
        const matrix = new THREE.Matrix4().set(...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1);
        const local = new THREE.Quaternion().setFromRotationMatrix(matrix).normalize();
        const parent = i === 0 ? amassToStudio : smplWorld[PARENTS[i]];
        const world = parent.clone().multiply(local);
        smplWorld.push(world);
        const restBasis = basis.get(JOINTS[i]);
        studioWorld.set(JOINTS[i], restBasis ? world.clone().multiply(restBasis.clone().invert()) : world);
    }

    const identity = new THREE.Quaternion();
    const posedPoints = new Map();
    const posedRotations = new Map();
    const bones = {};
    for (const { name, parent, position } of rig) {
        const parentRotation = posedRotations.get(parent) || identity;
        const point = position.clone().applyQuaternion(parentRotation);
        if (parent) point.add(posedPoints.get(parent));
        posedPoints.set(name, point);

        const world = studioWorld.get(name);
        posedRotations.set(name, world || parentRotation);
        if (world) {
            const local = parentRotation.clone().invert().multiply(world).normalize();
            const euler = new THREE.Euler().setFromQuaternion(local, "XYZ");
            bones[name] = [euler.x, euler.y, euler.z].map(radians => THREE.MathUtils.radToDeg(radians));
        }
    }

    // Preserve the neutral floor level using the lowest ankle, toe or knee.
    const floor = points => Math.min(...FLOOR_JOINTS.map(name => points.get(name).y));
    const root = restPoints.get("Root").clone();
    root.y += floor(restPoints) - floor(posedPoints);
    return { type: "single_pose", prompt, bones, bonePositions: { Root: root.toArray() } };
}

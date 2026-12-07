const finite = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);
const isRotation = value => Array.isArray(value) && value.length === 3 && value.every(row => finite(row, 3));
// Mirrored vertices around the tragus in the bundled MakeHuman base topology.
const EAR_VERTICES = [12284, 12285, 12272, 5687, 5688, 5675];
// Big toe, small toe, and heel on each side of the same base topology.
const SOLE_VERTICES = { l: [17978, 13179, 16760], r: [16608, 6583, 15456] };

export function retargetSAMBody(viewer, data) {
    const { THREE, bones, boneList, initialBoneStates } = viewer;
    const { joint_coords: joints, rest_joint_coords: restJoints, joint_rotations: rotations,
        rest_joint_rotations: restRotations, canonical_keypoints_3d: landmarks } = data;
    if (![joints, restJoints].every(points => points?.length === 127 && points.every(point => finite(point, 3)))
        || ![rotations, restRotations].every(values => values?.length === 127 && values.every(isRotation))) return null;

    const { Vector3, Quaternion, Matrix4, MathUtils } = THREE;
    const vector = value => new Vector3().fromArray(value);
    const positions = viewer.skinnedMesh.geometry.getAttribute("position");
    const vertex = index => new Vector3().fromBufferAttribute(positions, index);
    const matrix = rows => new Matrix4().set(...rows[0], 0, ...rows[1], 0, ...rows[2], 0, 0, 0, 0, 1);
    const rest = name => vector(bones[name].userData.headPos);
    const restOffset = name => initialBoneStates[name].position;
    const delta = rotations.map((rows, i) =>
        new Quaternion().setFromRotationMatrix(matrix(rows).multiply(matrix(restRotations[i]).transpose())).normalize());
    const source = joints.map(vector);
    const sourceCenter = source[2].clone().lerp(source[18], 0.5);
    const center = rest("thigh_l").lerp(rest("thigh_r"), 0.5);
    const chains = [
        ["upperarm_l", "lowerarm_l", "hand_l", 75, 76, 78],
        ["upperarm_r", "lowerarm_r", "hand_r", 39, 40, 42],
        ["thigh_l", "calf_l", "foot_l", 2, 3, 4],
        ["thigh_r", "calf_r", "foot_r", 18, 19, 20],
    ];
    const ratios = chains.flatMap(([a, b, c, i, j, k]) => [
        rest(a).distanceTo(rest(b)) / source[i].distanceTo(source[j]),
        rest(b).distanceTo(rest(c)) / source[j].distanceTo(source[k]),
    ]).sort((a, b) => a - b);
    const scale = (ratios[3] + ratios[4]) / 2;
    if (!ratios.every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(scale)) return null;
    const mapPoint = point => point.clone().sub(sourceCenter).multiplyScalar(scale).add(center);
    const target = source.map(mapPoint);
    const rotationsByBone = new Map();
    const offsets = new Map();
    const state = name => {
        const parent = bones[name].parent;
        const origin = parent?.isBone ? state(parent.name) : { point: new Vector3(), rotation: new Quaternion() };
        return {
            point: (offsets.get(name) || restOffset(name)).clone().applyQuaternion(origin.rotation).add(origin.point),
            rotation: rotationsByBone.get(name) || origin.rotation,
        };
    };
    const locate = (name, point) => {
        const parent = state(bones[name].parent.name);
        offsets.set(name, point.clone().sub(parent.point).applyQuaternion(parent.rotation.clone().invert()));
    };
    const difference = (to, from) => to.clone().sub(from);
    const basis = (sideways, along) => {
        along.normalize();
        sideways.addScaledVector(along, -sideways.dot(along)).normalize();
        return new Matrix4().makeBasis(sideways, along, sideways.clone().cross(along));
    };
    const aim = (name, axis, direction, basis) => {
        const from = axis.clone().applyQuaternion(basis).normalize();
        const to = direction.clone().normalize();
        const swing = new Quaternion().setFromUnitVectors(from, to);
        rotationsByBone.set(name, swing.multiply(basis));
    };
    const boundedLength = (offset, targetLength, flex) => {
        const length = offset.length();
        return MathUtils.clamp(targetLength, length * (1 - flex), length * (1 + flex));
    };
    const linkTo = (name, end, point, basis, flex) => {
        const axis = restOffset(end);
        const direction = difference(point, state(name).point);
        aim(name, axis, direction, basis);
        offsets.set(end, axis.clone().setLength(boundedLength(axis, direction.length(), flex)));
    };

    rotationsByBone.set("pelvis", delta[1]);
    locate("pelvis", center.clone().add(difference(rest("pelvis"), center).applyQuaternion(delta[1])));
    rotationsByBone.set("spine_01", delta[34]);
    rotationsByBone.set("spine_02", delta[34].clone().slerp(delta[35], 0.5));
    rotationsByBone.set("spine_03", delta[37]);

    // The MakeHuman spine pivots sit lower than the MHR thoracic pivots.
    // Align the complete torso to its base-of-neck anchor in a single solve.
    const waist = state("spine_01").point;
    const torso = difference(state("neck_01").point, waist);
    const sourceTorso = difference(target[110], waist);
    const torsoSwing = new Quaternion().setFromUnitVectors(torso.clone().normalize(), sourceTorso.clone().normalize());
    const torsoScale = MathUtils.clamp(sourceTorso.length() / torso.length(), 0.90, 1.10);
    for (const name of ["spine_01", "spine_02", "spine_03"]) {
        rotationsByBone.set(name, torsoSwing.clone().multiply(rotationsByBone.get(name)));
    }
    for (const name of ["spine_02", "spine_03", "neck_01", "clavicle_l", "clavicle_r"]) {
        const offset = restOffset(name).clone();
        offset.y *= torsoScale;
        offsets.set(name, offset);
    }

    let headRotation = delta[113];
    let headTarget = target[113];
    const { left_eye_front: leftEye, right_eye_front: rightEye } = viewer.modelLandmarks || {};
    if (finite(leftEye, 3) && finite(rightEye, 3) && finite(landmarks?.[1], 3) && finite(landmarks?.[2], 3)) {
        const restEye = vector(leftEye).lerp(vector(rightEye), 0.5);
        const sourceEye = vector(landmarks[1]).lerp(vector(landmarks[2]), 0.5);
        let anchor = { rest: restEye, source: sourceEye };
        if (positions.count > EAR_VERTICES[1] && finite(landmarks[3], 3) && finite(landmarks[4], 3)) {
            const restEar = new Vector3();
            for (const index of EAR_VERTICES) restEar.add(vertex(index));
            restEar.divideScalar(EAR_VERTICES.length);
            const sourceEar = vector(landmarks[3]).lerp(vector(landmarks[4]), 0.5);
            const sourceBasis = basis(difference(vector(landmarks[1]), vector(landmarks[2])), difference(sourceEye, sourceEar));
            const restBasis = basis(difference(vector(leftEye), vector(rightEye)), difference(restEye, restEar));
            headRotation = new Quaternion().setFromRotationMatrix(sourceBasis.multiply(restBasis.transpose())).normalize();
            anchor = { rest: restEye.clone().lerp(restEar, 0.25), source: sourceEye.clone().lerp(sourceEar, 0.25) };
        }
        const offset = anchor.rest.sub(rest("head")).applyQuaternion(headRotation);
        headTarget = mapPoint(anchor.source).sub(offset);
    }
    rotationsByBone.set("head", headRotation);

    const fitChain = (a, b, c, middle, end, upperRotation, lowerRotation, upperFlex, lowerFlex) => {
        const start = state(a).point;
        const upper = restOffset(b);
        const lower = restOffset(c);
        const upperLength = boundedLength(upper, start.distanceTo(middle), upperFlex);
        const lowerLength = boundedLength(lower, middle.distanceTo(end), lowerFlex);
        const axis = difference(end, start);
        const reach = axis.length();
        if (reach < 1e-5) axis.copy(upper).applyQuaternion(upperRotation);
        const length = MathUtils.clamp(reach, Math.abs(upperLength - lowerLength) + 1e-5, upperLength + lowerLength - 1e-5);
        axis.normalize();
        const along = (upperLength ** 2 - lowerLength ** 2 + length ** 2) / (2 * length);
        const height = Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2));
        const pole = difference(middle, start);
        pole.addScaledVector(axis, -pole.dot(axis));
        if (pole.lengthSq() < 1e-10) {
            pole.copy(upper).applyQuaternion(upperRotation);
            pole.addScaledVector(axis, -pole.dot(axis));
        }
        if (pole.lengthSq() < 1e-10) {
            pole.crossVectors(axis, Math.abs(axis.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0));
        }
        const toMiddle = axis.clone().multiplyScalar(along).add(pole.setLength(height));
        const toEnd = axis.clone().multiplyScalar(length).sub(toMiddle);
        aim(a, upper, toMiddle, upperRotation);
        aim(b, lower, toEnd, lowerRotation);
        offsets.set(b, upper.clone().setLength(upperLength));
        offsets.set(c, lower.clone().setLength(lowerLength));
    };
    // First place the neck socket on the shaped neck radius around the face
    // anchor. Then let the upper torso reach that socket in the native bend plane.
    const neckSocket = headTarget.clone().add(difference(target[110], headTarget).setLength(restOffset("head").length()));
    fitChain("spine_03", "neck_01", "head", neckSocket, headTarget,
        rotationsByBone.get("spine_03"), delta[110], 0.12, 0);

    let faceContact = null;
    const nose = viewer.modelLandmarks?.nose;
    if (finite(nose, 3) && finite(landmarks?.[0], 3) && finite(landmarks?.[1], 3) && finite(landmarks?.[2], 3)) {
        const sourceNose = mapPoint(vector(landmarks[0]));
        const posedNose = vector(nose).sub(rest("head")).applyQuaternion(headRotation).add(state("head").point);
        const radius = vector(landmarks[1]).distanceTo(vector(landmarks[2])) * scale * 0.42;
        faceContact = { point: sourceNose, correction: posedNose.sub(sourceNose), radius };
    }

    const fitted = {};
    for (const [side, arm, leg] of [["l", 74, 2], ["r", 38, 18]]) {
        const name = part => `${part}_${side}`;
        const [clavicle, upper, lower, hand, thigh, calf, foot, ball] = [
            "clavicle", "upperarm", "lowerarm", "hand", "thigh", "calf", "foot", "ball",
        ].map(name);
        linkTo(clavicle, upper, target[arm + 1], delta[arm], 0.18);
        fitChain(upper, lower, hand, target[arm + 2], target[arm + 4], delta[arm + 1], delta[arm + 2], 0.24, 0.24);
        const hip = state(thigh).point;
        const correction = difference(target[leg], hip).clampLength(0, restOffset(thigh).length() * 0.22);
        locate(thigh, hip.add(correction));
        fitChain(thigh, calf, foot, target[leg + 1], target[leg + 2], delta[leg], delta[leg + 1], 0.24, 0.24);

        const handOffset = difference(target[arm + 14], target[arm + 4]);
        const palm = basis(difference(target[arm + 18], target[arm + 6]), handOffset.clone());
        const restPalm = basis(difference(rest(name("index_01")), rest(name("pinky_01"))),
            difference(rest(name("middle_01")), rest(hand)));
        rotationsByBone.set(hand, new Quaternion().setFromRotationMatrix(palm.multiply(restPalm.transpose())).normalize());
        const handScale = MathUtils.clamp(handOffset.length() / restOffset(name("middle_01")).length(), 0.82, 1.18);
        for (const [finger, index] of [["pinky", 6], ["ring", 10], ["middle", 14], ["index", 18], ["thumb", 23]]) {
            const first = name(`${finger}_01`);
            offsets.set(first, restOffset(first).clone().multiplyScalar(handScale));
            const terminal = target[arm + index + 3];
            const touchesNose = faceContact && faceContact.point.distanceTo(terminal) < faceContact.radius;
            const correction = touchesNose ? faceContact.correction : new Vector3();
            for (let i = 0; i < 3; i++) {
                const current = name(`${finger}_0${i + 1}`);
                const point = target[arm + index + i + 1].clone().addScaledVector(correction, (i + 1) / 3);
                const rotation = delta[arm + index + i];
                if (i < 2) {
                    linkTo(current, name(`${finger}_0${i + 2}`), point, rotation, 0.14);
                } else {
                    const axis = difference(vector(bones[current].userData.tailPos), rest(current));
                    aim(current, axis, difference(point, state(current).point), rotation);
                }
            }
        }
        const soleIndex = side === "l" ? 15 : 18;
        const sourceSole = landmarks?.slice(soleIndex, soleIndex + 3);
        let footRotation = delta[leg + 4];
        if (SOLE_VERTICES[side].every(index => index < positions.count)
            && sourceSole?.length === 3 && sourceSole.every(point => finite(point, 3))) {
            const soleBasis = ([bigToe, smallToe, heel]) =>
                basis(difference(bigToe, smallToe), bigToe.clone().lerp(smallToe, 0.5).sub(heel));
            const sourceFoot = soleBasis(sourceSole.map(vector));
            const restFoot = soleBasis(SOLE_VERTICES[side].map(vertex));
            footRotation = new Quaternion().setFromRotationMatrix(sourceFoot.multiply(restFoot.transpose())).normalize();
        }
        rotationsByBone.set(foot, footRotation);
        // Only the source toe hinge flexes the MakeHuman toe fan. Copying the
        // source tip direction also copies the two rigs' different rest angles.
        const toeDelta = delta[leg + 4].clone().invert().multiply(delta[leg + 5]);
        const toeFlex = 2 * Math.atan2(toeDelta.x, toeDelta.w);
        const toeRotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), toeFlex);
        rotationsByBone.set(ball, rotationsByBone.get(foot).clone().multiply(toeRotation));

        for (const [group, end] of [["shoulder", upper], ["upper_arm", lower], ["forearm", hand], ["thigh", calf], ["shin", foot]]) {
            fitted[name(group)] = offsets.get(end).length() / restOffset(end).length() - 0.5;
        }
    }

    for (const bone of boneList) {
        const { rotation } = state(bone.name);
        const parent = bone.parent;
        bone.position.copy(offsets.get(bone.name) || restOffset(bone.name));
        bone.quaternion.copy(parent?.isBone ? state(parent.name).rotation.clone().invert().multiply(rotation) : rotation);
    }
    return { sourceCenter, center, scale, fitted };
}

import { PoseStudioWidget } from "../vnccs_pose_studio.js";
import { composePoseReference } from "../unicanvas/pose_state.mjs";
import { surface } from "./layers.mjs?v=20261212-tachie";

function setAPose(viewer) {
    viewer.resetPose();
    const position = name => viewer.bones[name].getWorldPosition(new viewer.THREE.Vector3());
    const right = position("upperarm_r"), left = position("upperarm_l");
    for (const side of ["l", "r"]) {
        const sign = Math.sign(left.x - right.x) * (side === "l" ? 1 : -1);
        for (const name of ["upperarm", "lowerarm"]) {
            const direction = new viewer.THREE.Vector3(sign * 0.68, -1, 0);
            if (!viewer._alignBoneWorldDirection(name + "_" + side, direction))
                throw new Error("Pose Studio could not position the arms.");
        }
    }
    viewer.updateIKEffectorPositions();
}

export function creatorMannequin(source, state) {
    // Earlier Flow versions stored only the dimensions and name for generated references.
    if (!source.created && !(source.width && state.name === "New character" && !state.library)) return null;
    const { age, sex } = state.character;
    const gender = sex === "male" ? 1 : sex === "female" ? 0 : NaN;
    return { age: Number(age), gender, signature: age + "|" + gender };
}

export async function captureAPose(reference, size, signal, report, creator) {
    const node = { id: "flow_" + Date.now(), size: [900, 740], widgets: [{ name: "pose_data", value: "{}" }] };
    const studio = new PoseStudioWidget(node, { embedded: true });
    Object.assign(studio.container.style, { position: "fixed", left: "-12000px", top: "0",
        width: "900px", height: "740px", visibility: "hidden", pointerEvents: "none" });
    studio.container.inert = true;
    document.body.append(studio.container);
    try {
        report("Loading Pose Studio");
        studio.applyCapturedImageSize(size.width, size.height);
        await studio.loadModel(false);
        signal.throwIfAborted();
        if (creator) studio.applyExternalCharacterCreatorValues(creator, { initial: true });
        await studio.awaitReadyForCompositeCapture();
        signal.throwIfAborted();
        report("Matching body proportions · SAM 3D Body");
        const blob = await (await fetch(reference, { signal })).blob();
        const pose = await studio.requestSAM3DPoseForImage(blob, { signal, fileName: "character.png" });
        signal.throwIfAborted();
        if (!await studio.applySAM3DProportionsToPoseManager(pose)) throw new Error("Could not fit body proportions.");
        await studio.awaitReadyForCompositeCapture();
        signal.throwIfAborted();
        const viewer = studio.viewer;
        setAPose(viewer);
        const f = viewer.computeModelFitFraming(size.width, size.height, 0, 0, 0.09);
        if (!f) throw new Error("Cannot fit the Pose Studio mannequin.");
        const image = viewer.capture(size.width, size.height, f.zoom, [255, 255, 255], f.offsetX, f.offsetY,
            0, 0, { hideReference: true });
        if (!image) throw new Error("Pose Studio capture failed.");
        return { ...size, image, positive: studio.generatePromptFromLights(studio.lightParams),
            ...(creator ? { creatorSignature: creator.signature } : {}) };
    } finally {
        studio.dispose();
        studio.container.remove();
    }
}

export async function poseInput(capture, reference, loadImage) {
    const layer = { pose: { character: { source: "upload", dataURL: reference } } };
    const image2 = await composePoseReference({ layers: [layer], _createCanvas: surface, loadImage }, layer, capture);
    // Older captures predate the stored Studio export.
    const positive = capture.positive ?? PoseStudioWidget.prototype.generatePromptFromLights.call(
        { exportParams: {} }, [], "");
    return { pose_edit: { image1: capture.image, image2: image2.toDataURL() }, positive };
}

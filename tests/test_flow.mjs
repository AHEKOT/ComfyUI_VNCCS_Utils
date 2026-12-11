import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../web/flow/layers.mjs";

test("Flow replaces the guide with a registered high-resolution portrait, retaining separate body layers", () => {
    const part = (name, x, y, width, height) => ({ name, rect: { x, y, width, height } });
    const result = assemble(
        [{ ...part("Guide", 25, 10, 50, 50), role: "head" }, part("Arms", 0, 50, 100, 80)],
        [part("Hair", 100, 50, 200, 100), part("Face", 150, 100, 100, 150)],
        [null, [part("Left hand", 0, 120, 10, 10), part("Right hand", 90, 120, 10, 10)]],
        { width: 100, height: 200 },
    );
    assert.equal(result.height, 800);
    assert.deepEqual(result.groups.flatMap(g => g.layers.map(l => [l.name, l.left, l.top])),
        [["Hair", 100, 40], ["Face", 150, 90], ["Left hand", 0, 480], ["Right hand", 360, 480]]);
});


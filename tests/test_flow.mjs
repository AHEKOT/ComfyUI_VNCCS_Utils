import test from "node:test";
import assert from "node:assert/strict";
import { assemble, labelLegs, splitPair } from "../web/flow/layers.mjs";

test("label separated legs by viewer side without moving pixels or guessing overlaps", () => {
    const parts = [{name:"Left Leg",rect:{x:60,width:20}}, {name:"Right Leg",rect:{x:15,width:20}}];
    labelLegs(parts);
    assert.deepEqual(parts.map(p => [p.name,p.rect.x]), [["Right Leg",60],["Left Leg",15]]);
    parts[0].rect.x = 10;
    labelLegs(parts);
    assert.equal(parts[0].name,"Right Leg");
});

function pixels(rows) {
    const width = rows[0].length, height = rows.length;
    const data = new Uint8ClampedArray(width * height * 4);
    for (const [i, mark] of [...rows.join("")].entries()) {
        if (mark !== ".") data.set([31, 98, 174, mark === "+" ? 6 : 255], i * 4);
    }
    return { data, width, height };
}

test("split grouped eye pixels by position, keeping detached marks and soft edges", () => {
    const source = pixels(["..#...#.........", "................", ".##+..####......", ".##....##......."]);
    const [left, right] = splitPair(source);
    assert.equal(left[2 * 4 + 3], 255);
    assert.equal(right[6 * 4 + 3], 255);
    assert.equal(right[(2 * source.width + 6) * 4 + 3], 255);
    for (let i = 0; i < source.data.length; i++) assert.equal(left[i] + right[i], source.data[i]);
});

test("keep empty, connected, stacked or ambiguous marks together", () => {
    for (const rows of [["...."], ["###...", "...###"], ["...###", "......", "...###"],
        ["#######...#", "#######...."]]) assert.equal(splitPair(pixels(rows)), null);
});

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


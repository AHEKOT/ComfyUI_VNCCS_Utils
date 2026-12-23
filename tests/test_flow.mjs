import test from "node:test";
import assert from "node:assert/strict";
import { assemble, hairTouchesFrame, labelLegs, planBodyHair, splitPair } from "../web/flow/layers.mjs";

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

test("hair clipping uses the portrait edges, ignoring crop boundaries and isolated alpha", () => {
    const frame = { width: 20, height: 20 };
    const rect = { x: 5, y: 5, width: 10, height: 10 };
    const lock = pixels(Array(5).fill("#####"));
    assert.equal(hairTouchesFrame(lock, rect, frame), false);
    for (const edge of [{ x: 0 }, { x: 10 }, { y: 0 }, { y: 10 }])
        assert.ok(hairTouchesFrame(lock, { ...rect, ...edge }, frame));
    assert.equal(hairTouchesFrame(pixels(["#####","#####","#####","++#++","..#.."]),
        { ...rect, y: 10 }, frame), false);
});

test("only cropped hair changes source, before computing the chin transform", () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    const part = (name, role = "part") => ({ name, role, rect, description: name });
    const plan = [part("Front Hair","head"), part("Head (Source Base)","head"), part("Shirt"),
        { ...part("Back Hair"), description: "Black hair, lengths below the shoulders only." }, part("Background","background")];
    for (const clipped of [["Back Hair"], ["Front Hair"], ["Front Hair","Back Hair"], []]) {
        const head = ["Front Hair","Head (Source Base)","Back Hair"].map(name =>
            clipped.includes(name) ? { ...part(name), clipped:true, rect:{...rect,height:500} } : part(name));
        const resolved = planBodyHair(plan, head);
        const hair = resolved.filter(p => p.role === "part" && p.name.endsWith("Hair"));
        assert.deepEqual(hair.map(p => p.name),clipped);
        for (const slot of hair) assert.doesNotMatch(slot.description, /lengths below/);
        const body = resolved.filter(p => p.role === "part" || p.name === "Head (Source Base)");
        const result = assemble(body, head, body.map(p => p.role === "head" ? null : [p]), rect);
        const layers = result.groups.flatMap(g => g.layers);
        for (const name of ["Front Hair","Back Hair"]) assert.equal(layers.filter(p => p.name === name).length,1);
        assert.ok(layers.every(p => p.height === 100));
        assert.equal(layers.at(-1).name,clipped.includes("Back Hair") ? "Back Hair" : "Shirt");
    }
});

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

test("only the body neck survives registration beneath the fabric and collar", () => {
    const rect = {x:0,y:0,width:50,height:50};
    const result = assemble([{name:"Head",role:"head",rect},{name:"Blouse",rect}],
        [{name:"Eyes",rect},{name:"Head (Source Base)",rect:{...rect,height:180}},{name:"Back Hair",rect}],
        [[{name:"Face Base",rect},{name:"Left Ear",rect},{name:"Right Ear",rect},{name:"Neck",rect:{...rect,height:180}}],
         ["Bow","Collar","Blouse","Neck"].map(name=>({name,rect}))],{width:100,height:200});
    assert.deepEqual(result.groups.map(g=>g.layers.map(l=>l.name)),
        [["Eyes","Face Base","Left Ear","Right Ear","Back Hair"],["Bow","Collar","Blouse","Neck"]]);
    assert.equal(result.groups[0].layers[0].height,50);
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


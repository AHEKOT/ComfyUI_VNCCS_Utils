/** All geometry is in full-body coordinates until the final PSD scale is known. */
export function surface(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

export function fitImage(image, width, height) {
    const out = surface(width, height);
    const scale = Math.min(width / image.width, height / image.height);
    const w = image.width * scale, h = image.height * scale;
    out.getContext("2d").drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
    return out;
}

function alphaBounds(canvas, threshold = 8) {
    const { width, height } = canvas;
    const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0, i = 3; y < height; y++) {
        for (let x = 0; x < width; x++, i += 4) {
            if (rgba[i] <= threshold) continue;
            left = Math.min(left, x); top = Math.min(top, y);
            right = Math.max(right, x); bottom = Math.max(bottom, y);
        }
    }
    return right < 0 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

// Identify the two main islands in a paired layer. Keep disconnected highlights
// and strokes with their side, even if the pair is off-center in the portrait.
export function splitPair({ data, width, height }) {
    const ids = new Int32Array(width * height);
    const queue = new Int32Array(ids.length);
    const islands = [null];
    let first, second;
    for (let start = 0; start < ids.length; start++) {
        if (ids[start] || data[4 * start + 3] <= 8) continue;
        const id = islands.length;
        let count = 1, sumX = 0, sumY = 0, minX = width, maxX = -1;
        queue[0] = start;
        ids[start] = id;
        for (let i = 0; i < count; i++) {
            const at = queue[i], x = at % width, y = Math.floor(at / width);
            sumX += x;
            sumY += y;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
                for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
                    const next = row * width + col;
                    if (ids[next] || data[4 * next + 3] <= 8) continue;
                    ids[next] = id;
                    queue[count++] = next;
                }
            }
        }
        const island = { x: sumX / count, y: sumY / count, count, minX, maxX };
        islands.push(island);
        if (!first || count > first.count) {
            second = first;
            first = island;
        } else if (!second || count > second.count) second = island;
    }

    // A lone eye with a speck or two vertically stacked strokes is not a pair.
    if (!second || second.count < first.count * 0.08) return null;
    const [left, right] = first.x < second.x ? [first, second] : [second, first];
    if (left.maxX >= right.minX || right.x - left.x <= Math.abs(right.y - left.y)) return null;
    const middle = (left.x + right.x) / 2;
    const sides = [new Uint8ClampedArray(data.length), new Uint8ClampedArray(data.length)];
    for (let i = 0; i < ids.length; i++) {
        const offset = i * 4;
        if (!data[offset + 3]) continue;
        const x = islands[ids[i]]?.x ?? i % width;
        const side = sides[x < middle ? 0 : 1];
        side[offset] = data[offset];
        side[offset + 1] = data[offset + 1];
        side[offset + 2] = data[offset + 2];
        side[offset + 3] = data[offset + 3];
    }
    return sides;
}

function cropLayer(canvas, box, spec, rect) {
    const { left, top, width, height } = box;
    const crop = surface(width, height);
    crop.getContext("2d").drawImage(canvas, left, top, width, height, 0, 0, width, height);
    const sx = rect.width / canvas.width, sy = rect.height / canvas.height;
    return {
        name: spec.name, role: spec.role, image: crop.toDataURL(),
        rect: { x: rect.x + left * sx, y: rect.y + top * sy, width: width * sx, height: height * sy },
    };
}

export function extractParts(image, spec, rect) {
    const canvas = surface(image.width, image.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    // Stacking several nearly transparent Ming backgrounds accumulates alpha.
    // Only the alignment guide should use the solid silhouette for its bounds.
    const box = alphaBounds(canvas, spec.role === "head" ? 64 : 8);
    if (!box) return [];
    if (spec.split) {
        const { left, top, width, height } = box;
        const sides = splitPair(ctx.getImageData(left, top, width, height));
        if (sides) {
            const area = { x: rect.x + left * rect.width / image.width, y: rect.y + top * rect.height / image.height,
                width: width * rect.width / image.width, height: height * rect.height / image.height };
            const part = surface(width, height);
            return sides.map((data, i) => {
                part.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
                const name = (i ? "Right " : "Left ") + spec.split;
                return cropLayer(part, alphaBounds(part), { ...spec, name }, area);
            });
        }
    }
    return [cropLayer(canvas, box, spec, rect)];
}

// Separate Ming slots can arrive reversed. Match splitPair's viewer-side
// convention only when the two silhouettes are unambiguously disjoint.
export function labelLegs(parts) {
    const left = parts.find(p => p.name === "Left Leg");
    const right = parts.find(p => p.name === "Right Leg");
    if (left && right && right.rect.x + right.rect.width <= left.rect.x) {
        [left.name, right.name] = [right.name, left.name];
    }
}

// Ming can leave the upper neck in the alignment head. Restore the two
// full-pose cutouts in a common coordinate system for the garment detail pass.
export async function upperBody(parent, guide, load) {
    const a = parent.rect, b = guide.rect;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    const width = Math.max(a.x + a.width, b.x + b.width) - x;
    const height = Math.max(a.y + a.height, b.y + b.height) - y;
    const canvas = surface(Math.ceil(width), Math.ceil(height));
    const context = canvas.getContext("2d");
    for (const layer of [guide, parent]) {
        const r = layer.rect;
        context.drawImage(await load(layer.image), r.x - x, r.y - y, r.width, r.height);
    }
    return { ...parent, rect: { x, y, width: canvas.width, height: canvas.height }, image: canvas.toDataURL() };
}

export const faceBase = "Head (Source Base)";

export function hairSlot(name) {
    if (/\b(?:back|rear) hair\b/i.test(name)) return "Back Hair";
    if (/\b(?:front hair|bangs|fringe)\b/i.test(name)) return "Front Hair";
}

// Work in the original portrait frame. A tightly cropped layer always touches
// its own border. Require a solid run continuing inward, not a stray alpha halo.
export function hairTouchesFrame({ data, width, height }, rect, frame) {
    const sx = width / rect.width, sy = height / rect.height;
    function crosses(gap, length, depth, start, along, inward) {
        const margin = Math.max(1, Math.round(depth * 0.005));
        if (gap > margin) return false;
        const run = Math.max(3, Math.ceil(length * 0.004));
        for (let d = 0; d <= margin - gap && d + 3 < depth; d++) {
            let count = 0;
            for (let i = 0; i < length; i++) {
                const p = start + d * inward + i * along;
                if (data[4 * p + 3] >= 96 && data[4 * (p + 3 * inward) + 3] >= 96) {
                    if (++count >= run) return true;
                } else count = 0;
            }
        }
        return false;
    }
    return crosses(Math.round(rect.y * sy), width, height, 0, 1, width) ||
        crosses(Math.round((frame.height - rect.y - rect.height) * sy), width, height, (height - 1) * width, 1, -width) ||
        crosses(Math.round(rect.x * sx), height, width, 0, width, 1) ||
        crosses(Math.round((frame.width - rect.x - rect.width) * sx), height, width, width - 1, width, -1);
}

export function checkHairMask(part, image, frame) {
    if (!hairSlot(part.name) || !frame) return;
    const ctx = surface(image.width, image.height).getContext("2d");
    ctx.drawImage(image, 0, 0);
    part.clipped = hairTouchesFrame(ctx.getImageData(0, 0, image.width, image.height), part.rect, frame);
}

// Resolve ownership after Head separation, when the actual masks are available.
// Preserve Tachie's slot order. Standard may only have a composite head guide.
export function planBodyHair(layers, head) {
    const plan = layers.map(layer => ({ ...layer }));
    for (const name of ["Front Hair", "Back Hair"]) {
        const front = name === "Front Hair";
        let slot = plan.find(p => hairSlot(p.name) === name);
        const masks = head.filter(p => hairSlot(p.name) === name);
        if (masks.length && !masks.some(p => p.clipped)) {
            // A long style can still fit in a wider portrait.
            if (slot?.role === "part") slot.role = "head";
            continue;
        }
        // A manually excluded or empty hair slot has no mask to measure.
        // In that case require positive evidence from the full-body inventory.
        if (!masks.length && (!slot || slot.role === "discard")) continue;
        const instruction = front
            ? "Complete front hair from the crown through the bangs to the ends of all foreground locks, over the face and clothing."
            : "Complete back hair from the crown behind the head and shoulders to the very tips, continuous behind the body.";
        if (!slot) {
            if (plan.length >= 16) throw new Error("Reserve a Body layer for " + name + " cropped in the portrait.");
            slot = { name, description: instruction };
            plan.splice(front ? plan.findIndex(p => p.role === "head") : plan.length - 1, 0, slot);
        } else if (!slot.description.startsWith(instruction)) {
            const caption = slot.role === "discard" ? "" : slot.description
                .replace(/^Front hair and side locks above the collar, excluding fabric and collar\.\s*/i, "")
                .replace(/,?\s*lengths below the shoulders only/i, "");
            slot.description = (instruction + " " + caption).trim().slice(0, 1024);
        }
        slot.role = "part";
        const composite = plan.find(p => p.role === "head" && /^head$/i.test(p.name));
        const exclusion = "Exclude " + name.toLowerCase() + ".";
        if (composite && !composite.description.includes(exclusion))
            composite.description = composite.description.slice(0, 1023 - exclusion.length) + " " + exclusion;
    }
    return plan;
}

export function portraitParts(head, details, body = []) {
    const replacements = new Set(body.filter(p => p.role === "part").map(p => hairSlot(p.name)).filter(Boolean));
    // The neck belongs to the full pose. Portrait exclusions must not affect registration either.
    return head.flatMap(p => p.name === faceBase && details?.length ? details : [p])
        .filter(p => p.role !== "discard" && !/^neck\b/i.test(p.name) && !replacements.has(hairSlot(p.name)));
}

export function assemble(body, head, children, size) {
    const guideIndex = body.findIndex(layer => layer.role === "head");
    const guide = body[guideIndex]?.rect;
    head = portraitParts(head, children[guideIndex], body);
    if (!guide || !head.length) throw new Error("Missing alignment head or portrait layers.");
    const bounds = head.map(layer => layer.rect);
    const x = Math.min(...bounds.map(r => r.x)), y = Math.min(...bounds.map(r => r.y));
    const width = Math.max(...bounds.map(r => r.x + r.width)) - x;
    const height = Math.max(...bounds.map(r => r.y + r.height)) - y;
    // A single similarity transform for every portrait part, anchored at the chin.
    const ratio = Math.min(guide.width / width, guide.height / height);
    const scale = Math.min(Math.max(1, 1 / ratio), 8192 / Math.max(size.width, size.height));
    const groups = body.map((parent, index) => {
        const portrait = parent.role === "head";
        const layers = portrait ? head : children[index];
        if (!layers?.length) throw new Error("Missing details for " + parent.name);
        return { name: parent.name, layers: layers.map((part, j) => {
            const r = part.rect;
            const left = portrait ? guide.x + guide.width / 2 + (r.x - x - width / 2) * ratio : r.x;
            const top = portrait ? guide.y + guide.height + (r.y - y - height) * ratio : r.y;
            const k = scale * (portrait ? ratio : 1);
            return { ...part, id: index + "-" + j, left: Math.round(left * scale), top: Math.round(top * scale),
                width: Math.max(1, Math.round(r.width * k)), height: Math.max(1, Math.round(r.height * k)) };
        }) };
    });
    return { groups, width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
}

export function psdDocument(composition, hidden, images) {
    const { groups, width, height } = composition;
    // Ming lists front to back. ag-psd takes bottom to top at both levels.
    const children = groups.slice().reverse().map(group => ({
        name: group.name, opened: true,
        children: group.layers.slice().reverse().map(layer => {
            const canvas = surface(layer.width, layer.height);
            canvas.getContext("2d").drawImage(images.get(layer.id), 0, 0, layer.width, layer.height);
            return { name: layer.name, left: layer.left, top: layer.top, hidden: hidden.includes(layer.id), canvas };
        }),
    }));
    const canvas = surface(width, height);
    const ctx = canvas.getContext("2d");
    for (const group of children) {
        for (const layer of group.children) {
            if (!layer.hidden) ctx.drawImage(layer.canvas, layer.left, layer.top);
        }
    }
    return { width, height, channels: 3, bitsPerChannel: 8, colorMode: 3, children, canvas };
}

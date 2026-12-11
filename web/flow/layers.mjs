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

function alphaBounds(canvas) {
    const { width, height } = canvas;
    const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0, i = 3; y < height; y++) {
        for (let x = 0; x < width; x++, i += 4) {
            if (rgba[i] <= 8) continue;
            left = Math.min(left, x); top = Math.min(top, y);
            right = Math.max(right, x); bottom = Math.max(bottom, y);
        }
    }
    return right < 0 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

export function cropLayer(image, spec, rect) {
    const canvas = surface(image.width, image.height);
    canvas.getContext("2d").drawImage(image, 0, 0);
    const box = alphaBounds(canvas);
    if (!box) throw new Error("Empty Ming layer: " + spec.name + ". Review its prompt.");
    const { left, top, width, height } = box;
    const crop = surface(width, height);
    crop.getContext("2d").drawImage(canvas, left, top, width, height, 0, 0, width, height);
    const sx = rect.width / image.width, sy = rect.height / image.height;
    return {
        name: spec.name, role: spec.role, image: crop.toDataURL(),
        rect: { x: rect.x + left * sx, y: rect.y + top * sy, width: width * sx, height: height * sy },
    };
}

export function assemble(body, head, children, size) {
    const guide = body.find(layer => layer.role === "head")?.rect;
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

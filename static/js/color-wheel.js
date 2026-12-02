export function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

export function hsvToRgb(h, s, v) {
    const hh = ((h % 360) + 360) % 360;
    const c = v * s;
    const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
    const m = v - c;

    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hh < 60) {
        r1 = c; g1 = x;
    } else if (hh < 120) {
        r1 = x; g1 = c;
    } else if (hh < 180) {
        g1 = c; b1 = x;
    } else if (hh < 240) {
        g1 = x; b1 = c;
    } else if (hh < 300) {
        r1 = x; b1 = c;
    } else {
        r1 = c; b1 = x;
    }

    return {
        r: Math.round((r1 + m) * 255),
        g: Math.round((g1 + m) * 255),
        b: Math.round((b1 + m) * 255)
    };
}

export function rgbToHsv(r, g, b) {
    const rn = clamp(r, 0, 255) / 255;
    const gn = clamp(g, 0, 255) / 255;
    const bn = clamp(b, 0, 255) / 255;

    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;

    let h = 0;
    if (d !== 0) {
        if (max === rn) {
            h = 60 * (((gn - bn) / d) % 6);
        } else if (max === gn) {
            h = 60 * ((bn - rn) / d + 2);
        } else {
            h = 60 * ((rn - gn) / d + 4);
        }
    }
    if (h < 0) h += 360;

    return {
        h,
        s: max === 0 ? 0 : d / max,
        v: max
    };
}

export function rgbaToCss({ r, g, b, a = 1 }) {
    const rr = Math.round(clamp(r, 0, 255));
    const gg = Math.round(clamp(g, 0, 255));
    const bb = Math.round(clamp(b, 0, 255));
    const aa = Math.round(clamp(a, 0, 1) * 100) / 100;
    return aa >= 1 ? `rgb(${rr}, ${gg}, ${bb})` : `rgba(${rr}, ${gg}, ${bb}, ${aa})`;
}

export function rgbaToHex({ r, g, b, a = 1 }) {
    const toHex = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0').toUpperCase();
    const base = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    const alphaByte = Math.round(clamp(a, 0, 1) * 255);
    return alphaByte < 255 ? `${base}${toHex(alphaByte)}` : base;
}

export function parseHexColor(raw, fallbackAlpha = 1) {
    const cleaned = (raw || '').trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]+$/.test(cleaned)) return null;

    if (cleaned.length === 3 || cleaned.length === 4) {
        const r = parseInt(cleaned[0] + cleaned[0], 16);
        const g = parseInt(cleaned[1] + cleaned[1], 16);
        const b = parseInt(cleaned[2] + cleaned[2], 16);
        const a = cleaned.length === 4
            ? parseInt(cleaned[3] + cleaned[3], 16) / 255
            : fallbackAlpha;
        return { r, g, b, a: clamp(a, 0, 1) };
    }

    if (cleaned.length === 6 || cleaned.length === 8) {
        const r = parseInt(cleaned.slice(0, 2), 16);
        const g = parseInt(cleaned.slice(2, 4), 16);
        const b = parseInt(cleaned.slice(4, 6), 16);
        const a = cleaned.length === 8
            ? parseInt(cleaned.slice(6, 8), 16) / 255
            : fallbackAlpha;
        return { r, g, b, a: clamp(a, 0, 1) };
    }

    return null;
}

export function relativeLuminance({ r, g, b }) {
    const toLinear = (c) => {
        const s = clamp(c, 0, 255) / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function getContrastInk(color) {
    return relativeLuminance(color) > 0.36 ? '#0f172a' : '#ffffff';
}

export function shiftColorBrightness(color, delta) {
    const target = delta >= 0 ? 255 : 0;
    const factor = Math.abs(delta);
    return {
        r: Math.round(color.r + (target - color.r) * factor),
        g: Math.round(color.g + (target - color.g) * factor),
        b: Math.round(color.b + (target - color.b) * factor),
        a: color.a
    };
}

export function mixColors(c1, c2, weight2 = 0.5, alpha = 1) {
    const w1 = 1 - weight2;
    return {
        r: Math.round(c1.r * w1 + c2.r * weight2),
        g: Math.round(c1.g * w1 + c2.g * weight2),
        b: Math.round(c1.b * w1 + c2.b * weight2),
        a: clamp(alpha, 0, 1)
    };
}

export function generatePaletteFromColor(baseRgba) {
    const { h, s, v } = rgbToHsv(baseRgba.r, baseRgba.g, baseRgba.b);
    const isNearGray = s < 0.08;
    const baseSat = isNearGray ? 0.04 : s;

    return {
        bg: { ...hsvToRgb(h, Math.min(baseSat * 0.9, 0.72), 0.16), a: 1 },
        surface: { ...hsvToRgb(h, Math.min(baseSat * 0.82, 0.62), 0.27), a: 0.92 },
        accent: {
            ...hsvToRgb(h, isNearGray ? 0.08 : Math.max(baseSat, 0.35), clamp(v, 0.5, 0.85)),
            a: baseRgba.a
        },
        highlight: { ...hsvToRgb(h, Math.min(baseSat * 0.38, 0.32), 0.97), a: 1 },
        text: { ...hsvToRgb(h, Math.min(baseSat * 0.14, 0.12), 0.97), a: 1 }
    };
}

// --- Elliptical Grid Mapping (Unit Disc <-> Unit Square for Circular SV Disc) ---
const TWO_SQRT2 = 2 * Math.SQRT2;

function discToSv(nx, ny) {
    const x2 = nx * nx;
    const y2 = ny * ny;
    const u =
        0.5 * Math.sqrt(Math.max(0, 2 + x2 - y2 + TWO_SQRT2 * nx)) -
        0.5 * Math.sqrt(Math.max(0, 2 + x2 - y2 - TWO_SQRT2 * nx));
    const w =
        0.5 * Math.sqrt(Math.max(0, 2 - x2 + y2 + TWO_SQRT2 * ny)) -
        0.5 * Math.sqrt(Math.max(0, 2 - x2 + y2 - TWO_SQRT2 * ny));

    return {
        s: clamp((u + 1) / 2, 0, 1),
        v: clamp((1 - w) / 2, 0, 1)
    };
}

function svToDisc(s, v) {
    const u = clamp(s, 0, 1) * 2 - 1;
    const w = 1 - clamp(v, 0, 1) * 2;
    return {
        nx: u * Math.sqrt(Math.max(0, 1 - (w * w) / 2)),
        ny: w * Math.sqrt(Math.max(0, 1 - (u * u) / 2))
    };
}

export function createColorWheel(canvas, { onChange }) {
    const logicalSize = 220;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelSize = Math.round(logicalSize * dpr);

    canvas.width = pixelSize;
    canvas.height = pixelSize;
    const ctx = canvas.getContext('2d');

    const cx = logicalSize / 2;
    const cy = logicalSize / 2;
    const outerR = 104;
    const innerR = 76;
    const ringMidR = (outerR + innerR) / 2;
    const discR = 66;

    let hue = 220;
    let sat = 0.6;
    let val = 0.9;
    let dragMode = null; // 'ring' | 'disc' | null

    // Offscreen cache for static Hue Ring
    const ringCanvas = document.createElement('canvas');
    ringCanvas.width = pixelSize;
    ringCanvas.height = pixelSize;
    const ringCtx = ringCanvas.getContext('2d');

    function buildHueRing() {
        const img = ringCtx.createImageData(pixelSize, pixelSize);
        const data = img.data;
        const pcx = cx * dpr;
        const pcy = cy * dpr;
        const pOuter = outerR * dpr;
        const pInner = innerR * dpr;

        for (let py = 0; py < pixelSize; py++) {
            const dy = py - pcy;
            for (let px = 0; px < pixelSize; px++) {
                const dx = px - pcx;
                const dist = Math.hypot(dx, dy);
                if (dist < pInner - 1 || dist > pOuter + 1) continue;

                let alpha = 255;
                if (dist < pInner) alpha = Math.round((dist - (pInner - 1)) * 255);
                else if (dist > pOuter) alpha = Math.round((pOuter + 1 - dist) * 255);

                const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
                const h = ((360 - deg) % 360 + 360) % 360;
                const { r, g, b } = hsvToRgb(h, 1, 1);

                const idx = (py * pixelSize + px) * 4;
                data[idx] = r;
                data[idx + 1] = g;
                data[idx + 2] = b;
                data[idx + 3] = clamp(alpha, 0, 255);
            }
        }
        ringCtx.putImageData(img, 0, 0);
    }

    // Offscreen cache for inner SV Disc (redrawn only when hue changes)
    const discCanvas = document.createElement('canvas');
    discCanvas.width = pixelSize;
    discCanvas.height = pixelSize;
    const discCtx = discCanvas.getContext('2d');
    let lastRenderedHue = -999;

    function buildSvDisc(currentHue) {
        if (Math.abs(currentHue - lastRenderedHue) < 0.25) return;
        lastRenderedHue = currentHue;

        const img = discCtx.createImageData(pixelSize, pixelSize);
        const data = img.data;
        const pcx = cx * dpr;
        const pcy = cy * dpr;
        const pDiscR = discR * dpr;
        const minP = Math.max(0, Math.floor(pcx - pDiscR - 2));
        const maxP = Math.min(pixelSize - 1, Math.ceil(pcx + pDiscR + 2));

        for (let py = minP; py <= maxP; py++) {
            const dy = py - pcy;
            for (let px = minP; px <= maxP; px++) {
                const dx = px - pcx;
                const dist = Math.hypot(dx, dy);
                if (dist > pDiscR + 1) continue;

                let alpha = 255;
                if (dist > pDiscR) alpha = Math.round((pDiscR + 1 - dist) * 255);

                const scale = dist > pDiscR ? pDiscR / dist : 1;
                const nx = (dx * scale) / pDiscR;
                const ny = (dy * scale) / pDiscR;
                const { s, v } = discToSv(nx, ny);
                const { r, g, b } = hsvToRgb(currentHue, s, v);

                const idx = (py * pixelSize + px) * 4;
                data[idx] = r;
                data[idx + 1] = g;
                data[idx + 2] = b;
                data[idx + 3] = clamp(alpha, 0, 255);
            }
        }
        discCtx.putImageData(img, 0, 0);
    }

    function drawThumb(x, y, radius, fillCss) {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 5;
        ctx.shadowOffsetY = 2;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = fillCss;
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.stroke();
        ctx.restore();
    }

    function render() {
        buildSvDisc(hue);

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, pixelSize, pixelSize);
        ctx.drawImage(ringCanvas, 0, 0);
        ctx.drawImage(discCanvas, 0, 0);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // Outer Hue Ring Handle
        const hueRad = (-hue * Math.PI) / 180;
        const hx = cx + Math.cos(hueRad) * ringMidR;
        const hy = cy + Math.sin(hueRad) * ringMidR;
        const pureHueRgb = hsvToRgb(hue, 1, 1);
        drawThumb(hx, hy, 12.5, `rgb(${pureHueRgb.r}, ${pureHueRgb.g}, ${pureHueRgb.b})`);

        // Inner SV Disc Handle
        const { nx, ny } = svToDisc(sat, val);
        const sx = cx + nx * discR;
        const sy = cy + ny * discR;
        const activeRgb = hsvToRgb(hue, sat, val);
        drawThumb(sx, sy, 8.5, `rgb(${activeRgb.r}, ${activeRgb.g}, ${activeRgb.b})`);
    }

    function getLocalCoords(event) {
        const rect = canvas.getBoundingClientRect();
        const x = ((event.clientX - rect.left) / rect.width) * logicalSize;
        const y = ((event.clientY - rect.top) / rect.height) * logicalSize;
        return { dx: x - cx, dy: y - cy };
    }

    function updateFromPointer(event) {
        const { dx, dy } = getLocalCoords(event);

        if (dragMode === 'ring') {
            const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
            hue = ((360 - deg) % 360 + 360) % 360;
        } else if (dragMode === 'disc') {
            const dist = Math.hypot(dx, dy);
            const scale = dist > discR ? discR / dist : 1;
            const nx = (dx * scale) / discR;
            const ny = (dy * scale) / discR;
            const sv = discToSv(nx, ny);
            sat = sv.s;
            val = sv.v;
        } else {
            return;
        }

        render();
        onChange?.(hsvToRgb(hue, sat, val));
    }

    canvas.addEventListener('pointerdown', (event) => {
        const { dx, dy } = getLocalCoords(event);
        const dist = Math.hypot(dx, dy);

        if (dist >= innerR - 5 && dist <= outerR + 8) {
            dragMode = 'ring';
        } else if (dist <= discR + 6) {
            dragMode = 'disc';
        } else {
            return;
        }

        event.preventDefault();
        canvas.setPointerCapture?.(event.pointerId);
        updateFromPointer(event);
    });

    canvas.addEventListener('pointermove', (event) => {
        if (!dragMode) return;
        event.preventDefault();
        updateFromPointer(event);
    });

    const stopDrag = (event) => {
        if (!dragMode) return;
        dragMode = null;
        canvas.releasePointerCapture?.(event.pointerId);
    };
    canvas.addEventListener('pointerup', stopDrag);
    canvas.addEventListener('pointercancel', stopDrag);

    buildHueRing();
    render();

    return {
        setRgb(r, g, b) {
            const next = rgbToHsv(r, g, b);
            // Keep current wheel hue when user enters pure white/black/gray
            if (next.s > 0.005 && next.v > 0.005) {
                hue = next.h;
            }
            sat = next.s;
            val = next.v;
            render();
        }
    };
}
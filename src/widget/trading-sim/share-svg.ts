// The share card as one SVG string, 1080 × 1350. Pure — no DOM. It lays out a finished ShareModel; every
// word and number was decided there. The card is an image, not themed chrome, so its palette is fixed.
import type { ShareBrand, ShareFont } from './share-brand';
import type { ShareFigure, ShareModel, ShareTone } from './share-model';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

/** The card is a picture people post, so its colors are fixed here and do not follow the chart's theme. */
export const TONES: Record<ShareTone, { accent: string; glow: string; curve: string; badgeBg: string }> = {
    profit: { accent: '#71D99C', glow: '#1F6B49', curve: '#4FBF86', badgeBg: '#71D99C' }, // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
    breakeven: { accent: '#9ED1FB', glow: '#3A5675', curve: '#7FA8D6', badgeBg: '#9ED1FB' }, // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
    loss: { accent: '#ED7470', glow: '#6B2A27', curve: '#D9605C', badgeBg: '#ED7470' }, // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
};

/** The dark a JPG is filled with first, so nothing the card leaves clear can turn black. */
export const PAGE_COLOR = '#09110D'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme

const INK = '#0E1512'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const TEXT = '#F2F6F4'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const SOFT = '#D3DDD8'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const MUTED = '#9AB0A7'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const YELLOW = '#F8D55D'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const WIN = '#71D99C'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const LOSS = '#ED7470'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const EVEN = '#66756F'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const FACE_STOPS = ['#0A110D', '#0D1813', '#101E17'] as const; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const DOT = '#DCE6E1'; // palette-exempt: the card is a posted image, so its colors stay fixed rather than follow the theme
const PANEL = 'rgba(255,255,255,0.035)';
const STROKE = 'rgba(255,255,255,0.09)';

/** The card is the whole picture: nothing is painted around it, so its rounded corners stay clear. */
const CARD = { x: 0, y: 0, w: CARD_WIDTH, h: CARD_HEIGHT, r: 56 };
const L = 94;
const R = 986;
const W = R - L;
const AREA_TOP = 578;
const AREA_BOTTOM = 788;

const SYSTEM_SANS = "system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
const SYSTEM_MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const n1 = (v: number): string => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : '0');
const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

/** A rough width for `text` at `size`: the card has no text measurer, and it only needs to fit, not to be exact. */
const wid = (text: string, size: number, k = 0.56, spacing = 0): number => Array.from(text).length * (size * k + spacing);
const fit = (text: string, size: number, max: number, k = 0.56): number => Math.min(size, max / Math.max(1, Array.from(text).length * k));
const clip = (text: string, max: number): string => {
    const chars = Array.from(text);
    return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

type Attrs = Record<string, string | number>;
const attrs = (a: Attrs): string => Object.entries(a).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('');
const text = (x: number, y: number, content: string, a: Attrs = {}): string => `<text x="${n1(x)}" y="${n1(y)}"${attrs(a)}>${esc(content)}</text>`;

// ── brand ────────────────────────────────────────────────────────────────────────────────────

/** Markup that could run, fetch, or restyle anything: a brand mark containing it is left out, not repaired. */
const UNSAFE = /<script|<foreignObject|<iframe|<object|<embed|<!ENTITY|<\?xml-stylesheet|@import|\son[a-z]+\s*=|javascript:|href\s*=\s*["'](?!#)|url\(\s*["']?(?!#)/i;

/** A brand's `<svg>` placed at `x, y` in a `w × h` box (centred in it unless `align` says otherwise), or '' when it is not one SVG or is not safe. */
function embedSvg(markup: string | undefined, x: number, y: number, w: number, h: number, align = 'xMidYMid'): string {
    if (!markup || UNSAFE.test(markup)) return '';
    const m = /^\s*(?:<\?xml[^>]*>\s*)?<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/i.exec(markup);
    if (!m) return '';
    const viewBox = /\bviewBox\s*=\s*"([^"]*)"/i.exec(m[1]!)?.[1];
    if (!viewBox || !/^[\d.\s,+-]+$/.test(viewBox)) return '';
    return `<svg x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" viewBox="${viewBox}" preserveAspectRatio="${align} meet">${m[2]}</svg>`;
}

const BASE64 = /^[A-Za-z0-9+/=]+$/;
const cssName = (family: string): string => family.replace(/[^\w \-]/g, '').trim();

function fontFace(font: ShareFont | undefined): { css: string; family: string } | null {
    if (!font) return null;
    const family = cssName(font.family);
    if (!family || !BASE64.test(font.woff2)) return null;
    const weight = font.weight && /^\d+( \d+)?$/.test(font.weight) ? `font-weight:${font.weight};` : '';
    return { family, css: `@font-face{font-family:'${family}';${weight}src:url(data:font/woff2;base64,${font.woff2}) format('woff2');}` };
}

// ── the curve ────────────────────────────────────────────────────────────────────────────────

type Pt = [number, number];

/** A smooth path through `pts` that never overshoots them (monotone cubic). */
function smoothPath(pts: Pt[]): string {
    const n = pts.length;
    if (n < 2) return '';
    const dx = pts.slice(1).map((p, i) => Math.max(1e-6, p[0] - pts[i]![0]));
    const slope = pts.slice(1).map((p, i) => (p[1] - pts[i]![1]) / dx[i]!);
    const tangent = pts.map((_, i) => {
        if (i === 0) return slope[0]!;
        if (i === n - 1) return slope[n - 2]!;
        const [a, b] = [slope[i - 1]!, slope[i]!];
        if (a * b <= 0) return 0;
        return (3 * (dx[i - 1]! + dx[i]!)) / ((2 * dx[i]! + dx[i - 1]!) / a + (dx[i]! + 2 * dx[i - 1]!) / b);
    });
    let d = `M${n1(pts[0]![0])} ${n1(pts[0]![1])}`;
    for (let i = 0; i < n - 1; i += 1) {
        const [x0, y0] = pts[i]!;
        const [x1, y1] = pts[i + 1]!;
        const h = dx[i]! / 3;
        d += `C${n1(x0 + h)} ${n1(y0 + tangent[i]! * h)} ${n1(x1 - h)} ${n1(y1 - tangent[i + 1]! * h)} ${n1(x1)} ${n1(y1)}`;
    }
    return d;
}

/** Up to three marked points: the end, the high, the low, then spread ones; each apart from the others and from the start. */
function markerIndices(ys: number[]): number[] {
    const last = ys.length - 1;
    const gap = Math.max(2, Math.round(last * 0.12));
    const fromStart = Math.max(1, Math.round(last * 0.08));
    let hi = 0;
    let lo = 0;
    for (let i = 1; i <= last; i += 1) {
        if (ys[i]! > ys[hi]!) hi = i;
        if (ys[i]! < ys[lo]!) lo = i;
    }
    const picks = [last];
    for (const i of [hi, lo, ...[0.3, 0.6, 0.45, 0.75, 0.15, 0.9].map((f) => Math.round(last * f))]) {
        if (picks.length < 3 && i >= fromStart && picks.every((p) => Math.abs(p - i) >= gap)) picks.push(i);
    }
    return picks;
}

function curveLayer(model: ShareModel, tone: (typeof TONES)[ShareTone]): string {
    const mid = (AREA_TOP + AREA_BOTTOM) / 2;
    const grid = [AREA_TOP + 20, mid, AREA_BOTTOM - 20].map((y) => `<line x1="${CARD.x}" x2="${CARD.x + CARD.w}" y1="${n1(y)}" y2="${n1(y)}" stroke="#FFFFFF" stroke-opacity="0.045"/>`).join('');
    const points = model.curve.map((p) => ({ x: finite(p.x), y: finite(p.y) }));
    if (points.length < 2) return `${grid}<line x1="${CARD.x}" x2="${CARD.x + CARD.w}" y1="${n1(mid)}" y2="${n1(mid)}" stroke="#FFFFFF" stroke-opacity="0.28" stroke-dasharray="6 9"/>`;

    const baseline = finite(model.baseline);
    const x0 = points[0]!.x;
    const span = points[points.length - 1]!.x - x0 || 1;
    let lo = Math.min(baseline, ...points.map((p) => p.y));
    let hi = Math.max(baseline, ...points.map((p) => p.y));
    if (hi - lo < 1e-9) {
        lo -= 1;
        hi += 1;
    }
    const top = AREA_TOP + 28;
    const bottom = AREA_BOTTOM - 28;
    const px = (x: number): number => CARD.x + ((x - x0) / span) * (CARD.w - 44);
    const py = (y: number): number => bottom - ((y - lo) / (hi - lo)) * (bottom - top);
    const pts: Pt[] = points.map((p) => [px(p.x), py(p.y)]);
    const d = smoothPath(pts);
    const base = py(baseline);

    const marks = markerIndices(points.map((p) => p.y)).map((i) => {
        const [x, y] = pts[i]!;
        return `<line x1="${n1(x)}" x2="${n1(x)}" y1="470" y2="${AREA_BOTTOM + 14}" stroke="url(#hair)" stroke-width="2"/>` + `<circle cx="${n1(x)}" cy="${n1(y)}" r="17" fill="${tone.curve}" fill-opacity="0.22"/>` + `<circle cx="${n1(x)}" cy="${n1(y)}" r="8" fill="${DOT}"/>`;
    });
    return (
        grid +
        `<line x1="${CARD.x}" x2="${CARD.x + CARD.w}" y1="${n1(base)}" y2="${n1(base)}" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="2" stroke-dasharray="6 9"/>` +
        marks.join('') +
        `<path d="${d}" fill="none" stroke="${tone.curve}" stroke-opacity="0.5" stroke-width="20" stroke-linejoin="round" stroke-linecap="round" filter="url(#blur)"/>` +
        `<path d="${d}" fill="none" stroke="${tone.curve}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`
    );
}

// ── the parts ────────────────────────────────────────────────────────────────────────────────

/** The logo's box: a small signature level with the title pill (centre y 115), and short of it (the pill starts at x 566 at its widest). */
const LOGO_BOX = { y: 88, w: 320, h: 54 };

function header(model: ShareModel, brand: ShareBrand | null): string {
    let out = '';
    const logo = embedSvg(brand?.logo, L, LOGO_BOX.y, LOGO_BOX.w, LOGO_BOX.h, 'xMinYMid');
    if (logo) out += `<g data-part="logo">${logo}</g>`;
    else {
        let nameX = L;
        const mark = embedSvg(brand?.mark, L, 88, 68, 68);
        if (mark) {
            out += `<g data-part="mark">${mark}</g>`;
            nameX = L + 86;
        }
        if (brand) {
            out += text(nameX, 120, clip(brand.name, 24), { 'font-size': 36, 'font-weight': 700, fill: TEXT });
            if (brand.endorsement) out += text(nameX, 156, clip(brand.endorsement, 34), { 'font-size': 21, fill: MUTED });
        }
    }
    const title = model.title.toUpperCase();
    const w = Math.min(420, wid(title, 20, 0.62, 3.5) + 60);
    const x = R - w;
    out += `<rect x="${n1(x)}" y="90" width="${n1(w)}" height="50" rx="25" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.3)" stroke-width="2"/>`;
    out += text(x + w / 2, 123, clip(title, 28), { 'font-size': 20, 'font-weight': 700, 'letter-spacing': 3.5, 'text-anchor': 'middle', fill: TEXT });
    return out;
}

function chips(model: ShareModel): string {
    let x = L;
    return model.chips
        .map((chip, i) => {
            const label = clip(chip, 24);
            const w = Math.min(440, wid(label, 23, 0.56) + 56);
            const filled = i === 0;
            const out =
                `<rect x="${n1(x)}" y="190" width="${n1(w)}" height="56" rx="28" fill="${filled ? TEXT : 'rgba(255,255,255,0.03)'}" stroke="${filled ? 'none' : 'rgba(255,255,255,0.14)'}"/>` +
                text(x + w / 2, 226, label, { 'font-size': 23, 'font-weight': 600, 'text-anchor': 'middle', fill: filled ? INK : TEXT });
            x += w + 14;
            return out;
        })
        .join('');
}

function hero(model: ShareModel, tone: (typeof TONES)[ShareTone]): string {
    const label = model.heroLabel.toUpperCase();
    const badge = model.badge.toUpperCase();
    const badgeX = L + wid(label, 21, 0.6, 3) + 22;
    const badgeW = wid(badge, 20, 0.62, 3) + 40;
    let out = text(L, 322, label, { 'font-size': 21, 'font-weight': 500, 'letter-spacing': 3, fill: MUTED });
    out += `<rect x="${n1(badgeX)}" y="292" width="${n1(badgeW)}" height="40" rx="9" fill="${tone.badgeBg}"/>`;
    out += text(badgeX + badgeW / 2, 319, badge, { 'font-size': 20, 'font-weight': 700, 'letter-spacing': 3, 'text-anchor': 'middle', fill: INK });
    out += text(L - 4, 452, model.hero, { 'data-part': 'hero', 'font-size': n1(fit(model.hero, 132, W, 0.6)), 'font-weight': 700, 'letter-spacing': -3, fill: tone.accent });
    out += text(L, 510, model.summary, { 'font-size': n1(fit(model.summary, 27, W, 0.54)), fill: SOFT });
    if (model.balance) out += text(L, 550, model.balance, { 'font-size': n1(fit(model.balance, 25, W, 0.54)), fill: MUTED });
    return out;
}

function winPanel(model: ShareModel): { defs: string; body: string } {
    const { win } = model;
    const total = win.wins + win.losses + win.breakeven;
    const a = total ? win.wins / total : 0;
    const b = total ? (win.wins + win.losses) / total : 0;
    const soft = 0.05;
    const stops: Array<[number, string]> = !total
        ? [[0, EVEN], [1, EVEN]]
        : [[0, WIN], [Math.max(0, a - soft), WIN], [Math.min(1, a + soft), LOSS], [Math.max(Math.min(1, a + soft), b - soft), LOSS], [Math.min(1, b + soft), EVEN], [1, EVEN]];
    const gradient = `<linearGradient id="bar" x1="0" x2="1" y1="0" y2="0">${stops.map(([o, c]) => `<stop offset="${n1(o * 100)}%" stop-color="${c}"/>`).join('')}</linearGradient>`;

    let out = `<rect x="${L}" y="800" width="${W}" height="128" rx="30" fill="${PANEL}" stroke="${STROKE}" stroke-width="2"/>`;
    const label = win.label.toUpperCase();
    out += text(L + 30, 850, label, { 'font-size': 20, 'font-weight': 500, 'letter-spacing': 1.5, fill: MUTED });
    out += text(L + 30 + wid(label, 20, 0.6, 1.5) + 16, 853, win.rate, { 'font-size': 36, 'font-weight': 700, class: 'mono', fill: TEXT });
    // The legend sits against the panel's right edge; each dot keeps one gap to its own text.
    const items: Array<[string, string]> = [[win.legend[0], WIN], [win.legend[1], LOSS], [win.legend[2], EVEN]];
    const sizes = items.map(([label2]) => wid(label2, 24, 0.54));
    let x = R - 30 - sizes.reduce((sum, w) => sum + w + 24 + 36, -36);
    items.forEach(([label2, color], i) => {
        out += `<circle cx="${n1(x + 8)}" cy="844" r="8" fill="${color}"/>` + text(x + 24, 852, label2, { 'font-size': 24, fill: SOFT });
        x += sizes[i]! + 24 + 36;
    });
    out += `<rect x="${L + 30}" y="888" width="${W - 60}" height="14" rx="7" fill="url(#bar)"/>`;
    return { defs: gradient, body: out };
}

function tiles(model: ShareModel): string {
    const widths = [224, 232, 191, 191];
    let x = L;
    return model.figures
        .map((f: ShareFigure, i) => {
            const w = widths[i]!;
            const color = f.tone === 'profit' ? WIN : f.tone === 'loss' ? LOSS : TEXT;
            const inner = w - 48;
            const out =
                `<rect x="${n1(x)}" y="944" width="${w}" height="146" rx="26" fill="${PANEL}" stroke="${STROKE}" stroke-width="2"/>` +
                text(x + 24, 986, f.label, { 'font-size': n1(fit(f.label, 20, inner, 0.52)), 'font-weight': 500, fill: MUTED }) +
                text(x + 24, 1038, f.value, { 'font-size': n1(fit(f.value, 42, inner, 0.62)), 'font-weight': 700, class: 'mono', fill: color }) +
                (f.sub ? text(x + 24, 1070, f.sub, { 'font-size': n1(fit(f.sub, 19, inner, 0.6)), class: 'mono', fill: MUTED }) : '');
            x += w + 18;
            return out;
        })
        .join('');
}

function footer(model: ShareModel, brand: ShareBrand | null): string {
    const { footer: f } = model;
    let out = `<line x1="${L}" x2="${R}" y1="1118" y2="1118" stroke="rgba(255,255,255,0.18)" stroke-width="2" stroke-dasharray="5 8"/>`;
    if (f.name && f.initials) {
        out += `<g data-part="avatar"><circle cx="${L + 32}" cy="1206" r="32" fill="${YELLOW}"/>${text(L + 32, 1216, f.initials, { 'font-size': 26, 'font-weight': 700, 'text-anchor': 'middle', fill: INK })}</g>`;
        out += text(L + 84, 1198, clip(f.name, 30), { 'font-size': n1(fit(f.name, 30, 360)), 'font-weight': 700, fill: TEXT });
        if (f.range) out += text(L + 84, 1236, f.range, { 'font-size': 22, fill: MUTED });
    } else if (f.range) {
        out += text(L, 1214, f.range, { 'font-size': 24, fill: MUTED });
    }
    let right = R;
    if (brand?.qr && brand.qr.size > 0 && /^[Mhvz\d \-]+$/.test(brand.qr.path)) {
        const tile = 140;
        const m = tile / (brand.qr.size + 6);
        out += `<g data-part="qr"><rect x="${R - tile}" y="1136" width="${tile}" height="${tile}" rx="24" fill="#FFFFFF"/>` + `<path transform="translate(${n1(R - tile + 3 * m)} ${n1(1136 + 3 * m)}) scale(${Math.round(m * 1000) / 1000})" d="${brand.qr.path}" fill="${INK}"/></g>`;
        right = R - tile - 28;
    }
    if (f.url) {
        if (f.promo) out += text(right, 1190, clip(f.promo, 34), { 'font-size': 22, 'text-anchor': 'end', fill: MUTED });
        out += text(right, 1230, clip(f.url, 40), { 'font-size': n1(fit(f.url, 27, 430)), 'font-weight': 700, 'text-anchor': 'end', fill: YELLOW });
    }
    return out;
}

/** The watermark's square: past the card's top and right edges, so the corner crops it and most of it still shows. */
const WATERMARK_BOX = { x: 636, y: -76, size: 560 };

export interface ShareSvgOptions {
    /** Square corners, for a file type that cannot be transparent (a JPG would fill rounded ones with a color). */
    square?: boolean;
}

export function renderShareSvg(model: ShareModel, brand: ShareBrand | null, options: ShareSvgOptions = {}): string {
    const tone = TONES[model.tone];
    const radius = options.square ? 0 : CARD.r;
    const sans = fontFace(brand?.fonts?.sans);
    const mono = fontFace(brand?.fonts?.mono);
    const sansStack = sans ? `'${sans.family}',${SYSTEM_SANS}` : SYSTEM_SANS;
    const monoStack = mono ? `'${mono.family}',${SYSTEM_MONO}` : SYSTEM_MONO;
    const win = winPanel(model);
    const watermark = embedSvg(brand?.watermark, WATERMARK_BOX.x, WATERMARK_BOX.y, WATERMARK_BOX.size, WATERMARK_BOX.size);

    const style = `${sans?.css ?? ''}${mono?.css ?? ''}text{font-family:${sansStack};}text.mono{font-family:${monoStack};}`;
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">` +
        `<title>${esc(`${model.title}: ${model.hero}`)}</title>` +
        `<style>${style}</style>` +
        `<defs>` +
        `<linearGradient id="surface" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${FACE_STOPS[0]}"/><stop offset="0.55" stop-color="${FACE_STOPS[1]}"/><stop offset="1" stop-color="${FACE_STOPS[2]}"/></linearGradient>` +
        `<radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${tone.glow}" stop-opacity="0.75"/><stop offset="1" stop-color="${tone.glow}" stop-opacity="0"/></radialGradient>` +
        `<linearGradient id="hair" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="470" y2="${AREA_BOTTOM + 14}"><stop offset="0" stop-color="${tone.curve}" stop-opacity="0"/><stop offset="0.5" stop-color="${tone.curve}" stop-opacity="0.55"/><stop offset="1" stop-color="${tone.curve}" stop-opacity="0"/></linearGradient>` +
        `<radialGradient id="wash" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0.07"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>` +
        `<filter id="blur" x="-5%" y="-40%" width="110%" height="180%"><feGaussianBlur stdDeviation="9"/></filter>` +
        `<clipPath id="surface-clip"><rect x="${CARD.x}" y="${CARD.y}" width="${CARD.w}" height="${CARD.h}" rx="${radius}"/></clipPath>` +
        win.defs +
        `</defs>` +
        `<rect data-part="card" x="${CARD.x}" y="${CARD.y}" width="${CARD.w}" height="${CARD.h}" rx="${radius}" fill="url(#surface)"/>` +
        `<g clip-path="url(#surface-clip)">` +
        (watermark ? `<ellipse cx="916" cy="224" rx="480" ry="360" fill="url(#wash)"/><g data-part="watermark" opacity="0.07">${watermark}</g>` : '') +
        `<ellipse cx="540" cy="1366" rx="640" ry="430" fill="url(#glow)"/>` +
        curveLayer(model, tone) +
        `</g>` +
        `<rect x="1" y="1" width="${CARD.w - 2}" height="${CARD.h - 2}" rx="${Math.max(0, radius - 1)}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="2"/>` +
        header(model, brand) +
        chips(model) +
        hero(model, tone) +
        win.body +
        tiles(model) +
        footer(model, brand) +
        `</svg>`
    );
}

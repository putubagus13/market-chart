// @vitest-environment jsdom
// The ChartLab brand the app hands the simulator's share card.
import { describe, it, expect } from 'vitest';
import { loadShareBrand } from '../app/share-brand';

/** The dark modules of a QR path (`M x y h<run> v1 h-<run> z` rectangles) as a grid of booleans. */
function gridOf(size: number, path: string): boolean[][] {
    const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
    for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
        const [x, y, run] = [Number(m[1]), Number(m[2]), Number(m[3])];
        for (let i = 0; i < run; i += 1) grid[y]![x + i] = true;
    }
    return grid;
}

const parseSvg = (markup: string): Document => new DOMParser().parseFromString(markup, 'image/svg+xml');

describe('loadShareBrand', () => {
    it('names the app and its address', async () => {
        const brand = await loadShareBrand();
        expect(brand).toMatchObject({ name: 'ChartLab', url: 'chartlab.disatu.xyz' });
    });

    it('brings the horizontal logo and the watermark as SVG with nothing active in them', async () => {
        const { logo, watermark } = await loadShareBrand();
        for (const markup of [logo!, watermark!]) {
            const doc = parseSvg(markup);
            expect(doc.querySelector('parsererror')).toBeNull();
            expect(doc.documentElement.nodeName).toBe('svg');
            expect(markup).not.toMatch(/<script|<foreignObject|\son[a-z]+=/i);
        }
    });

    it('brings the logo as symbol and wordmark in a row, cropped to its artwork', async () => {
        const { logo } = await loadShareBrand();
        const root = parseSvg(logo!).documentElement;
        const [x, y, w, h] = root.getAttribute('viewBox')!.split(/\s+/).map(Number);
        expect([x, y]).toEqual([0, 0]); // no clear space of its own: the card's margin is the clear space
        expect(w! / h!).toBeGreaterThan(3); // a row, not a stack or a square
        expect(w! / h!).toBeLessThan(4.5);
        expect(logo).toContain('#FFD33F'); // the symbol's yellow corner
        expect(logo).toContain('#FFFFFF'); // the wordmark
    });

    it('brings the watermark as one white silhouette that is not the ChartLab symbol', async () => {
        const { logo, watermark } = await loadShareBrand();
        expect(new Set(watermark!.match(/fill="#[0-9A-Fa-f]{6}"/g))).toEqual(new Set(['fill="#FFFFFF"']));
        const firstPath = /<path[^>]* d="([^"]{40})/.exec(watermark!)![1]!;
        expect(logo).not.toContain(firstPath);
        const [, , w, h] = parseSvg(watermark!).documentElement.getAttribute('viewBox')!.split(/\s+/).map(Number);
        expect(Math.abs(w! / h! - 1)).toBeLessThan(0.05); // roughly square, so its corner placement is predictable
    });

    it('brings a QR code that has the three finder squares and only path commands it knows', async () => {
        const { qr } = await loadShareBrand();
        expect(qr!.size).toBeGreaterThanOrEqual(21);
        expect(qr!.size).toBeLessThanOrEqual(57);
        expect(qr!.path).toMatch(/^[Mhvz\d \-]+$/);
        const grid = gridOf(qr!.size, qr!.path);
        const last = qr!.size - 1;
        // A finder square is a dark ring, a light ring, then a dark 3 × 3 centre.
        for (const [x, y] of [[0, 0], [last - 6, 0], [0, last - 6]] as const) {
            expect(grid[y]!.slice(x, x + 7).every(Boolean)).toBe(true); // top edge of the ring
            expect(grid[y + 1]![x + 1]).toBe(false); // the light ring
            expect(grid[y + 3]![x + 3]).toBe(true); // the centre
        }
        expect(grid[7]!.slice(0, 8).some(Boolean)).toBe(false); // the light margin under the first finder
    });

    it('brings both fonts as woff2 data', async () => {
        const { fonts } = await loadShareBrand();
        expect(fonts!.sans!.family).toBe('Space Grotesk');
        expect(fonts!.mono!.family).toBe('JetBrains Mono');
        for (const font of [fonts!.sans!, fonts!.mono!]) {
            expect(atob(font.woff2).slice(0, 4)).toBe('wOF2');
            expect(font.weight).toMatch(/^\d+ \d+$/);
        }
    });
});

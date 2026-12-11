// @vitest-environment jsdom
// The share card as an SVG string: well formed, safe with any text, and the same figures the model holds.
import { describe, it, expect } from 'vitest';
import { CARD_HEIGHT, CARD_WIDTH, TONES, renderShareSvg } from '../src/widget/trading-sim/share-svg';
import { thinCurve, type ShareModel, type ShareTone } from '../src/widget/trading-sim/share-model';
import type { ShareBrand } from '../src/widget/trading-sim/share-brand';

function model(over: Partial<ShareModel> = {}): ShareModel {
    return {
        tone: 'profit',
        title: 'Backtest result',
        badge: 'PROFIT',
        heroLabel: 'Net result',
        hero: '+11.44R',
        summary: '55 trades · average +0.21R per trade',
        balance: null,
        chips: ['All symbols', 'All methods'],
        curve: [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 2, y: 1 }, { x: 3, y: 4 }, { x: 4, y: 3 }, { x: 5, y: 6 }],
        baseline: 0,
        win: { label: 'Win rate', rate: '43.6%', wins: 24, losses: 28, breakeven: 3, legend: ['24 wins', '28 losses', '3 breakeven'] },
        figures: [
            { id: 'ratio', label: 'Win : loss', value: '1.7×', sub: '+1.55R / −0.92R', tone: 'profit' },
            { id: 'drawdown', label: 'Max drawdown', value: '−8.64R', sub: null, tone: 'loss' },
            { id: 'winStreak', label: 'Winning streak', value: '4', sub: null, tone: 'profit' },
            { id: 'lossStreak', label: 'Losing streak', value: '5', sub: null, tone: 'loss' },
        ],
        footer: { name: '@putubagus', initials: 'PU', range: 'Jan 2025 – Nov 2026', promo: 'Free backtesting at', url: 'chartlab.disatu.xyz' },
        ...over,
    };
}

const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#124232"/></svg>';
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 80"><rect width="300" height="80" fill="#FFD33F"/></svg>';
const brand = (over: Partial<ShareBrand> = {}): ShareBrand => ({ name: 'Acme', endorsement: 'a product of Acme Co', mark: MARK, watermark: MARK, url: 'chartlab.disatu.xyz', qr: { size: 21, path: 'M0 0h7v1h-7z' }, ...over });

const parse = (svg: string): Document => new DOMParser().parseFromString(svg, 'image/svg+xml');
const textOf = (svg: string): string => parse(svg).documentElement.textContent ?? '';
const part = (svg: string, name: string): Element | null => parse(svg).querySelector(`[data-part="${name}"]`);

describe('renderShareSvg', () => {
    it('is one well-formed SVG of 1080 × 1350', () => {
        const doc = parse(renderShareSvg(model(), brand()));
        expect(doc.querySelector('parsererror')).toBeNull();
        const root = doc.documentElement;
        expect(root.nodeName).toBe('svg');
        expect(root.getAttribute('viewBox')).toBe('0 0 1080 1350');
        expect(root.getAttribute('width')).toBe(String(CARD_WIDTH));
        expect(root.getAttribute('height')).toBe(String(CARD_HEIGHT));
        expect([CARD_WIDTH, CARD_HEIGHT]).toEqual([1080, 1350]);
    });

    it('carries every figure of the model', () => {
        const text = textOf(renderShareSvg(model({ balance: 'Balance $10,000.00 → $11,240.50' }), brand()));
        for (const word of ['+11.44R', 'PROFIT', 'NET RESULT', '55 trades · average +0.21R per trade', 'Balance $10,000.00 → $11,240.50', 'All symbols', 'All methods', '43.6%', '24 wins', '28 losses', '3 breakeven', 'Win : loss', '1.7×', '+1.55R / −0.92R', '−8.64R', '4', '5', '@putubagus', 'PU', 'Jan 2025 – Nov 2026', 'Free backtesting at', 'chartlab.disatu.xyz', 'Acme', 'a product of Acme Co', 'BACKTEST RESULT']) {
            expect(text).toContain(word);
        }
    });

    it('colors the hero by tone', () => {
        for (const tone of ['profit', 'breakeven', 'loss'] as ShareTone[]) {
            const hero = part(renderShareSvg(model({ tone }), brand()), 'hero')!;
            expect(hero.getAttribute('fill')).toBe(TONES[tone].accent);
        }
        expect(new Set(Object.values(TONES).map((t) => t.accent)).size).toBe(3);
    });

    it('escapes a hostile name and chip, and stays well formed', () => {
        // Within the 25 characters a display name can have, so the writer's own cut does not interfere.
        const evil = `<img src=x onerror=a()>&"'`;
        const svg = renderShareSvg(model({ chips: ['AT&T <x>'], footer: { name: evil, initials: '<I', range: null, promo: null, url: null } }), brand());
        const doc = parse(svg);
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(doc.querySelector('img')).toBeNull();
        expect(svg).toContain('&lt;img src=x onerror=a()&gt;&amp;');
        expect(doc.documentElement.textContent).toContain(evil);
        expect(doc.documentElement.textContent).toContain('AT&T <x>');
    });

    it('cuts a very long chip with an ellipsis', () => {
        const text = textOf(renderShareSvg(model({ chips: ['x'.repeat(200)] }), brand()));
        expect(text).toContain('…');
        expect(text).not.toContain('x'.repeat(60));
    });

    it('draws a flat curve and a one-point curve without NaN or Infinity', () => {
        const flat = Array.from({ length: 10 }, (_, i) => ({ x: i, y: 5 }));
        for (const curve of [flat, [{ x: 0, y: 0 }], [{ x: 0, y: 3 }, { x: 1, y: 3 }], []]) {
            const svg = renderShareSvg(model({ curve, baseline: curve[0]?.y ?? 0 }), brand());
            expect(svg).not.toMatch(/NaN|Infinity|undefined/);
            expect(parse(svg).querySelector('parsererror')).toBeNull();
        }
    });

    it('stays small for a long history', () => {
        const long = thinCurve(Array.from({ length: 2000 }, (_, i) => ({ x: i, y: Math.sin(i / 9) * 5 + i / 100 })));
        const svg = renderShareSvg(model({ curve: long }), null);
        expect(svg.length).toBeLessThan(120_000);
    });

    it('is a neutral card without a brand: no mark, watermark, QR, address, font data, or the word undefined', () => {
        const svg = renderShareSvg(model({ footer: { name: null, initials: null, range: 'Nov 2026', promo: null, url: null } }), null);
        expect(parse(svg).querySelector('parsererror')).toBeNull();
        for (const name of ['mark', 'logo', 'watermark', 'qr', 'avatar']) expect(part(svg, name)).toBeNull();
        expect(svg).not.toMatch(/@font-face|<image|undefined/);
    });

    it('draws the mark, watermark and QR when the brand has them', () => {
        const svg = renderShareSvg(model(), brand());
        for (const name of ['mark', 'watermark', 'qr', 'avatar']) expect(part(svg, name)).not.toBeNull();
    });

    describe('the edges of the card', () => {
        it('is the whole canvas: the card fills 1080 × 1350 with rounded corners and nothing is painted around it', () => {
            const svg = renderShareSvg(model(), brand());
            const card = part(svg, 'card')!;
            expect([card.getAttribute('x'), card.getAttribute('y'), card.getAttribute('width'), card.getAttribute('height')]).toEqual(['0', '0', '1080', '1350']);
            expect(Number(card.getAttribute('rx'))).toBeGreaterThan(0); // the corners are the only part left clear
            expect(svg).not.toContain('id="margin"');
        });

        it('has square corners when asked, for a file type that cannot be transparent', () => {
            const card = part(renderShareSvg(model(), brand(), { square: true }), 'card')!;
            expect(card.getAttribute('rx')).toBe('0');
            expect(card.getAttribute('width')).toBe('1080');
        });
    });

    it('draws the watermark in its own colors, faded, rather than as a dark ghost', () => {
        const svg = renderShareSvg(model(), brand());
        const mark = part(svg, 'watermark')!;
        expect(mark.getAttribute('filter')).toBeNull();
        expect(Number(mark.getAttribute('opacity'))).toBeGreaterThan(0);
        expect(Number(mark.getAttribute('opacity'))).toBeLessThan(0.2);
        expect(svg).not.toContain('id="ghost"');
    });

    describe('the brand logo', () => {
        it('stands at the top left, on the edge the chips below start from, in place of the mark, name and endorsement', () => {
            const svg = renderShareSvg(model(), brand({ logo: LOGO }));
            const box = part(svg, 'logo')!.querySelector('svg')!;
            expect(box).not.toBeNull();
            expect(Number(box.getAttribute('x'))).toBe(94);
            expect(Number(box.getAttribute('y'))).toBeLessThan(120); // in the header band, level with the title pill
            expect(Number(box.getAttribute('height'))).toBeLessThanOrEqual(56); // a small signature, not the card's headline
            expect(box.getAttribute('preserveAspectRatio')).toMatch(/^xMin/); // its art starts at that edge, whatever its width
            expect(part(svg, 'mark')).toBeNull();
            expect(textOf(svg)).not.toContain('Acme');
            expect(textOf(svg)).not.toContain('a product of Acme Co');
        });

        it('is held to a box that stays clear of the title pill, even when the logo is very wide', () => {
            const wide = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3000 80"><rect width="3000" height="80"/></svg>';
            const box = part(renderShareSvg(model(), brand({ logo: wide })), 'logo')!.querySelector('svg')!;
            expect(Number(box.getAttribute('x')) + Number(box.getAttribute('width'))).toBeLessThanOrEqual(420);
        });

        it('gives way to the mark and the name when it is not safe SVG', () => {
            const svg = renderShareSvg(model(), brand({ logo: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>' }));
            expect(part(svg, 'logo')).toBeNull();
            expect(part(svg, 'mark')).not.toBeNull();
            expect(textOf(svg)).toContain('Acme');
        });
    });

    it('drops brand markup that could run or fetch anything', () => {
        for (const hostile of [
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.test/x.png"/></svg>',
            'not svg at all',
        ]) {
            const svg = renderShareSvg(model(), brand({ mark: hostile, logo: hostile, watermark: hostile }));
            expect(parse(svg).querySelector('parsererror')).toBeNull();
            expect(part(svg, 'mark')).toBeNull();
            expect(part(svg, 'logo')).toBeNull();
            expect(part(svg, 'watermark')).toBeNull();
            expect(svg).not.toMatch(/alert\(1\)|example\.test/);
        }
    });

    it('embeds the brand fonts as @font-face data', () => {
        const svg = renderShareSvg(model(), brand({ fonts: { sans: { family: 'Sans Test', woff2: 'AAAA', weight: '300 700' }, mono: { family: 'Mono Test', woff2: 'BBBB' } } }));
        expect(svg).toContain("font-family:'Sans Test'");
        expect(svg).toContain('data:font/woff2;base64,AAAA');
        expect(svg).toContain("font-family:'Mono Test'");
        expect(svg).toContain('font-weight:300 700');
    });

    it('does not let a font family or data break out of the style', () => {
        const svg = renderShareSvg(model(), brand({ fonts: { sans: { family: "x';}</style><script>1</script>", woff2: 'AA"A</style>' } } }));
        expect(parse(svg).querySelector('parsererror')).toBeNull();
        expect(svg).not.toContain('<script>');
    });
});

// @vitest-environment jsdom
// The Share dialog: a name to type, a format to pick, a live preview of the card, and a file to take away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openShareDialog, type ShareDialogHandle } from '../src/widget/trading-sim/share-dialog';
import type { ShareInput } from '../src/widget/trading-sim/share-model';
import { tradeRange } from '../src/widget/trading-sim/share-model';
import { shareNameOf } from '../src/widget/trading-sim/share-name';
import type { ShareCardOption } from '../src/widget/trading-sim/share-brand';
import type { RasterDeps } from '../src/widget/trading-sim/share-raster';
import { closedNet, resolveAccount } from '../src/widget/trading-sim/account';
import { computeMoneyStats, type StatsSource } from '../src/widget/trading-sim/money-stats';
import { computeStats } from '../src/widget/trading-sim/sim-stats';
import { buildStatsModel } from '../src/widget/trading-sim/sim-stats-model';
import { estimatesOf } from '../src/widget/trading-sim/stats-text';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';
import type { WidgetContext } from '../src/widget/contributions';
import { createTranslator } from '../src/plugin';

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function closed(i: number, outcome: 'tp' | 'sl'): SimTrade {
    return {
        id: `t${i}`, symbol: 'BTC', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: Date.UTC(2026, 0, 5 + i), pip: 1,
        closeTime: Date.UTC(2026, 0, 6 + i), exit: outcome === 'tp' ? 120 : 90, outcome, mfe: outcome === 'tp' ? 20 : 0, mae: outcome === 'sl' ? 10 : 0,
    };
}

/** Four trades, two of each, in R: the card has something to say. */
function sampleInput(): ShareInput {
    const trades = (['tp', 'sl', 'tp', 'tp'] as const).map((o, i) => closed(i, o));
    const source: StatsSource = { trades, account: null, netOf: (trade) => closedNet(trade, resolveAccount(undefined).estimateRisk) };
    return {
        money: computeMoneyStats(source, 'r'),
        model: buildStatsModel(computeStats(trades, { pipOf: (trade) => trade.pip })),
        unit: 'r',
        estimates: estimatesOf(source),
        chips: ['All symbols'],
        range: tradeRange(trades),
    };
}

const made: Blob[] = [];
const revoked: string[] = [];

beforeEach(() => {
    made.length = 0;
    revoked.length = 0;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
        made.push(blob as Blob);
        return `blob:share/${made.length}`;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
        revoked.push(url);
    });
});

afterEach(() => document.body.replaceChildren());

function setup() {
    const host = document.createElement('div');
    document.body.append(host);
    const toast = vi.fn();
    const stateChanged = vi.fn();
    const ctx = { host, i18n: createTranslator({ locale: 'en' }), toast, stateChanged } as unknown as WidgetContext;
    // A canvas that "encodes" to bytes of whatever type it is asked for.
    const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn((_kind: string) => ({ fillStyle: '', fillRect: () => {}, drawImage: () => {} })),
        toBlob: vi.fn((done: (blob: Blob | null) => void, type?: string) => done(new Blob(['encoded'], { type }))),
    };
    const raster = {
        loadImage: vi.fn(async (_url: string) => ({}) as CanvasImageSource),
        createCanvas: vi.fn((_width: number, _height: number) => canvas as unknown as HTMLCanvasElement),
    } satisfies RasterDeps;
    const download = vi.fn((_filename: string, _blob: Blob) => {});
    const open = (brand?: ShareCardOption, input: ShareInput = sampleInput()): Promise<ShareDialogHandle> =>
        openShareDialog(ctx, { input, brand, deps: { raster, now: () => new Date(2026, 11, 12), download } });
    const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
    /** The SVG the preview shows right now. */
    const previewSvg = async (): Promise<string> => {
        const src = $<HTMLImageElement>('img[data-part="preview"]')!.src;
        return made[Number(src.split('/').pop()) - 1]!.text();
    };
    const type = (text: string): void => {
        const field = $<HTMLInputElement>('[data-field="name"]')!;
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    /** The SVG text behind a blob URL the page made. */
    const svgAt = (url: string): Promise<string> => made[Number(url.split('/').pop()) - 1]!.text();
    return { host, ctx, toast, stateChanged, raster, download, open, $, previewSvg, svgAt, type };
}

describe('the Share dialog', () => {
    it('opens inside the chart host, not on the page body', async () => {
        const s = setup();
        const handle = await s.open();
        expect(s.host.contains(handle.el)).toBe(true);
        expect(document.body.querySelectorAll('[data-slot="dialog-content"]').length).toBe(1);
        expect(s.host.querySelector('[data-slot="dialog-content"]')).toBe(handle.el);
    });

    it('carries the class its larger-than-default size is set on, and a preview sized by the window', async () => {
        const s = setup();
        const handle = await s.open();
        expect(handle.el.classList.contains('vela-sim-share-dialog')).toBe(true);
        const sheet = [...document.querySelectorAll('style')].map((el) => el.textContent ?? '').join('');
        expect(sheet).toMatch(/\.vela-sim-share-dialog[^{]*\{[^}]*max-height:\s*88vh/);
        expect(sheet).toMatch(/\.vela-sim-share-preview\s*\{[^}]*calc\(88vh/);
    });

    it('starts with the remembered name, and a card that carries it', async () => {
        const s = setup();
        shareNameOf(s.ctx).set('@ada lovelace');
        await s.open();
        expect(s.$<HTMLInputElement>('[data-field="name"]')!.value).toBe('ada lovelace');
        const svg = await s.previewSvg();
        expect(svg).toContain('ada lovelace');
    });

    it('rebuilds the preview as the name is typed', async () => {
        const s = setup();
        await s.open();
        expect(await s.previewSvg()).not.toContain('@putubagus');
        const before = s.$<HTMLImageElement>('img[data-part="preview"]')!.src;
        s.type('putubagus');
        expect(await s.previewSvg()).toContain('@putubagus');
        // The superseded preview URL is let go.
        expect(revoked).toContain(before);
    });

    it('downloads a PNG by default: named for today, typed image/png, the name remembered, the dialog closed', async () => {
        const s = setup();
        const handle = await s.open();
        expect(s.$('[data-format="png"]')!.getAttribute('data-state')).toBe('on');
        s.type('putubagus');
        s.$<HTMLElement>('[data-action="download"]')!.click();
        await flush();
        expect(s.raster.createCanvas).toHaveBeenCalledWith(1080, 1350);
        // What the canvas draws is the card with the typed name on it.
        expect(await s.svgAt(s.raster.loadImage.mock.calls[0]![0])).toContain('@putubagus');
        expect(s.download).toHaveBeenCalledTimes(1);
        const [filename, blob] = s.download.mock.calls[0]!;
        expect(filename).toBe('backtest-result-2026-12-12.png');
        expect(blob.type).toBe('image/png');
        expect(shareNameOf(s.ctx).get()).toBe('putubagus');
        expect(s.stateChanged).toHaveBeenCalled();
        expect(s.host.contains(handle.el)).toBe(false);
    });

    it('hands the SVG over as it is when SVG is chosen, with no canvas involved', async () => {
        const s = setup();
        await s.open();
        s.$<HTMLElement>('[data-format="svg"]')!.click();
        await flush();
        const shown = await s.previewSvg();
        s.$<HTMLElement>('[data-action="download"]')!.click();
        await flush();
        expect(s.raster.loadImage).not.toHaveBeenCalled();
        expect(s.raster.createCanvas).not.toHaveBeenCalled();
        const [filename, blob] = s.download.mock.calls[0]!;
        expect(filename).toBe('backtest-result-2026-12-12.svg');
        expect(blob.type).toBe('image/svg+xml');
        expect(await blob.text()).toBe(shown);
    });

    it('names the file after the chosen format', async () => {
        const s = setup();
        await s.open();
        s.$<HTMLElement>('[data-format="jpg"]')!.click();
        await flush();
        s.$<HTMLElement>('[data-action="download"]')!.click();
        await flush();
        expect(s.download.mock.calls[0]![0]).toBe('backtest-result-2026-12-12.jpg');
        expect(s.download.mock.calls[0]![1].type).toBe('image/jpeg');
    });

    it('draws a PNG from the rounded card and a JPG from a square one, which has no transparency to round into', async () => {
        const cornerOf = async (s: ReturnType<typeof setup>): Promise<string | null> => {
            const calls = s.raster.loadImage.mock.calls;
            const svg = await s.svgAt(calls[calls.length - 1]![0]);
            return new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('[data-part="card"]')!.getAttribute('rx');
        };
        const s = setup();
        await s.open();
        s.$<HTMLElement>('[data-action="download"]')!.click();
        await vi.waitFor(() => expect(s.download).toHaveBeenCalledTimes(1));
        expect(Number(await cornerOf(s))).toBeGreaterThan(0);

        const t = setup();
        await t.open();
        t.$<HTMLElement>('[data-format="jpg"]')!.click();
        await flush();
        t.$<HTMLElement>('[data-action="download"]')!.click();
        await vi.waitFor(() => expect(t.download).toHaveBeenCalledTimes(1));
        expect(t.download.mock.calls[0]![0]).toMatch(/\.jpg$/);
        expect(await cornerOf(t)).toBe('0');
    });

    it('keeps the dialog open, says so, and downloads nothing when the file cannot be made', async () => {
        const s = setup();
        const handle = await s.open();
        s.raster.loadImage.mockRejectedValueOnce(new Error('canvas tainted'));
        s.$<HTMLElement>('[data-action="download"]')!.click();
        await flush();
        expect(s.toast).toHaveBeenCalledTimes(1);
        expect(s.toast.mock.calls[0]![1]).toBe('error');
        expect(s.download).not.toHaveBeenCalled();
        expect(s.host.contains(handle.el)).toBe(true);
        // A second try goes through, so the button was not left stuck.
        s.$<HTMLElement>('[data-action="download"]')!.click();
        await flush();
        expect(s.download).toHaveBeenCalledTimes(1);
    });

    it('does not remember a name the user never downloaded with', async () => {
        const s = setup();
        const handle = await s.open();
        s.type('putubagus');
        s.$<HTMLElement>('[data-action="cancel"]')!.click();
        await flush();
        expect(shareNameOf(s.ctx).get()).toBe('');
        expect(s.download).not.toHaveBeenCalled();
        expect(s.host.contains(handle.el)).toBe(false);
    });

    it('lets go of the preview URL when it closes', async () => {
        const s = setup();
        const handle = await s.open();
        const url = s.$<HTMLImageElement>('img[data-part="preview"]')!.src;
        expect(revoked).not.toContain(url);
        handle.close();
        expect(revoked).toContain(url);
    });

    it('still opens, with a neutral card, when the brand cannot be loaded', async () => {
        const s = setup();
        const handle = await s.open(() => Promise.reject(new Error('no brand')));
        expect(s.host.contains(handle.el)).toBe(true);
        const svg = await s.previewSvg();
        expect(svg).toContain('<svg');
        expect(svg).not.toContain('chartlab');
    });

    it('puts the brand address on the card when one is supplied', async () => {
        const s = setup();
        await s.open({ name: 'ChartLab', url: 'chartlab.disatu.xyz' });
        expect(await s.previewSvg()).toContain('chartlab.disatu.xyz');
    });
});

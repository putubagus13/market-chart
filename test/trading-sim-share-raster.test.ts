// @vitest-environment jsdom
// Turning the card's SVG into the file the user saves, and handing that file to the browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FORMAT_MIME, JPEG_QUALITY, cardFileName, renderCardFile, type RasterDeps } from '../src/widget/trading-sim/share-raster';
import { downloadBlob } from '../src/widget/trading-sim/download';
import { CARD_HEIGHT, CARD_WIDTH, PAGE_COLOR } from '../src/widget/trading-sim/share-svg';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350"><title>card</title></svg>';

const created: Blob[] = [];
const revoked: string[] = [];

beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
        created.push(blob as Blob);
        return `blob:card/${created.length}`;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
        revoked.push(url);
    });
});

afterEach(() => {
    vi.useRealTimers();
});

/** A canvas that records what was done to it, in order. */
function fakeRaster(result: Blob | null = new Blob(['bytes'])) {
    const calls: string[] = [];
    const ctx = {
        fillStyle: '',
        fillRect: vi.fn((x: number, y: number, w: number, h: number) => calls.push(`fillRect:${ctx.fillStyle}:${x},${y},${w},${h}`)),
        drawImage: vi.fn((_image: CanvasImageSource, _x: number, _y: number, _width: number, _height: number) => calls.push('drawImage')),
    };
    const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn((_kind: string) => ctx),
        toBlob: vi.fn((done: (blob: Blob | null) => void, type?: string, quality?: number) => {
            calls.push(`toBlob:${type}:${quality}`);
            done(result);
        }),
    };
    const image = { tag: 'decoded' } as unknown as CanvasImageSource;
    const deps = {
        loadImage: vi.fn(async (_url: string) => image),
        createCanvas: vi.fn((width: number, height: number) => {
            canvas.width = width;
            canvas.height = height;
            return canvas as unknown as HTMLCanvasElement;
        }),
    } satisfies RasterDeps;
    return { deps, canvas, ctx, calls, image };
}

describe('renderCardFile', () => {
    it('hands the SVG back untouched, and never reaches for an image or a canvas', async () => {
        const { deps } = fakeRaster();
        const blob = await renderCardFile(SVG, 'svg', deps);
        expect(blob.type).toBe('image/svg+xml');
        expect(await blob.text()).toBe(SVG);
        expect(deps.loadImage).not.toHaveBeenCalled();
        expect(deps.createCanvas).not.toHaveBeenCalled();
    });

    it('draws a PNG on a 1080 x 1350 canvas, once, and asks the canvas for image/png', async () => {
        const { deps, canvas, ctx, calls, image } = fakeRaster(new Blob(['png-bytes']));
        const blob = await renderCardFile(SVG, 'png', deps);
        expect(deps.createCanvas).toHaveBeenCalledWith(1080, 1350);
        expect([canvas.width, canvas.height]).toEqual([CARD_WIDTH, CARD_HEIGHT]);
        expect(deps.loadImage).toHaveBeenCalledTimes(1);
        // The image the canvas draws is the one loadImage produced from the SVG.
        expect(await (created[0] as Blob).text()).toBe(SVG);
        expect(created[0]!.type).toBe('image/svg+xml');
        expect(deps.loadImage).toHaveBeenCalledWith('blob:card/1');
        expect(calls).toEqual(['drawImage', 'toBlob:image/png:undefined']);
        expect(ctx.drawImage.mock.calls).toEqual([[image, 0, 0, 1080, 1350]]);
        expect(await blob.text()).toBe('png-bytes');
    });

    it('fills the page colour before it draws a JPG, so no corner turns black, at quality 0.92', async () => {
        const { deps, calls } = fakeRaster();
        await renderCardFile(SVG, 'jpg', deps);
        expect(JPEG_QUALITY).toBe(0.92);
        expect(calls).toEqual([`fillRect:${PAGE_COLOR}:0,0,1080,1350`, 'drawImage', 'toBlob:image/jpeg:0.92']);
    });

    it('rejects, and still lets go of the SVG URL, when the image cannot be loaded', async () => {
        const { deps } = fakeRaster();
        deps.loadImage.mockRejectedValueOnce(new Error('decode failed'));
        await expect(renderCardFile(SVG, 'png', deps)).rejects.toThrow('decode failed');
        expect(revoked).toEqual(['blob:card/1']);
    });

    it('lets go of the SVG URL once the image is drawn', async () => {
        const { deps } = fakeRaster();
        await renderCardFile(SVG, 'png', deps);
        expect(revoked).toEqual(['blob:card/1']);
    });

    it('rejects when the canvas yields no file', async () => {
        const { deps } = fakeRaster(null);
        await expect(renderCardFile(SVG, 'png', deps)).rejects.toThrow(/png/i);
    });

    it('rejects when the canvas has no 2D context', async () => {
        const { deps, canvas } = fakeRaster();
        canvas.getContext.mockReturnValueOnce(null as never);
        await expect(renderCardFile(SVG, 'jpg', deps)).rejects.toThrow();
    });

    it('names each format by its MIME type', () => {
        expect(FORMAT_MIME).toEqual({ png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml' });
    });
});

describe('cardFileName', () => {
    it('is the local date plus the format, month and day padded', () => {
        expect(cardFileName('png', new Date(2026, 11, 12))).toBe('backtest-result-2026-12-12.png');
        expect(cardFileName('jpg', new Date(2027, 0, 5))).toBe('backtest-result-2027-01-05.jpg');
        expect(cardFileName('svg', new Date(2027, 0, 5))).toBe('backtest-result-2027-01-05.svg');
    });
});

describe('downloadBlob', () => {
    it('clicks a hidden link that carries the file name, leaves nothing in the page, and releases the URL', () => {
        vi.useFakeTimers();
        const seen: Array<{ download: string; href: string; hidden: boolean }> = [];
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            seen.push({ download: this.download, href: this.href, hidden: this.hidden });
            expect(document.body.contains(this)).toBe(true);
        });
        const before = document.body.children.length;
        downloadBlob(document, 'backtest-result-2026-12-12.png', new Blob(['x'], { type: 'image/png' }));
        expect(click).toHaveBeenCalledTimes(1);
        expect(seen).toEqual([{ download: 'backtest-result-2026-12-12.png', href: 'blob:card/1', hidden: true }]);
        expect(document.body.children.length).toBe(before);
        expect(revoked).toEqual([]);
        vi.runAllTimers();
        expect(revoked).toEqual(['blob:card/1']);
        click.mockRestore();
    });
});

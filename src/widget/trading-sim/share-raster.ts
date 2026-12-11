// Turns the card's SVG into the file the user saves: the SVG itself, or a PNG or JPG drawn from it.
import { CARD_HEIGHT, CARD_WIDTH, PAGE_COLOR } from './share-svg';

export type ShareFormat = 'png' | 'jpg' | 'svg';

export const FORMAT_MIME: Record<ShareFormat, string> = { png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml' };

export const JPEG_QUALITY = 0.92;

/** Test seams: how the SVG becomes an image, and where it is drawn. */
export interface RasterDeps {
    loadImage(url: string): Promise<CanvasImageSource>;
    createCanvas(width: number, height: number): HTMLCanvasElement;
}

const browser: RasterDeps = {
    async loadImage(url) {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
    },
    createCanvas(width, height) {
        return Object.assign(document.createElement('canvas'), { width, height });
    },
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** `backtest-result-YYYY-MM-DD.<ext>`, dated by the user's own clock. */
export function cardFileName(format: ShareFormat, now: Date): string {
    return `backtest-result-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.${format}`;
}

function encode(canvas: HTMLCanvasElement, type: string, quality: number | undefined): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(`The browser could not encode the card as ${type}.`))), type, quality);
    });
}

/** The card as a file of the chosen format. Rejects when the browser cannot draw or encode it. */
export async function renderCardFile(svg: string, format: ShareFormat, deps: RasterDeps = browser): Promise<Blob> {
    const source = new Blob([svg], { type: FORMAT_MIME.svg });
    if (format === 'svg') return source;

    const url = URL.createObjectURL(source);
    try {
        const image = await deps.loadImage(url);
        const canvas = deps.createCanvas(CARD_WIDTH, CARD_HEIGHT);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('The browser gave no 2D canvas to draw the card on.');
        // JPG has no alpha: whatever the SVG leaves clear would turn black.
        if (format === 'jpg') {
            context.fillStyle = PAGE_COLOR;
            context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
        }
        context.drawImage(image, 0, 0, CARD_WIDTH, CARD_HEIGHT);
        return await encode(canvas, FORMAT_MIME[format], format === 'jpg' ? JPEG_QUALITY : undefined);
    } finally {
        URL.revokeObjectURL(url);
    }
}

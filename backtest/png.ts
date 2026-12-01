// A minimal PNG writer and an equity-curve chart for the backtest report (R19). No text is drawn; the report
// states the axis values.
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf: Uint8Array): number {
    let c = 0xffffffff;
    for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
}

/** Encode RGBA pixels (row-major, 4 bytes each) as a PNG. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc(height * (1 + 4 * width));
    for (let y = 0; y < height; y++) {
        raw[y * (1 + 4 * width)] = 0; // filter: none
        Buffer.from(rgba.buffer, rgba.byteOffset + y * 4 * width, 4 * width).copy(raw, y * (1 + 4 * width) + 1);
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', new Uint8Array(0))]);
}

type Rgb = [number, number, number];
const BG: Rgb = [255, 255, 255];
const GRID: Rgb = [232, 232, 236];
const BASE: Rgb = [150, 150, 160];
const LINE: Rgb = [37, 99, 235];

/** The account value after each trade, starting at 1.0, as a line on a white chart with a 1.0 baseline. */
export function equityPng(curve: readonly number[], width = 900, height = 360): Buffer {
    const px = new Uint8Array(width * height * 4);
    const set = (x: number, y: number, [r, g, b]: Rgb): void => {
        if (x < 0 || y < 0 || x >= width || y >= height) return;
        const i = 4 * (y * width + x);
        px[i] = r;
        px[i + 1] = g;
        px[i + 2] = b;
        px[i + 3] = 255;
    };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, BG);

    const pad = 12;
    const values = [1, ...curve];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const span = hi - lo || 1;
    const toY = (v: number): number => Math.round(height - pad - ((v - lo) / span) * (height - 2 * pad));
    const toX = (i: number): number => Math.round(pad + (i / Math.max(values.length - 1, 1)) * (width - 2 * pad));

    for (let g = 0; g <= 4; g++) {
        const y = Math.round(pad + (g / 4) * (height - 2 * pad));
        for (let x = pad; x < width - pad; x++) set(x, y, GRID);
    }
    const base = toY(1);
    for (let x = pad; x < width - pad; x++) set(x, base, BASE);

    // Bresenham segments, two pixels thick.
    for (let i = 1; i < values.length; i++) {
        let x0 = toX(i - 1);
        let y0 = toY(values[i - 1]!);
        const x1 = toX(i);
        const y1 = toY(values[i]!);
        const dx = Math.abs(x1 - x0);
        const dy = -Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1;
        const sy = y0 < y1 ? 1 : -1;
        let err = dx + dy;
        for (;;) {
            set(x0, y0, LINE);
            set(x0, y0 + 1, LINE);
            if (x0 === x1 && y0 === y1) break;
            const e2 = 2 * err;
            if (e2 >= dy) {
                err += dy;
                x0 += sx;
            }
            if (e2 <= dx) {
                err += dx;
                y0 += sy;
            }
        }
    }
    return encodePng(width, height, px);
}

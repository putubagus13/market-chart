import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { ALLOWED_PARENTS } from '../app/embed';
import { BINANCE_FUTURES_RELAY } from '../app/config';

// Plain .mjs on purpose: it needs Node's fs, and the TypeScript tests carry no Node types.
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const headerValue = (source, key) =>
    vercel.headers.find((h) => h.source === source)?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

describe('the static ChartLab build', () => {
    const out = mkdtempSync(join(tmpdir(), 'chartlab-'));
    beforeAll(async () => {
        await build({ configFile: 'vite.app.config.ts', logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
    }, 60_000);
    afterAll(() => rmSync(out, { recursive: true, force: true }));

    it('produces the page, its assets, and the Apache licence and Vela notice', () => {
        const files = readdirSync(out);
        expect(files).toEqual(expect.arrayContaining(['index.html', 'assets', 'LICENSE', 'NOTICE']));
        expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('<title>ChartLab');
        expect(readFileSync(join(out, 'NOTICE'), 'utf8')).toContain('ATTRIBUTION REQUIREMENT');
    });

    it('ships the licence of the fonts the share card embeds', () => {
        expect(readdirSync(out)).toContain('FONT-LICENSES.txt');
        const notice = readFileSync(join(out, 'FONT-LICENSES.txt'), 'utf8');
        expect(notice).toContain('Copyright 2020 The Space Grotesk Project Authors');
        expect(notice).toContain('Copyright 2020 The JetBrains Mono Project Authors');
        expect(notice).toContain('SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007');
        expect(notice).toContain('PERMISSION & CONDITIONS');
    });

    it('ships the ChartLab icons and links them from the page', () => {
        const html = readFileSync(join(out, 'index.html'), 'utf8');
        expect(html).not.toContain('href="data:,"');
        for (const href of ['/favicon.ico', '/chartlab-favicon.svg', '/chartlab-favicon-32.png', '/chartlab-favicon-180.png', '/site.webmanifest']) {
            expect(html, href).toContain(`href="${href}"`);
            expect(existsSync(join(out, href)), href).toBe(true);
        }
        expect(html).toMatch(/<meta name="description" content="[^"]{20,}"/);
        expect(html).toContain('name="theme-color"');
    });

    it('has a share image on the app domain that the build really contains', () => {
        const html = readFileSync(join(out, 'index.html'), 'utf8');
        const image = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1] ?? '';
        // Link previews need an absolute URL; the same file is served from every domain the app answers on.
        expect(image).toBe('https://app.disatu.xyz/og-image.png');
        expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
        const file = readFileSync(join(out, new URL(image).pathname));
        // PNG header, then width and height of the IHDR chunk: the size link previews expect.
        expect(file.subarray(1, 4).toString()).toBe('PNG');
        expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([1200, 630]);
    });

    it('has a web manifest whose icons all exist', () => {
        const manifest = JSON.parse(readFileSync(join(out, 'site.webmanifest'), 'utf8'));
        expect(manifest.name).toBe('ChartLab');
        expect(manifest.icons.length).toBeGreaterThan(0);
        for (const icon of manifest.icons) expect(existsSync(join(out, icon.src)), icon.src).toBe(true);
    });

    it('keeps the JavaScript under 2.5 MB', () => {
        const assets = readdirSync(join(out, 'assets')).filter((f) => f.endsWith('.js'));
        expect(assets.length).toBeGreaterThan(0);
        for (const f of assets) expect(statSync(join(out, 'assets', f)).size).toBeLessThan(2.5 * 1024 * 1024);
    });
});

describe('vercel.json', () => {
    it('installs without the slow library build, and builds only the app', () => {
        expect(vercel.installCommand).toContain('--ignore-scripts');
        expect(vercel.buildCommand).toBe('npm run build:app');
        expect(vercel.outputDirectory).toBe('app/dist');
    });

    it('lets only the landing (and local dev) frame the app, and never sends X-Frame-Options', () => {
        const csp = headerValue('/(.*)', 'Content-Security-Policy') ?? '';
        expect(csp).toContain('frame-ancestors');
        expect(csp).toContain('http://localhost:3000');
        expect(csp).toContain('https://*.vercel.app');
        expect(csp).toContain('https://chartlab.disatu.xyz');
        const all = vercel.headers.flatMap((h) => h.headers.map((x) => x.key.toLowerCase()));
        expect(all).not.toContain('x-frame-options');
    });

    it('keeps frame-ancestors and the postMessage allow-list in step', () => {
        const csp = headerValue('/(.*)', 'Content-Security-Policy') ?? '';
        const ancestors = csp.split(';').find((d) => d.trim().startsWith('frame-ancestors')) ?? '';
        for (const origin of ALLOWED_PARENTS) expect(ancestors, origin).toContain(origin);
    });

    it('serves the Binance futures relay the app asks for, from a region Binance answers', () => {
        // The function: file-system route api/<name>.ts, reached with the endpoint as a path segment.
        expect(existsSync(`.${BINANCE_FUTURES_RELAY}.ts`)).toBe(true);
        expect(vercel.rewrites).toContainEqual({ source: `${BINANCE_FUTURES_RELAY}/:endpoint`, destination: `${BINANCE_FUTURES_RELAY}?endpoint=:endpoint` });
        // Binance refuses United States addresses (HTTP 451), and Vercel's default function region is there.
        expect(vercel.regions).toEqual(['sin1']);
    });

    it('caches the hashed assets for a year', () => {
        expect(headerValue('/assets/(.*)', 'Cache-Control')).toMatch(/max-age=31536000.*immutable/);
    });
});

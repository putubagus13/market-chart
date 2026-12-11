import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { relay } from './api/binance-futures';
import { binanceRelayDev } from './scripts/binance-relay-dev.mjs';
import { velaUiSource } from './scripts/vela-ui-source.mjs';

/**
 * The ChartLab app (app/): the workspace as a standalone page, imported straight from src/
 * (no library build), so a host only needs `npm ci --ignore-scripts && npm run build:app`.
 */

/** Apache-2.0 §4(d) and the NOTICE require both files to travel with a redistribution, and so does the
 *  SIL Open Font License of the fonts the share card embeds. Emitted at build time so LICENSE and NOTICE
 *  are never duplicated in git. */
function emitNotices(): Plugin {
    const notices = [
        ['LICENSE', './LICENSE'],
        ['NOTICE', './NOTICE'],
        ['FONT-LICENSES.txt', './app/brand/FONT-LICENSES.txt'],
    ] as const;
    return {
        name: 'chartlab-notices',
        generateBundle() {
            for (const [fileName, path] of notices) {
                this.emitFile({ type: 'asset', fileName, source: readFileSync(fileURLToPath(new URL(path, import.meta.url))) });
            }
        },
    };
}

export default defineConfig({
    root: 'app',
    server: { port: 5192, strictPort: true },
    plugins: [velaUiSource(), binanceRelayDev(relay), emitNotices()],
    build: { outDir: 'dist', emptyOutDir: true },
});

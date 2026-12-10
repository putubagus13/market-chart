// Serves the Binance futures relay (api/binance-futures.ts) on `npm run dev:app` and `vite preview`, as Vercel
// does in production. The developer's machine may sit behind the very block the relay works around, where the
// system resolver hands out a block page for fapi.binance.com; then the name is looked up over encrypted DNS.
import { request } from 'node:https';

const MOUNT = '/api/binance-futures';
/** Cloudflare's DNS over HTTPS, by address so that finding it needs no DNS. */
const ENCRYPTED_DNS = 'https://1.1.1.1/dns-query';

async function resolveEncrypted(hostname, signal) {
    const res = await fetch(`${ENCRYPTED_DNS}?name=${hostname}&type=A`, { headers: { accept: 'application/dns-json' }, signal });
    const { Answer = [] } = await res.json();
    return Answer.filter((a) => a.type === 1).map((a) => ({ address: a.data, family: 4 }));
}

/** How long one attempt may take before the second one starts. */
const ATTEMPT_MS = 4000;

/**
 * A GET like `fetch`, with the host name resolved over encrypted DNS. On a filtered network a connection now and
 * then just hangs, so a failed attempt is retried once on a connection of its own.
 */
async function getViaEncryptedDns(url, { signal } = {}) {
    const attempt = async (connection) => {
        const limit = AbortSignal.any([AbortSignal.timeout(ATTEMPT_MS), ...(signal ? [signal] : [])]);
        const addresses = await resolveEncrypted(new URL(url).hostname, limit);
        if (addresses.length === 0) throw new Error(`No address for ${url}`);
        const lookup = (_hostname, options, done) => (options.all ? done(null, addresses) : done(null, addresses[0].address, 4));
        return new Promise((resolve, reject) => {
            request(url, { ...connection, lookup, signal: limit }, (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('error', reject);
                res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: { 'content-type': res.headers['content-type'] ?? 'application/json' } })));
            })
                .on('error', reject)
                .end();
        });
    };
    return attempt({}).catch(() => attempt({ agent: false }));
}

const reachableFetch = (url, init) => fetch(url, init).catch(() => getViaEncryptedDns(url, init));

export function binanceRelayDev(relay) {
    const mount = (server) => {
        server.middlewares.use(MOUNT, async (req, res) => {
            // The mount path is stripped from req.url, which is "/klines?symbol=…" here.
            const answer = await relay(new Request(`http://localhost${MOUNT}${req.url}`), reachableFetch);
            res.writeHead(answer.status, Object.fromEntries(answer.headers));
            res.end(Buffer.from(await answer.arrayBuffer()));
        });
    };
    return { name: 'binance-relay-dev', configureServer: mount, configurePreviewServer: mount };
}

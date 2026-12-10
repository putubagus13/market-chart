// A Vercel function that relays Binance's public USDⓈ-M futures market data to visitors whose network cannot
// reach fapi.binance.com (Indonesian ISPs hijack its DNS, for one). Spot has an official mirror for that
// (data-api.binance.vision); Binance publishes none for futures. The app asks Binance first and comes here only
// when that fails (see BinanceProvider). Deliberately narrow, so it is not an open proxy: three public endpoints,
// no keys, no other parameters. Binance refuses some countries, so vercel.json pins the function's region.

const UPSTREAM = 'https://fapi.binance.com/fapi/v1';

/** What may be asked for: the query parameters each endpoint forwards, and how long the CDN may reuse an answer. */
const ENDPOINTS = new Map<string, { params: readonly string[]; cacheSeconds: number }>([
    ['ping', { params: [], cacheSeconds: 30 }],
    ['exchangeInfo', { params: [], cacheSeconds: 600 }],
    ['klines', { params: ['symbol', 'interval', 'startTime', 'endTime', 'limit'], cacheSeconds: 2 }],
]);

type UpstreamFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

const refuse = (status: number, message: string): Response =>
    new Response(JSON.stringify({ msg: message }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function relay(request: Request, fetchFn: UpstreamFetch = fetch): Promise<Response> {
    // The endpoint arrives as the last path segment, or as `?endpoint=` after the rewrite in vercel.json.
    const asked = new URL(request.url, 'http://localhost');
    const name = asked.searchParams.get('endpoint') ?? asked.pathname.split('/').pop() ?? '';
    const endpoint = ENDPOINTS.get(name);
    if (!endpoint) return refuse(404, 'Unknown endpoint');

    const query = new URLSearchParams();
    for (const key of endpoint.params) {
        const value = asked.searchParams.get(key);
        if (value !== null) query.set(key, value);
    }
    const search = query.toString();

    try {
        const upstream = await fetchFn(`${UPSTREAM}/${name}${search ? `?${search}` : ''}`, { signal: AbortSignal.timeout(10_000) });
        // Streamed through: the symbol list is over 1 MB and grows with every listing.
        return new Response(upstream.body, {
            status: upstream.status,
            headers: {
                'content-type': upstream.headers.get('content-type') ?? 'application/json',
                'cache-control': upstream.ok ? `public, max-age=0, s-maxage=${endpoint.cacheSeconds}` : 'no-store',
            },
        });
    } catch {
        return refuse(502, 'Binance cannot be reached');
    }
}

export default { fetch: (request: Request): Promise<Response> => relay(request) };

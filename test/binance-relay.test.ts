import { describe, expect, it, vi } from 'vitest';
import { relay } from '../api/binance-futures';

const SITE = 'https://app.example';
const upstream = (body: string, status = 200) => vi.fn((_url: string) => Promise.resolve(new Response(body, { status, headers: { 'content-type': 'application/json' } })));
const get = (path: string): Request => new Request(`${SITE}${path}`);

describe('the Binance futures relay', () => {
    it('forwards klines to Binance and returns the answer as it came', async () => {
        const fetchFn = upstream('[[1]]');
        const res = await relay(get('/api/binance-futures/klines?symbol=BTCUSDT&interval=1h&limit=2'), fetchFn);
        expect(fetchFn.mock.calls[0]![0]).toBe('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=2');
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/json');
        expect(await res.text()).toBe('[[1]]');
    });

    it('also reads the endpoint from the query, as the rewrite passes it', async () => {
        const fetchFn = upstream('[]');
        await relay(get('/api/binance-futures?endpoint=klines&symbol=ETHUSDT&interval=1d'), fetchFn);
        expect(fetchFn.mock.calls[0]![0]).toBe('https://fapi.binance.com/fapi/v1/klines?symbol=ETHUSDT&interval=1d');
    });

    it('forwards only the parameters the chart uses', async () => {
        const fetchFn = upstream('[]');
        await relay(get('/api/binance-futures/klines?symbol=BTCUSDT&interval=1h&signature=abc&startTime=1&endTime=2'), fetchFn);
        expect(fetchFn.mock.calls[0]![0]).toBe('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&startTime=1&endTime=2');
    });

    it('refuses anything but the three public market-data endpoints', async () => {
        const fetchFn = upstream('{}');
        for (const path of ['/api/binance-futures/order', '/api/binance-futures', '/api/binance-futures?endpoint=../v1/account', '/api/binance-futures/constructor']) {
            expect((await relay(get(path), fetchFn)).status, path).toBe(404);
        }
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('lets the CDN reuse an answer briefly, so visitors share Binance request weight', async () => {
        const cache = async (path: string): Promise<string | null> => (await relay(get(path), upstream('{}'))).headers.get('cache-control');
        expect(await cache('/api/binance-futures/exchangeInfo')).toBe('public, max-age=0, s-maxage=600');
        expect(await cache('/api/binance-futures/klines?symbol=BTCUSDT&interval=1h')).toBe('public, max-age=0, s-maxage=2');
    });

    it('passes a refusal from Binance through, uncached', async () => {
        const res = await relay(get('/api/binance-futures/ping'), upstream('{"msg":"restricted location"}', 451));
        expect(res.status).toBe(451);
        expect(res.headers.get('cache-control')).toBe('no-store');
    });

    it('answers 502 when Binance cannot be reached from the server', async () => {
        const res = await relay(get('/api/binance-futures/ping'), vi.fn(() => Promise.reject(new TypeError('fetch failed'))));
        expect(res.status).toBe(502);
        expect(res.headers.get('cache-control')).toBe('no-store');
    });
});

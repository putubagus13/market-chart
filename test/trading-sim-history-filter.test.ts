// Filtering the simulator's history by symbol and by method. Pure.
import { describe, it, expect } from 'vitest';
import { filterHistory, historySymbols, ALL } from '../src/widget/trading-sim/history-filter';
import { MethodBook, NO_METHOD } from '../src/widget/trading-sim/methods';

const book = new MethodBook();
const a = book.add('S&R', 1, 'm_a');
if (!a.ok) throw new Error('add');
const items = [
    { id: '1', symbol: 'binance:BTCUSDT', methodId: 'm_a' },
    { id: '2', symbol: 'binance:ETHUSDT', methodId: 'm_a' },
    { id: '3', symbol: 'binance:BTCUSDT' },
    { id: '4', symbol: 'hyperliquid:BTC', methodId: 'm_gone' },
];
const ids = (xs: Array<{ id: string }>): string[] => xs.map((x) => x.id);

describe('filterHistory', () => {
    it('keeps everything with both filters on all', () => {
        expect(ids(filterHistory(items, { symbol: ALL, method: ALL }, book))).toEqual(['1', '2', '3', '4']);
    });

    it('narrows to one symbol, as stored (provider included)', () => {
        expect(ids(filterHistory(items, { symbol: 'binance:BTCUSDT', method: ALL }, book))).toEqual(['1', '3']);
    });

    it('narrows to one method, and "No method" takes trades without one or with a deleted one', () => {
        expect(ids(filterHistory(items, { symbol: ALL, method: 'm_a' }, book))).toEqual(['1', '2']);
        expect(ids(filterHistory(items, { symbol: ALL, method: NO_METHOD }, book))).toEqual(['3', '4']);
    });

    it('applies both filters together', () => {
        expect(ids(filterHistory(items, { symbol: 'binance:BTCUSDT', method: 'm_a' }, book))).toEqual(['1']);
        expect(ids(filterHistory(items, { symbol: 'binance:ETHUSDT', method: NO_METHOD }, book))).toEqual([]);
    });
});

describe('historySymbols', () => {
    it('lists each symbol once, sorted by its ticker', () => {
        expect(historySymbols([...items, { symbol: 'binance:ETHUSDT' }])).toEqual(['hyperliquid:BTC', 'binance:BTCUSDT', 'binance:ETHUSDT']);
        expect(historySymbols([])).toEqual([]);
    });
});

describe('one market written two ways', () => {
    // The chart can store the same market as `binance:BTCUSDT` or `BTCUSDT`; the shell's canonical form merges them.
    const canonical = (s: string): string => (s.startsWith('hyperliquid:') ? `HYPERLIQUID:${s.slice(12)}` : `BINANCE:${s.replace(/^[^:]*:/, '')}`);
    const mixed = [{ id: 'a', symbol: 'binance:BTCUSDT' }, { id: 'b', symbol: 'BTCUSDT' }, { id: 'c', symbol: 'hyperliquid:BTC' }];

    it('lists the market once, and keeps another venue apart', () => {
        expect(historySymbols(mixed, canonical)).toEqual(['HYPERLIQUID:BTC', 'BINANCE:BTCUSDT']);
    });

    it('a filter on the market shows both spellings', () => {
        expect(ids(filterHistory(mixed, { symbol: 'BINANCE:BTCUSDT', method: ALL }, book, canonical))).toEqual(['a', 'b']);
    });
});

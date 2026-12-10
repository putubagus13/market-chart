// The method book: the user's trading methods, the active one, and each method's last replay session.
import { describe, it, expect, vi } from 'vitest';
import { MethodBook, MAX_METHODS, isMethodId, isSimMethod, methodSummary, tradesOfMethod } from '../src/widget/trading-sim/methods';
import { computeStats } from '../src/widget/trading-sim/sim-stats';
import type { SimTrade } from '../src/widget/trading-sim/sim-engine';

/** A closed long with risk 10 (entry 100, stop 90): a win at 120 (+2R) or a loss at 90 (−1R). */
function closed(i: number, outcome: 'tp' | 'sl', methodId?: string): SimTrade {
    return {
        id: `t${i}`, symbol: 'BTC', timeframe: '60', side: 'long', entry: 100, sl: 90, tp: 120, openTime: 1_000, pip: 1,
        closeTime: i, exit: outcome === 'tp' ? 120 : 90, outcome, mfe: outcome === 'tp' ? 20 : 0, mae: outcome === 'sl' ? 10 : 0,
        ...(methodId ? { methodId } : {}),
    };
}

const added = (book: MethodBook, name: string, now = 1) => {
    const r = book.add(name, now);
    if (!r.ok) throw new Error(`add failed: ${r.reason}`);
    return r.method;
};

describe('MethodBook', () => {
    it('adds a method with a trimmed name and a fresh id', () => {
        const book = new MethodBook();
        const r = book.add('  S&R  ', 1);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.method.name).toBe('S&R');
        expect(isMethodId(r.method.id)).toBe(true);
        expect(r.method.createdAt).toBe(1);
        expect(book.methods).toHaveLength(1);
        expect(added(book, 'Breakout').id).not.toBe(r.method.id);
    });

    it('rejects a blank name, a name already used in any case, and one method too many', () => {
        const book = new MethodBook();
        expect(book.add('   ', 1)).toEqual({ ok: false, reason: 'empty' });
        added(book, 'S&R');
        expect(book.add('s&r', 1)).toEqual({ ok: false, reason: 'duplicate' });
        for (let i = 1; i < MAX_METHODS; i += 1) added(book, `M${i}`);
        expect(book.methods).toHaveLength(MAX_METHODS);
        expect(book.add('One more', 1)).toEqual({ ok: false, reason: 'full' });
    });

    it('cuts a long name to 40 characters', () => {
        const book = new MethodBook();
        expect(added(book, 'x'.repeat(60)).name).toHaveLength(40);
    });

    it('renames with the same rules', () => {
        const book = new MethodBook();
        const a = added(book, 'S&R');
        added(book, 'Pattern');
        expect(book.rename(a.id, 'PATTERN')).toEqual({ ok: false, reason: 'duplicate' });
        expect(book.rename(a.id, '  ')).toEqual({ ok: false, reason: 'empty' });
        const r = book.rename(a.id, 'Breakout');
        expect(r.ok).toBe(true);
        expect(book.nameOf(a.id)).toBe('Breakout');
        expect(book.rename(a.id, 'breakout').ok).toBe(true); // its own name in another case is not a clash
    });

    it('removing the active method clears the active one', () => {
        const book = new MethodBook();
        const a = added(book, 'S&R');
        book.setActive(a.id);
        expect(book.activeId).toBe(a.id);
        expect(book.remove(a.id)).toBe(true);
        expect(book.activeId).toBeNull();
        expect(book.remove(a.id)).toBe(false);
    });

    it('setActive ignores an id it does not hold, and accepts null', () => {
        const book = new MethodBook();
        const a = added(book, 'S&R');
        book.setActive(a.id);
        book.setActive('nope');
        expect(book.activeId).toBe(a.id);
        book.setActive(null);
        expect(book.activeId).toBeNull();
    });

    it('records the last session per method, and ignores one for an unknown id', () => {
        const book = new MethodBook();
        const a = added(book, 'S&R');
        const session = { symbol: 'binance:BTCUSDT', timeframe: '60', cursorTime: 5 };
        book.recordSession(a.id, session);
        expect(book.methods[0]!.session).toEqual(session);
        book.recordSession('nope', session);
        expect(book.methods).toHaveLength(1);
    });

    it('round-trips its JSON and skips malformed entries', () => {
        const book = new MethodBook();
        const a = added(book, 'S&R');
        book.setActive(a.id);
        book.recordSession(a.id, { symbol: 'S', timeframe: '60', cursorTime: 9 });
        const copy = new MethodBook();
        copy.restore(JSON.parse(JSON.stringify(book.toJSON())));
        expect(copy.toJSON()).toEqual(book.toJSON());

        const dirty = new MethodBook();
        dirty.restore({
            methods: [
                { id: 'ok', name: 'OK', createdAt: 1 },
                { id: 3 },
                { id: 'x', name: '', createdAt: 1 },
                { id: 'y', name: 'Y', createdAt: 1, session: { symbol: 'S', timeframe: '60', cursorTime: 'bad' } },
                { id: 'ok', name: 'Again', createdAt: 1 }, // a repeated id
            ],
            active: 'missing',
        });
        expect(dirty.methods.map((m) => m.id)).toEqual(['ok', 'y']);
        expect(dirty.methods[1]!.session).toBeUndefined();
        expect(dirty.activeId).toBeNull();
        for (const bad of [null, 7, { methods: 'x' }]) {
            const b = new MethodBook();
            b.restore(bad);
            expect(b.methods).toEqual([]);
        }
    });

    it('isSimMethod accepts a well-formed method only', () => {
        expect(isSimMethod({ id: 'a', name: 'A', createdAt: 1 })).toBe(true);
        expect(isSimMethod({ id: 'a', name: 'A', createdAt: 1, session: { symbol: 'S', timeframe: '60', cursorTime: 2 } })).toBe(true);
        expect(isSimMethod({ id: '', name: 'A', createdAt: 1 })).toBe(false);
        expect(isSimMethod({ id: 'a', name: 'x'.repeat(41), createdAt: 1 })).toBe(false);
        expect(isSimMethod({ id: 'a', name: 'A', createdAt: Number.NaN })).toBe(false);
        expect(isMethodId('x'.repeat(65))).toBe(false);
    });

    it('notifies subscribers on every change', () => {
        const book = new MethodBook();
        const cb = vi.fn();
        book.subscribe(cb);
        const a = added(book, 'S&R');
        book.rename(a.id, 'Breakout');
        book.setActive(a.id);
        book.recordSession(a.id, { symbol: 'S', timeframe: '60', cursorTime: 1 });
        book.remove(a.id);
        expect(cb).toHaveBeenCalledTimes(5);
    });
});

describe('importMethods', () => {
    it('adds new methods with their ids and sessions, skips ids it holds, and renames a clashing name', () => {
        const book = new MethodBook();
        book.add('S&R', 1, 'm_a');
        const session = { symbol: 'S', timeframe: '60', cursorTime: 3 };
        const added = book.importMethods([
            { id: 'm_a', name: 'Changed', createdAt: 9 },
            { id: 'm_b', name: 's&r', createdAt: 2, session },
            { id: 'm_c', name: 'S&R (2)', createdAt: 3 },
        ]);
        expect(added).toBe(2);
        expect(book.methods.map((m) => [m.id, m.name])).toEqual([['m_a', 'S&R'], ['m_b', 's&r (2)'], ['m_c', 'S&R (3)']]);
        expect(book.methods[1]!.session).toEqual(session);
    });
});

describe('tradesOfMethod', () => {
    it('treats a missing or unknown method id as "No method"', () => {
        const book = new MethodBook();
        const a = added(book, 'S&R');
        const items = [{ methodId: a.id }, {}, { methodId: 'gone' }];
        expect(tradesOfMethod(items, a.id, book)).toHaveLength(1);
        expect(tradesOfMethod(items, null, book)).toHaveLength(2);
    });
});

describe('methodSummary', () => {
    it('reports the win rate, count and net R the Stats tab reports', () => {
        const trades = [closed(1, 'tp'), closed(2, 'sl'), closed(3, 'sl'), closed(4, 'tp')];
        const stats = computeStats(trades, { pipOf: (t) => t.pip });
        expect(methodSummary(trades)).toEqual({ total: stats.total, winRate: stats.winRate, netR: stats.netR });
        expect(methodSummary(trades).winRate).toBeCloseTo(0.5);
    });

    it('is all zeros for no trades', () => {
        expect(methodSummary([])).toEqual({ total: 0, winRate: 0, netR: 0 });
    });
});

describe('method accounts', () => {
    it('keeps valid account settings only, through restore and import', () => {
        const book = new MethodBook();
        const { id } = added(book, 'S&R');
        book.setAccount(id, { startBalance: 5000 });
        book.setAccount(id, { startBalance: -1, feeRate: 2 });
        expect(book.accountOf(id)).toEqual({ startBalance: 5000 });
        const restored = new MethodBook();
        restored.restore(book.toJSON());
        expect(restored.accountOf(id)).toEqual({ startBalance: 5000 });
        const imported = new MethodBook();
        imported.importMethods(book.methods);
        expect(imported.accountOf(id)).toEqual({ startBalance: 5000 });
    });

    it('drops a bad account and keeps the method', () => {
        const book = new MethodBook();
        book.restore({ methods: [{ id: 'm_a', name: 'A', createdAt: 1, account: { startBalance: 'lots' } }, { id: 'm_b', name: 'B', createdAt: 1, account: 7 }] });
        expect(book.methods).toHaveLength(2);
        expect(book.methods.some((m) => 'account' in m)).toBe(false);
        expect(book.accountOf('m_a')).toEqual({});
    });

    it('holds an account for "No method" too, which a restore replaces', () => {
        const book = new MethodBook();
        const heard = vi.fn();
        book.subscribe(heard);
        book.setAccount(null, { startBalance: 2500, estimateRisk: 40 });
        expect(book.accountOf(null)).toEqual({ startBalance: 2500, estimateRisk: 40 });
        expect(heard).toHaveBeenCalledTimes(1);
        book.restoreDefaultAccount({ feeRate: 0.1 });
        expect(book.accountOf(null)).toEqual({ feeRate: 0.1 });
        book.restoreDefaultAccount(undefined);
        expect(book.accountOf(null)).toEqual({});
    });

    it('returns a setting to its default when it is cleared', () => {
        const book = new MethodBook();
        const { id } = added(book, 'S&R');
        book.setAccount(id, { startBalance: 5000, estimateRisk: 40 });
        book.setAccount(id, { estimateRisk: undefined });
        expect(book.accountOf(id)).toEqual({ startBalance: 5000 });
    });

    it('ignores an unknown method', () => {
        const book = new MethodBook();
        book.setAccount('m_none', { startBalance: 5000 });
        expect(book.accountOf('m_none')).toEqual({});
    });
});

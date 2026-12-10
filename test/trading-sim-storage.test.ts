// @vitest-environment jsdom
// What the simulator keeps: the saved document, the copy of an earlier release's records, and the files.
import { describe, it, expect, afterEach, vi } from 'vitest';
import doc from './fixtures/sim-document-v1.json';
import oldBackup from './fixtures/sim-backup-v1.json';
import { SIM_KEY, SIM_ORIGINAL_KEY, extrasOf, restoreSim, serializeSim, type SimExtras } from '../src/widget/trading-sim/sim-storage';
import { installTradingSimulator, methodsOf } from '../src/widget/trading-sim/sim-panel';
import { ARCHIVE_FORMAT, ARCHIVE_VERSION, DATASET_SCHEMA, buildBackup, buildDataset, parseBackup } from '../src/widget/trading-sim/trade-archive';
import { SimulationEngine, type SimTrade } from '../src/widget/trading-sim/sim-engine';
import { PipSizes } from '../src/widget/trading-sim/pip-sizes';
import { MethodBook } from '../src/widget/trading-sim/methods';
import { TradeEvidence } from '../src/widget/trading-sim/trade-evidence';
import { statePersistenceHandlers, type WidgetContext } from '../src/widget/contributions';
import { setupSession, type Download } from './support/sim-harness';

const stores = () => ({ engine: new SimulationEngine(), pips: new PipSizes(), evidence: new TradeEvidence(null, () => {}), methods: new MethodBook(), extras: {} as SimExtras });

function load(payload: unknown, s = stores()) {
    restoreSim(payload, s.engine, s.pips, s.evidence, s.methods, s.extras);
    return { ...s, save: () => serializeSim(s.engine, s.pips, s.evidence, s.methods)! };
}

afterEach(() => document.body.replaceChildren());

describe('the saved document', () => {
    it("loads today's document and saves every record unchanged", () => {
        const { save, extras } = load(doc);
        const saved = save();
        expect(saved.trades).toEqual(doc.trades);
        expect(saved.orders).toEqual(doc.orders);
        expect(saved.pipSizes).toEqual(doc.pipSizes);
        expect(saved.methods).toEqual(doc.methods);
        expect(saved.settings).toEqual(doc.settings);
        expect(saved.schema).toBe(2);
        expect(extras.original).toEqual({ trades: doc.trades, orders: doc.orders });
    });

    it('keeps a record it cannot load in the safety copy', () => {
        const { save, extras } = load({ ...doc, trades: [...doc.trades, { id: 'bad' }] });
        expect(extras.original!.trades).toContainEqual({ id: 'bad' });
        expect(save().trades).toEqual(doc.trades);
    });

    it('takes the safety copy once', () => {
        const first = { trades: [], orders: [] };
        const s = stores();
        s.extras.original = first;
        load(doc, s);
        expect(s.extras.original).toBe(first);
    });

    it('copies nothing from a marked document, or from one without records', () => {
        expect(load({ ...doc, schema: 2 }).extras.original).toBeUndefined();
        expect(load({ trades: [], orders: [], pipSizes: { BTCUSDT: 1 } }).extras.original).toBeUndefined();
    });

    it('keeps the "No method" account, which alone is worth saving', () => {
        const { methods, save } = load({ trades: [], settings: { account: { startBalance: 5000, feeRate: -1 } } });
        expect(methods.accountOf(null)).toEqual({ startBalance: 5000 });
        expect(save().settings).toEqual({ screenshots: true, account: { startBalance: 5000 } });
    });
});

describe('the safety copy', () => {
    installTradingSimulator();
    const handler = (key: string) => statePersistenceHandlers('global').find((h) => h.key === key)!;
    const shell = (): WidgetContext => ({ host: document.createElement('div'), i18n: { t: () => '' }, toast: () => {} }) as unknown as WidgetContext;

    it('is saved under its own key', () => {
        const ctx = shell();
        const copy = { trades: [{ id: 'bad' }], orders: [] };
        handler(SIM_ORIGINAL_KEY).restore(copy, ctx);
        handler(SIM_ORIGINAL_KEY).restore('junk', ctx);
        expect(handler(SIM_ORIGINAL_KEY).serialize(ctx)).toEqual(copy);
        expect(handler(SIM_ORIGINAL_KEY).serialize(shell())).toBeUndefined();
    });

    it('is the older one when a document carries both', () => {
        // An earlier release saves the records again without the mark, and round-trips the copy untouched.
        const ctx = shell();
        const older = { trades: doc.trades, orders: doc.orders };
        const ext: Record<string, unknown> = { [SIM_KEY]: { ...doc, trades: doc.trades.slice(0, 1) }, [SIM_ORIGINAL_KEY]: older };
        for (const h of statePersistenceHandlers('global')) if (h.key in ext) h.restore(ext[h.key], ctx);
        expect(extrasOf(ctx).original).toEqual(older);
    });

    it('goes with Clear history, even when no record could be loaded', () => {
        const t = setupSession();
        restoreSim({ trades: [{ id: 'bad' }] }, t.engine, t.pips, t.evidence, methodsOf(t.ctx), extrasOf(t.ctx));
        expect(extrasOf(t.ctx).original).toBeDefined();
        const changed = vi.spyOn(t.ctx, 'stateChanged');
        t.session.clearHistory();
        expect(extrasOf(t.ctx).original).toBeUndefined();
        expect(changed).toHaveBeenCalled();
    });
});

const input = { trades: [] as SimTrade[], orders: [], pipSizes: {}, windows: {}, images: {}, includeImages: false, now: 1 };
const sized = { ...(doc.trades[0] as unknown as SimTrade), notional: 1000, leverage: 10, feeRate: 0.05 };

describe('the backup file', () => {
    it('reads a version 1 backup', () => {
        const parsed = parseBackup(JSON.stringify(oldBackup));
        expect(parsed).toMatchObject({ ok: true, invalid: 0 });
        if (!parsed.ok) return;
        expect(parsed.backup.trades).toEqual(oldBackup.trades);
        expect(parsed.backup.orders).toEqual(oldBackup.orders);
        expect(parsed.backup.methods).toEqual(oldBackup.methods);
        expect(parsed.backup.account).toBeUndefined();
    });

    it('keeps size, leverage and account through a version 2 round trip', () => {
        const methods = [{ id: 'm_1', name: 'A', createdAt: 1, account: { startBalance: 700 } }];
        const parsed = parseBackup(JSON.stringify(buildBackup({ ...input, trades: [sized], methods, account: { startBalance: 5000 } })));
        expect(ARCHIVE_VERSION).toBe(2);
        expect(parsed.ok && parsed.backup.trades[0]).toMatchObject({ notional: 1000, leverage: 10, feeRate: 0.05 });
        expect(parsed.ok && parsed.backup.account).toEqual({ startBalance: 5000 });
        expect(parsed.ok && parsed.backup.methods).toEqual(methods);
    });

    it('removes what cannot be used and keeps the record', () => {
        const file = { ...buildBackup({ ...input, trades: [{ ...sized, leverage: 500 }] }), account: { startBalance: -1 } };
        const parsed = parseBackup(JSON.stringify(file));
        expect(parsed).toMatchObject({ ok: true, invalid: 0 });
        if (!parsed.ok) return;
        expect(parsed.backup.trades[0]).not.toHaveProperty('leverage');
        expect(parsed.backup.account).toBeUndefined();
    });

    it('refuses a version 3 file', () => {
        expect(parseBackup(JSON.stringify({ format: ARCHIVE_FORMAT, version: 3 }))).toEqual({ ok: false, reason: 'version' });
    });

    it('carries the "No method" account out, and in only when none is set', async () => {
        const downloads: Download[] = [];
        const t = setupSession({ downloads });
        const account = () => methodsOf(t.ctx).accountOf(null);
        await t.session.importText(JSON.stringify(buildBackup({ ...input, account: { startBalance: 5000 } })));
        await t.session.importText(JSON.stringify(buildBackup({ ...input, account: { startBalance: 9 } })));
        expect(account()).toEqual({ startBalance: 5000 });
        await t.session.exportBackup();
        expect(parseBackup(downloads[0]!.text)).toMatchObject({ ok: true, backup: { account: { startBalance: 5000 } } });
    });
});

describe('the dataset file', () => {
    it('writes the money fields of each line', () => {
        const rows = buildDataset({ trades: [{ ...sized, liquidated: true }, doc.trades[1] as unknown as SimTrade], orders: [], windows: {} })
            .trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
        expect(DATASET_SCHEMA).toBe(2);
        expect(rows[0]).toMatchObject({ schema: 2, notional: 1000, leverage: 10, fee_rate: 0.05, liquidated: true });
        expect(rows[1]).toMatchObject({ notional: null, leverage: null, fee_rate: null, liquidated: false });
    });
});

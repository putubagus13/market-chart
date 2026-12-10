// What the shell's document keeps of the simulator, and how it comes back. The document is
// untrusted: every part is validated by its owner on the way in.
import type { WidgetContext } from '../contributions';
import type { SimulationEngine } from './sim-engine';
import type { MethodBook } from './methods';
import type { PipSizes } from './pip-sizes';
import type { TradeEvidence } from './trade-evidence';
import { cleanPrefs, type TicketPrefs } from './ticket';

/** The mark of a document this release wrote. */
export const SIM_SCHEMA = 2;
export const SIM_KEY = 'vela.tradingSim';
/** Where the records an earlier release wrote are kept as they were. Nothing reads them. */
export const SIM_ORIGINAL_KEY = 'vela.tradingSim.original';

/** What the document carries beside the simulator's stores. */
export interface SimExtras {
    original?: { trades: unknown[]; orders: unknown[] };
    /** How the order ticket was last sized. */
    ticket?: TicketPrefs;
}

const held = new WeakMap<HTMLElement, SimExtras>();

export function extrasOf(ctx: Pick<WidgetContext, 'host'>): SimExtras {
    let e = held.get(ctx.host);
    if (!e) held.set(ctx.host, (e = {}));
    return e;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** What the shell's document keeps of the simulator, or undefined when there is nothing to keep. */
export function serializeSim(engine: SimulationEngine, pips: PipSizes, evidence: TradeEvidence, methods: MethodBook, extras?: SimExtras): Record<string, unknown> | undefined {
    const pipSizes = pips.toJSON();
    const account = methods.accountOf(null);
    const hasAccount = Object.keys(account).length > 0;
    const ticket = extras?.ticket;
    if (!(engine.history.length || engine.orderLog.length || Object.keys(pipSizes).length || !evidence.screenshots || methods.methods.length || hasAccount || ticket)) return undefined;
    return { schema: SIM_SCHEMA, ...engine.toJSON(), pipSizes, settings: { screenshots: evidence.screenshots, ...(hasAccount ? { account } : {}), ...(ticket ? { ticket } : {}) }, methods: methods.toJSON() };
}

export function restoreSim(payload: unknown, engine: SimulationEngine, pips: PipSizes, evidence: TradeEvidence, methods: MethodBook, into?: SimExtras): void {
    const saved = isRecord(payload) ? payload : {};
    const settings = isRecord(saved.settings) ? saved.settings : {};
    // Before anything is validated or written again, keep what an earlier release saved, as it saved it.
    if (into && saved.schema !== SIM_SCHEMA && (listOf(saved.trades).length || listOf(saved.orders).length)) {
        into.original ??= JSON.parse(JSON.stringify({ trades: listOf(saved.trades), orders: listOf(saved.orders) })) as SimExtras['original'];
    }
    engine.restoreHistory(payload);
    methods.restore(saved.methods);
    methods.restoreDefaultAccount(settings.account);
    pips.restore(saved.pipSizes);
    if (typeof settings.screenshots === 'boolean') evidence.screenshots = settings.screenshots;
    const ticket = cleanPrefs(settings.ticket);
    if (into && ticket) into.ticket = ticket;
}

/** Take back a saved copy. It replaces one just taken: the saved one is older. */
export function restoreOriginal(payload: unknown, into: SimExtras): void {
    if (isRecord(payload) && Array.isArray(payload.trades)) into.original = { trades: payload.trades, orders: listOf(payload.orders) };
}

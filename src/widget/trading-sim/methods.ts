// The user's trading methods ("S&R", "Breakout", …): the simulator groups its trades by them, shows each one's
// results on a card, and remembers where each one's last bar replay stood so it can be continued. Pure data — no DOM.
import { cleanAccountSettings, type AccountSettings } from './account';
import { computeStats } from './sim-stats';
import type { SimTrade } from './sim-engine';
import { MAX_METHOD_ID, isMethodId } from './trade-labels';

export { MAX_METHOD_ID, isMethodId };

/** "No method" where a method id is expected (menus, filters). Never a real id: ids are generated as `m_…`. */
export const NO_METHOD = 'none';

export const MAX_METHODS = 30;
export const MAX_METHOD_NAME = 40;

/** Where a method's last bar replay stood: the chart's symbol and timeframe, and the replay's bar time. */
export interface MethodSession {
    symbol: string;
    timeframe: string;
    cursorTime: number;
}

export interface SimMethod {
    id: string;
    name: string;
    createdAt: number;
    session?: MethodSession;
    /** The method's demo account, where it differs from the defaults. */
    account?: AccountSettings;
}

export type AddResult = { ok: true; method: SimMethod } | { ok: false; reason: 'empty' | 'duplicate' | 'full' };

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isSession(v: unknown): v is MethodSession {
    return isRecord(v) && typeof v.symbol === 'string' && v.symbol !== '' && typeof v.timeframe === 'string' && v.timeframe !== '' && finite(v.cursorTime);
}

/** Whether `v` has the shape of a saved method (untrusted input: storage and backup files). A bad session alone does not reject it. */
export function isSimMethod(v: unknown): v is SimMethod {
    return isRecord(v) && isMethodId(v.id) && typeof v.name === 'string' && v.name.trim() !== '' && v.name.length <= MAX_METHOD_NAME && finite(v.createdAt);
}

const cleanName = (name: string): string => name.trim().slice(0, MAX_METHOD_NAME);
const key = (name: string): string => name.trim().toLowerCase();

let counter = 0;
const freshId = (now: number): string => `m_${now.toString(36)}_${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export class MethodBook {
    private list: SimMethod[] = [];
    private active: string | null = null;
    /** The account of "No method". */
    private defaultAccount: AccountSettings = {};
    private readonly listeners = new Set<() => void>();

    get methods(): readonly SimMethod[] {
        return this.list;
    }

    /** The method new orders join, or null for none ("No method"). */
    get activeId(): string | null {
        return this.active;
    }

    has(id: string | undefined): boolean {
        return id !== undefined && this.list.some((m) => m.id === id);
    }

    nameOf(id: string | undefined): string | null {
        return this.list.find((m) => m.id === id)?.name ?? null;
    }

    /** Add a method named `name` (trimmed, cut to {@link MAX_METHOD_NAME}). `id` is for imports and tests. */
    add(name: string, now: number, id?: string): AddResult {
        const clean = cleanName(name);
        if (!clean) return { ok: false, reason: 'empty' };
        if (this.list.some((m) => key(m.name) === key(clean))) return { ok: false, reason: 'duplicate' };
        if (this.list.length >= MAX_METHODS) return { ok: false, reason: 'full' };
        const method: SimMethod = { id: id !== undefined && isMethodId(id) && !this.has(id) ? id : freshId(now), name: clean, createdAt: now };
        this.list = [...this.list, method];
        this.emit();
        return { ok: true, method };
    }

    rename(id: string, name: string): AddResult {
        const current = this.list.find((m) => m.id === id);
        if (!current) return { ok: false, reason: 'empty' };
        const clean = cleanName(name);
        if (!clean) return { ok: false, reason: 'empty' };
        if (this.list.some((m) => m.id !== id && key(m.name) === key(clean))) return { ok: false, reason: 'duplicate' };
        const method = { ...current, name: clean };
        this.list = this.list.map((m) => (m.id === id ? method : m));
        this.emit();
        return { ok: true, method };
    }

    /** Remove a method. Its trades are the caller's to reassign (see `SimulationEngine.unassignMethod`). */
    remove(id: string): boolean {
        if (!this.has(id)) return false;
        this.list = this.list.filter((m) => m.id !== id);
        if (this.active === id) this.active = null;
        this.emit();
        return true;
    }

    /** Make `id` the method new orders join; null for none. An id the book does not hold is ignored. */
    setActive(id: string | null): void {
        if (id !== null && !this.has(id)) return;
        if (id === this.active) return;
        this.active = id;
        this.emit();
    }

    /** What the user set on the account of a method, or of "No method" (`null`). */
    accountOf(id: string | null): AccountSettings {
        return { ...(id === null ? this.defaultAccount : this.list.find((m) => m.id === id)?.account) };
    }

    /** Change an account's settings. A value that cannot be used is ignored; `undefined` goes back to the default. */
    setAccount(id: string | null, patch: AccountSettings): void {
        if (id !== null && !this.has(id)) return;
        const next: AccountSettings = { ...this.accountOf(id), ...cleanAccountSettings(patch) };
        for (const field of Object.keys(patch) as Array<keyof AccountSettings>) if (patch[field] === undefined) delete next[field];
        const before = this.accountOf(id);
        if (next.startBalance === before.startBalance && next.feeRate === before.feeRate && next.estimateRisk === before.estimateRisk) return;
        if (id === null) this.defaultAccount = next;
        else this.list = this.list.map((m) => (m.id === id ? withAccount(m, next) : m));
        this.emit();
    }

    /** Replace the "No method" account with a saved one (untrusted). */
    restoreDefaultAccount(raw: unknown): void {
        this.defaultAccount = cleanAccountSettings(raw);
        this.emit();
    }

    recordSession(id: string, session: MethodSession): void {
        if (!this.has(id) || !isSession(session)) return;
        const prev = this.list.find((m) => m.id === id)?.session;
        if (prev && prev.symbol === session.symbol && prev.timeframe === session.timeframe && prev.cursorTime === session.cursorTime) return;
        this.list = this.list.map((m) => (m.id === id ? { ...m, session: { ...session } } : m));
        this.emit();
    }

    /**
     * Merge methods from a backup: an id the book holds is skipped (never overwritten); a new one keeps its id and
     * session, and a name already in use gets the next free " (n)". Returns how many were added.
     */
    importMethods(list: readonly SimMethod[]): number {
        let added = 0;
        for (const m of list) {
            if (this.has(m.id) || !isSimMethod(m) || this.list.length >= MAX_METHODS) continue;
            const r = this.add(this.freeName(m.name), m.createdAt, m.id);
            if (!r.ok) continue;
            added += 1;
            if (m.session) this.recordSession(r.method.id, m.session);
            if (m.account) this.setAccount(r.method.id, cleanAccountSettings(m.account));
        }
        return added;
    }

    /** `name` if no method uses it, else its base with the next free " (n)", cut to fit the name limit. */
    private freeName(name: string): string {
        const clean = cleanName(name);
        const taken = (n: string): boolean => this.list.some((m) => key(m.name) === key(n));
        if (!taken(clean)) return clean;
        const base = clean.replace(/\s\(\d+\)$/, '');
        for (let n = 2; ; n += 1) {
            const suffix = ` (${n})`;
            const candidate = `${base.slice(0, MAX_METHOD_NAME - suffix.length)}${suffix}`;
            if (!taken(candidate)) return candidate;
        }
    }

    toJSON(): { methods: SimMethod[]; active: string | null } {
        return { methods: this.list.map((m) => ({ ...m, ...(m.session ? { session: { ...m.session } } : {}), ...(m.account ? { account: { ...m.account } } : {}) })), active: this.active };
    }

    /** Load a saved payload (untrusted): malformed methods and repeated ids are skipped, a bad session is dropped. */
    restore(payload: unknown): void {
        const raw = isRecord(payload) && Array.isArray(payload.methods) ? payload.methods : [];
        const list: SimMethod[] = [];
        for (const m of raw) {
            if (!isSimMethod(m) || list.some((x) => x.id === m.id) || list.length >= MAX_METHODS) continue;
            list.push(withAccount({ id: m.id, name: m.name, createdAt: m.createdAt, ...(isSession(m.session) ? { session: { ...m.session } } : {}) }, cleanAccountSettings(m.account)));
        }
        this.list = list;
        const active = isRecord(payload) ? payload.active : null;
        this.active = typeof active === 'string' && list.some((m) => m.id === active) ? active : null;
        this.emit();
    }

    subscribe(cb: () => void): () => void {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
    }

    private emit(): void {
        for (const cb of [...this.listeners]) cb();
    }
}

/** `method` with `account`, or without the key when nothing is set. */
function withAccount(method: SimMethod, account: AccountSettings): SimMethod {
    const { account: _old, ...rest } = method;
    return Object.keys(account).length ? { ...rest, account } : rest;
}

/**
 * The items of one method. `null` is "No method": items without one, and items whose method the book no longer
 * holds (deleted, or restored from an older document), so nothing ever falls out of every card.
 */
export function tradesOfMethod<T extends { methodId?: string }>(items: readonly T[], methodId: string | null, book: MethodBook): T[] {
    if (methodId === null) return items.filter((x) => !book.has(x.methodId));
    return items.filter((x) => x.methodId === methodId);
}

export interface MethodSummary {
    total: number;
    /** 0..1, the Stats tab's win rate. */
    winRate: number;
    netR: number;
}

/** What a method's card shows, computed exactly as the Stats tab computes it. */
export function methodSummary(trades: readonly SimTrade[]): MethodSummary {
    const s = computeStats(trades, { pipOf: (t) => t.pip });
    return { total: s.total, winRate: s.winRate, netR: s.netR };
}

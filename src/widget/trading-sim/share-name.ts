// The name on a share card: how it is cleaned and shown, and the one the user typed last, which the
// dialog offers again. Pure apart from the per-host memory.
import type { WidgetContext } from '../contributions';

/** Most characters of a name the card shows. */
export const MAX_NAME = 24;

/** The shell's saved-document entry that keeps the last name. */
export const SHARE_KEY = 'vela.tradingSim.share';

export interface ShareName {
    /** What the footer prints: a handle with a leading `@`, or the name as typed when it has spaces. */
    display: string;
    /** One or two characters for the avatar. */
    initials: string;
}

/** The typed text without surrounding spaces or one leading `@`, cut to {@link MAX_NAME} characters (not UTF-16 units). */
function clean(raw: string): string {
    const typed = raw.trim().replace(/^@/, '').trim();
    return Array.from(typed).slice(0, MAX_NAME).join('');
}

export function normalizeShareName(raw: string): ShareName | null {
    const name = clean(raw);
    if (name === '') return null;
    const words = name.split(/\s+/);
    const letters = words.length > 1 ? words.slice(0, 2).map((w) => Array.from(w)[0]!) : Array.from(name).slice(0, 2);
    return { display: words.length > 1 ? name : `@${name}`, initials: letters.join('').toUpperCase() };
}

const held = new WeakMap<HTMLElement, { name: string }>();

function slotOf(host: HTMLElement): { name: string } {
    let slot = held.get(host);
    if (!slot) held.set(host, (slot = { name: '' }));
    return slot;
}

export function shareNameOf(ctx: Pick<WidgetContext, 'host' | 'stateChanged'>): { get(): string; set(name: string): void } {
    const slot = slotOf(ctx.host);
    return {
        get: () => slot.name,
        set(name) {
            const next = clean(name);
            if (next === slot.name) return;
            slot.name = next;
            ctx.stateChanged();
        },
    };
}

export function serializeShareName(ctx: Pick<WidgetContext, 'host'>): { name: string } | undefined {
    const { name } = slotOf(ctx.host);
    return name === '' ? undefined : { name };
}

/** The payload comes from a saved document: anything but `{ name: string }` is ignored. */
export function restoreShareName(payload: unknown, ctx: Pick<WidgetContext, 'host'>): void {
    if (typeof payload !== 'object' || payload === null) return;
    const { name } = payload as { name?: unknown };
    if (typeof name === 'string') slotOf(ctx.host).name = clean(name);
}

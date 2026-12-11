// @vitest-environment jsdom
// The name on a share card: how it is cleaned, shown, and remembered between visits.
import { describe, it, expect, vi } from 'vitest';
import { MAX_NAME, SHARE_KEY, normalizeShareName, restoreShareName, serializeShareName, shareNameOf } from '../src/widget/trading-sim/share-name';
import { installTradingSimulator } from '../src/widget/trading-sim/sim-panel';
import { statePersistenceHandlers } from '../src/widget/contributions';

function holder() {
    const stateChanged = vi.fn();
    return { host: document.createElement('div'), stateChanged };
}

describe('normalizeShareName', () => {
    it('shows a name without spaces as a handle, with two initials', () => {
        expect(normalizeShareName('putubagus')).toEqual({ display: '@putubagus', initials: 'PU' });
    });

    it('does not double an @ the user typed', () => {
        expect(normalizeShareName('@putubagus')).toEqual({ display: '@putubagus', initials: 'PU' });
    });

    it('shows a name with spaces as typed, with the first letter of each of two words', () => {
        expect(normalizeShareName('Putu Bagus')).toEqual({ display: 'Putu Bagus', initials: 'PB' });
        expect(normalizeShareName('Putu Bagus Eka')).toEqual({ display: 'Putu Bagus Eka', initials: 'PB' });
    });

    it('has no name for empty text, spaces, or a lone @', () => {
        expect(normalizeShareName('')).toBeNull();
        expect(normalizeShareName('   ')).toBeNull();
        expect(normalizeShareName('@')).toBeNull();
    });

    it('cuts a long name to 24 characters before adding the @', () => {
        const name = normalizeShareName('a'.repeat(40))!;
        expect(MAX_NAME).toBe(24);
        expect(name.display).toBe(`@${'a'.repeat(24)}`);
    });

    it('counts an emoji as one character and can start the initials with it', () => {
        expect(normalizeShareName('😀abc')!.initials.startsWith('😀')).toBe(true);
        expect(normalizeShareName('😀'.repeat(30))!.display).toBe(`@${'😀'.repeat(24)}`);
    });

    it('accepts right-to-left text', () => {
        expect(normalizeShareName('مرحبا')!.display).toBe('@مرحبا');
    });
});

describe('the remembered name', () => {
    it('keeps what was set, per host, and marks the saved state as changed once', () => {
        const ctx = holder();
        const other = holder();
        shareNameOf(ctx).set('putu');
        expect(shareNameOf(ctx).get()).toBe('putu');
        expect(shareNameOf(other).get()).toBe('');
        expect(ctx.stateChanged).toHaveBeenCalledTimes(1);
    });

    it('does not mark the saved state as changed when the name is the same', () => {
        const ctx = holder();
        shareNameOf(ctx).set('putu');
        shareNameOf(ctx).set('putu');
        expect(ctx.stateChanged).toHaveBeenCalledTimes(1);
    });

    it('saves the name, and nothing when there is none', () => {
        const ctx = holder();
        expect(serializeShareName(ctx)).toBeUndefined();
        shareNameOf(ctx).set('putu');
        expect(serializeShareName(ctx)).toEqual({ name: 'putu' });
    });

    it('restores a saved name and ignores anything else', () => {
        const ctx = holder();
        for (const bad of [null, undefined, 5, 'putu', [], { name: 5 }, { nom: 'x' }]) restoreShareName(bad, ctx);
        expect(shareNameOf(ctx).get()).toBe('');
        restoreShareName({ name: 'putu' }, ctx);
        expect(shareNameOf(ctx).get()).toBe('putu');
        restoreShareName({ name: 'b'.repeat(60) }, ctx);
        expect(shareNameOf(ctx).get()).toBe('b'.repeat(24));
    });

    it('is saved with the document once the simulator is installed', () => {
        installTradingSimulator();
        expect(statePersistenceHandlers('global').map((h) => h.key)).toContain(SHARE_KEY);
    });
});

// The brand a host hands the share card: given whole or by a loader, and never allowed to break the card.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { resolveShareBrand, shareCardOf, type ShareBrand } from '../src/widget/trading-sim/share-brand';
import type { WidgetContext } from '../src/widget/contributions';

const brand: ShareBrand = { name: 'Acme', url: 'acme.test' };

describe('resolveShareBrand', () => {
    it('returns a brand given whole', async () => {
        expect(await resolveShareBrand(brand)).toBe(brand);
    });

    it('awaits a loader, sync or async', async () => {
        expect(await resolveShareBrand(() => brand)).toBe(brand);
        expect(await resolveShareBrand(async () => brand)).toBe(brand);
    });

    it('has no brand when none was given', async () => {
        expect(await resolveShareBrand(undefined)).toBeNull();
    });

    it('has no brand, and does not throw, when the loader rejects or throws', async () => {
        expect(await resolveShareBrand(() => Promise.reject(new Error('offline')))).toBeNull();
        expect(
            await resolveShareBrand(() => {
                throw new Error('boom');
            }),
        ).toBeNull();
    });

    it('has no brand for a value that is not one', async () => {
        expect(await resolveShareBrand(() => ({}) as ShareBrand)).toBeNull();
        expect(await resolveShareBrand(() => ({ name: 5 }) as unknown as ShareBrand)).toBeNull();
        expect(await resolveShareBrand(() => null as unknown as ShareBrand)).toBeNull();
        expect(await resolveShareBrand({ name: '' })).toBeNull();
    });
});

describe('resolveShareBrand, when a brand was given but cannot be used', () => {
    afterEach(() => vi.restoreAllMocks());

    it('says why on the console, so a plain card is not a mystery', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await resolveShareBrand(() => Promise.reject(new Error('chunk 404')))).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]![0])).toMatch(/shareCard.*chunk 404/);

        warn.mockClear();
        expect(await resolveShareBrand(() => ({}) as ShareBrand)).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]![0])).toMatch(/shareCard.*name/);
    });

    it('stays quiet when the host gave no brand at all: a neutral card is then the plan', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await resolveShareBrand(undefined)).toBeNull();
        expect(warn).not.toHaveBeenCalled();
    });
});

describe('shareCardOf', () => {
    it('reads the option the workspace put on the context', () => {
        expect(shareCardOf({ shareCard: brand } as unknown as WidgetContext)).toBe(brand);
    });

    it('is undefined on a context without it', () => {
        expect(shareCardOf({} as WidgetContext)).toBeUndefined();
    });
});

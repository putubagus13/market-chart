// @vitest-environment jsdom
// The `shareCard` workspace option reaches the contributions through the workspace context.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

import { VelaWorkspace } from '../src/workspace/VelaWorkspace';
import type { ShareBrand } from '../src/workspace';

beforeAll(() => {
    Element.prototype.animate ??= (() => ({ cancel() {}, finish() {}, addEventListener() {} })) as unknown as Element['animate'];
});

afterEach(() => document.body.replaceChildren());

function mountWorkspace(opts: Record<string, unknown> = {}): VelaWorkspace {
    const host = document.createElement('div');
    document.body.append(host);
    return new VelaWorkspace(host, { layout: '1', ...opts } as never);
}

describe('the shareCard option', () => {
    it('is on the context as given', () => {
        const brand: ShareBrand = { name: 'Acme' };
        const ws = mountWorkspace({ shareCard: brand });
        expect(ws.context().shareCard).toBe(brand);
        ws.destroy();
    });

    it('is a loader on the context when given as one', () => {
        const load = (): ShareBrand => ({ name: 'Acme' });
        const ws = mountWorkspace({ shareCard: load });
        expect(ws.context().shareCard).toBe(load);
        ws.destroy();
    });

    it('is undefined without the option', () => {
        const ws = mountWorkspace();
        expect(ws.context().shareCard).toBeUndefined();
        ws.destroy();
    });
});

// @vitest-environment jsdom
// How the input controller hands the pointer to the order lines: before the drawings and the pan,
// with Escape and a taken-back pointer cancelling the drag.
import { describe, it, expect, vi } from 'vitest';
import { InputController, type InputControllerDeps } from '../src/renderers/native/core/InputController';
import { CoordinateSystem } from '../src/renderers/native/core/CoordinateSystem';

type Listener = (e: unknown) => void;

function target() {
    const listeners = new Map<string, Set<Listener>>();
    return {
        addEventListener(type: string, fn: Listener) {
            (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn);
        },
        removeEventListener(type: string, fn: Listener) {
            listeners.get(type)?.delete(fn);
        },
        fire(type: string, e: unknown) {
            for (const fn of [...(listeners.get(type) ?? [])]) fn(e);
        },
    };
}

function harness(claim: boolean) {
    const cs = new CoordinateSystem();
    cs.setSize(800, 200, 1);
    cs.setBars([1000, 2000, 3000, 4000, 5000]);
    cs.setViewport({ barSpacing: 50, rightOffset: 2 });
    const deps = {
        getCoords: () => cs,
        apply: vi.fn(),
        zoomTo: vi.fn(),
        fling: vi.fn(),
        onPointerMove: vi.fn(),
        onClick: vi.fn(),
        beginPriceScale: vi.fn(),
        priceScaleBy: vi.fn(),
        beginPricePan: () => false,
        pricePanBy: vi.fn(),
        resetPriceScale: vi.fn(),
        dataDblClick: vi.fn(),
        paneSeparatorAt: () => false,
        beginPaneResize: vi.fn(),
        paneResizeBy: vi.fn(),
        resetPaneSize: vi.fn(),
        resetView: vi.fn(),
        drawingsClaim: vi.fn(() => true),
        drawingsPointerDown: vi.fn(),
        drawingsCursor: vi.fn(() => 'pointer'),
        orderLinesClaim: vi.fn(() => claim),
        orderLinesPointerDown: vi.fn(),
        orderLinesPointerMove: vi.fn(),
        orderLinesPointerUp: vi.fn(),
        orderLinesCancel: vi.fn(),
        orderLinesCursor: vi.fn((): string | null => (claim ? 'ns-resize' : null)),
    } satisfies InputControllerDeps;
    const ctl = new InputController(deps);
    const win = target();
    const style = { cursor: '', setProperty() {} };
    const el = Object.assign(target(), {
        ownerDocument: { defaultView: win },
        style,
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        setPointerCapture() {},
        releasePointerCapture() {},
    });
    ctl.attach(el as unknown as HTMLElement);
    const base = { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: 50, shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 0, preventDefault() {} };
    const fire = (type: string, over: Record<string, unknown> = {}): void => el.fire(type, { ...base, ...over });
    const key = (k: string) => {
        const e = { key: k, repeat: false, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
        win.fire('keydown', e);
        return e;
    };
    return { ctl, deps, fire, key, style };
}

describe('InputController and order lines', () => {
    it('gives a press on a line to the lines, before drawings, without panning', () => {
        const h = harness(true);
        h.fire('pointerdown');
        h.fire('pointermove', { clientY: 80 });
        h.fire('pointerup', { clientY: 80 });
        expect(h.deps.orderLinesPointerDown).toHaveBeenCalledWith(100, 50, false);
        expect(h.deps.orderLinesPointerMove).toHaveBeenCalledWith(100, 80);
        expect(h.deps.orderLinesPointerUp).toHaveBeenCalledWith(100, 80);
        expect(h.deps.drawingsClaim).not.toHaveBeenCalled();
        expect(h.deps.apply).not.toHaveBeenCalled();
        expect(h.deps.onClick).not.toHaveBeenCalled();
    });

    it('leaves any other press to the drawings', () => {
        const h = harness(false);
        h.fire('pointerdown');
        h.fire('pointerup');
        expect(h.deps.orderLinesPointerDown).not.toHaveBeenCalled();
        expect(h.deps.drawingsPointerDown).toHaveBeenCalled();
    });

    it('reads a finger as a finger', () => {
        const h = harness(true);
        h.fire('pointerdown', { pointerType: 'touch' });
        expect(h.deps.orderLinesClaim).toHaveBeenCalledWith(100, 50, true);
        expect(h.deps.orderLinesPointerDown).toHaveBeenCalledWith(100, 50, true);
    });

    it('ignores the jitter of a press', () => {
        const h = harness(true);
        h.fire('pointerdown');
        h.fire('pointermove', { clientY: 51 });
        expect(h.deps.orderLinesPointerMove).not.toHaveBeenCalled();
    });

    it('cancels on Escape, never releasing', () => {
        const h = harness(true);
        h.fire('pointerdown');
        h.fire('pointermove', { clientY: 80 });
        const e = h.key('Escape');
        h.fire('pointermove', { clientY: 90 });
        h.fire('pointerup', { clientY: 90 });
        expect(h.deps.orderLinesCancel).toHaveBeenCalledTimes(1);
        expect(e.stopPropagation).toHaveBeenCalled(); // Escape ends the drag and nothing else
        expect(h.deps.orderLinesPointerMove).toHaveBeenCalledTimes(1);
        expect(h.deps.orderLinesPointerUp).not.toHaveBeenCalled();
        expect(h.deps.apply).not.toHaveBeenCalled();
        expect(h.deps.onClick).not.toHaveBeenCalled();
    });

    it('cancels on pointercancel, never releasing', () => {
        const h = harness(true);
        h.fire('pointerdown');
        h.fire('pointermove', { clientY: 80 });
        h.fire('pointercancel', { clientY: 80 });
        expect(h.deps.orderLinesCancel).toHaveBeenCalledTimes(1);
        expect(h.deps.orderLinesPointerUp).not.toHaveBeenCalled();
    });

    it('leaves Escape alone while nothing is dragged', () => {
        const h = harness(true);
        const e = h.key('Escape');
        expect(h.deps.orderLinesCancel).not.toHaveBeenCalled();
        expect(e.stopPropagation).not.toHaveBeenCalled();
    });

    it("shows the line's cursor over a drawing's", () => {
        const h = harness(true);
        h.fire('pointermove');
        expect(h.style.cursor).toBe('ns-resize');
    });
});

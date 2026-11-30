// @vitest-environment jsdom
// A label's hover tooltip: shown after a short hover. Plain text keeps its line breaks; a text
// with tab-separated `label<TAB>value` lines reads as a small table under a bold title.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { LabelTooltip } from '../src/renderers/native/chrome/LabelTooltip';
import { DARK_THEME } from '../src/core/theme';

const hover = (el: HTMLElement, x: number, y: number): void => {
    const e = new Event('pointermove');
    Object.assign(e, { pointerType: 'mouse', clientX: x, clientY: y });
    el.dispatchEvent(e);
};

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

/** Hover a plot whose label carries `text`; returns the tooltip element. */
function open(text: string): { tip: HTMLElement; destroy: () => void } {
    vi.useFakeTimers();
    const plot = document.createElement('div');
    document.body.appendChild(plot);
    const tooltip = new LabelTooltip(plot, { theme: () => DARK_THEME, lookup: () => text });
    hover(plot, 10, 10);
    vi.advanceTimersByTime(400);
    return { tip: plot.lastElementChild as HTMLElement, destroy: () => tooltip.destroy() };
}

describe('LabelTooltip', () => {
    it('shows a plain multi-line tooltip line by line', () => {
        const { tip, destroy } = open('Score 72 (B)\nSweep 20/20');
        expect(tip.textContent).toBe('Score 72 (B)\nSweep 20/20');
        expect(tip.style.whiteSpace).toBe('pre-line');
        expect(tip.querySelector('[data-tip-row]')).toBeNull();
        destroy();
    });

    it('reads tab-separated lines as rows of a table, under a bold title', () => {
        const { tip, destroy } = open('Score 68 · Tier B\nBearish · OB + FVG\n\nSweep\t15/20\nDisplacement\t9.3/15\nSession\t0/5\nTarget\t2.4R\n\nTapped');
        const title = tip.querySelector<HTMLElement>('[data-tip-title]')!;
        expect(title.textContent).toBe('Score 68 · Tier B');
        expect(title.style.fontWeight).toBe('600');
        const rows = [...tip.querySelectorAll<HTMLElement>('[data-tip-row]')];
        expect(rows.map((r) => [r.querySelector('[data-tip-label]')!.textContent, r.querySelector('[data-tip-value]')!.textContent])).toEqual([
            ['Sweep', '15/20'],
            ['Displacement', '9.3/15'],
            ['Session', '0/5'],
            ['Target', '2.4R'],
        ]);
        // a `n/max` value gets a meter filled to its share; any other value gets none
        const fill = (r: HTMLElement) => r.querySelector<HTMLElement>('[data-tip-meter] > span')?.style.width;
        expect(rows.map(fill)).toEqual(['75%', '62%', '0%', undefined]);
        // a factor that scored nothing reads dimmed
        expect(rows.map((r) => r.style.opacity)).toEqual(['', '', '0.45', '']);
        // blank lines are dividers; the other lines stay text
        expect(tip.querySelectorAll('[data-tip-divider]')).toHaveLength(2);
        expect([...tip.querySelectorAll('[data-tip-text]')].map((t) => t.textContent)).toEqual(['Bearish · OB + FVG', 'Tapped']);
        destroy();
    });
});

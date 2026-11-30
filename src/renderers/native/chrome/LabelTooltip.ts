// Hover tooltips for Pine labels (`label.new(..., tooltip=...)`). Labels are canvas
// pixels, not DOM anchors, so the chrome-tooltip helper doesn't apply: this tracks the
// pointer on the plot, hit-tests the label rects the chrome layer collected while
// painting, and shows a themed tip near the cursor after a short hover. The tip carries
// its own tokens (like the rest of the in-chart chrome) so it works on a bare chart.
import type { VelaTheme } from '../../../core/options';
import { applyChromeTokens } from '../../shared/theme-tokens';

export interface LabelTooltipDeps {
    /** Live theme — read at open time, so a theme switch never shows a stale tip. */
    theme: () => VelaTheme;
    /** Tooltip text under a plot-space point (the chrome layer's label hit-rects). */
    lookup: (x: number, y: number) => string | null;
}

const HOVER_DELAY_MS = 350;

export class LabelTooltip {
    private tip: HTMLElement | null = null;
    private timer: number | null = null;
    /** Text of the currently open OR armed tip — dedupes moves inside one label. */
    private current: string | null = null;

    constructor(
        private readonly plot: HTMLElement,
        private readonly deps: LabelTooltipDeps,
    ) {
        plot.addEventListener('pointermove', this.onMove);
        plot.addEventListener('pointerleave', this.onLeave);
        plot.addEventListener('pointerdown', this.onLeave);
    }

    destroy(): void {
        this.plot.removeEventListener('pointermove', this.onMove);
        this.plot.removeEventListener('pointerleave', this.onLeave);
        this.plot.removeEventListener('pointerdown', this.onLeave);
        this.clear();
    }

    private readonly onMove = (e: PointerEvent): void => {
        if (e.pointerType !== 'mouse') return; // a tap has no hover to follow (see chrome-tooltip)
        const rect = this.plot.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const text = this.deps.lookup(x, y);
        if (!text) {
            this.clear();
            return;
        }
        if (text === this.current) return; // still inside the same label
        this.clear();
        this.current = text;
        this.timer = window.setTimeout(() => this.show(text, x, y), HOVER_DELAY_MS);
    };

    private readonly onLeave = (): void => {
        this.clear();
    };

    private show(text: string, x: number, y: number): void {
        const doc = this.plot.ownerDocument;
        const tip = doc.createElement('div');
        tip.style.cssText =
            'position:absolute;z-index:var(--vela-z-tooltip);pointer-events:none;' +
            'background:var(--vela-bg);border:1px solid var(--vela-border);color:var(--vela-fg);' +
            'border-radius:var(--vela-radius-md);padding:4px 9px;box-shadow:var(--vela-shadow);' +
            'font:var(--vela-font-size-md) var(--vela-font);max-width:260px;';
        if (text.includes('\t')) {
            tip.style.padding = '8px 10px';
            fillTable(tip, text);
        } else {
            // A `\n` in the tooltip starts a new line, as it does in the script that wrote it.
            tip.style.whiteSpace = 'pre-line';
            tip.textContent = text;
        }
        applyChromeTokens(tip, this.deps.theme());
        this.plot.appendChild(tip);
        // Below-right of the cursor, clamped so the tip never spills out of the plot.
        const pw = this.plot.clientWidth;
        const ph = this.plot.clientHeight;
        tip.style.left = `${Math.max(0, Math.min(x + 12, pw - tip.offsetWidth - 4))}px`;
        tip.style.top = `${Math.max(0, Math.min(y + 16, ph - tip.offsetHeight - 4))}px`;
        this.tip = tip;
    }

    private clear(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.tip?.remove();
        this.tip = null;
        this.current = null;
    }
}

/** A `n/max` score: the share it fills, 0–1. */
function meterShare(value: string): number | null {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(value);
    if (!m) return null;
    const max = Number(m[2]);
    return max > 0 ? Math.max(0, Math.min(1, Number(m[1]) / max)) : null;
}

/**
 * Lay out a tooltip written as a small table: each `label<TAB>value` line is a row (the label
 * muted on the left, the value right-aligned), a value reading `n/max` gets a meter and dims at
 * zero, a blank line is a divider, and the first line is the title.
 */
function fillTable(tip: HTMLElement, text: string): void {
    const doc = tip.ownerDocument;
    const lines = text.split('\n');
    const meters = lines.some((l) => l.includes('\t') && meterShare(l.slice(l.indexOf('\t') + 1)) !== null);
    tip.style.minWidth = meters ? '200px' : '';
    lines.forEach((line, i) => {
        if (line.trim() === '') {
            const hr = doc.createElement('div');
            hr.dataset.tipDivider = '';
            hr.style.cssText = 'height:1px;background:var(--vela-border-soft);margin:6px 0;';
            tip.appendChild(hr);
            return;
        }
        const tab = line.indexOf('\t');
        if (tab < 0) {
            const el = doc.createElement('div');
            el.textContent = line;
            if (i === 0) {
                el.dataset.tipTitle = '';
                el.style.cssText = 'font-weight:600;color:var(--vela-fg-bright);';
            } else {
                el.dataset.tipText = '';
                el.style.cssText = 'color:var(--vela-fg-muted);font-size:var(--vela-font-size-sm);';
            }
            tip.appendChild(el);
            return;
        }
        const value = line.slice(tab + 1);
        const share = meterShare(value);
        const row = doc.createElement('div');
        row.dataset.tipRow = '';
        row.style.cssText = `display:grid;grid-template-columns:minmax(0,1fr) auto${meters ? ' 44px' : ''};column-gap:10px;align-items:center;line-height:1.55;`;
        if (share === 0) row.style.opacity = '0.45';
        const label = doc.createElement('span');
        label.dataset.tipLabel = '';
        label.textContent = line.slice(0, tab);
        label.style.cssText = 'color:var(--vela-fg-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        const val = doc.createElement('span');
        val.dataset.tipValue = '';
        val.textContent = value;
        val.style.cssText = 'text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;';
        row.append(label, val);
        if (meters) {
            const track = doc.createElement('span');
            if (share !== null) {
                track.dataset.tipMeter = '';
                track.style.cssText = 'display:block;height:4px;border-radius:2px;background:var(--vela-border-soft);overflow:hidden;';
                const fill = doc.createElement('span');
                fill.style.cssText = `display:block;height:100%;width:${Math.round(share * 100)}%;background:var(--vela-accent);border-radius:2px;`;
                track.appendChild(fill);
            }
            row.appendChild(track);
        }
        tip.appendChild(row);
    });
}

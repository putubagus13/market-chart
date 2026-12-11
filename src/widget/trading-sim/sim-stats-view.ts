// The trading simulator's Stats tab. Four plain questions up front (profit or loss, how often,
// how large, how far down), then the balance after each trade, each trade's profit or loss,
// what to learn from them, and the technical figures under Details. The filters at the top
// scope it by method and symbol and pick the unit: USD, R, or percent of the start balance.
import { msg } from '../../core/i18n/message';
import type { WidgetContext } from '../contributions';
import { injectChromeStyles } from '../../ui/chromeStyles';
import { css } from '@luxalgo/vela-ui/css';
import { t } from '@luxalgo/vela-ui/t';
import { iconEl, registerIcon, svg16 } from '@luxalgo/vela-ui/icons';
import { createSelect } from '@luxalgo/vela-ui/select';
import { createToggleGroup, type ToggleGroupHandle } from '@luxalgo/vela-ui/toggle-group';
import { createEmpty } from '@luxalgo/vela-ui/empty';
import { createFigure, toneOf, type FigureHandle } from '@luxalgo/vela-ui/figure';
import { createCard, type CardHandle } from '@luxalgo/vela-ui/card';
import { createLineChart, type LineChartHandle, type LineChartProps } from '@luxalgo/vela-ui/line-chart';
import { createBarChart, type BarChartHandle } from '@luxalgo/vela-ui/bar-chart';
import { createBadge } from '@luxalgo/vela-ui/badge';
import { createInput } from '@luxalgo/vela-ui/input';
import { createButton, type ButtonHandle } from '@luxalgo/vela-ui/button';
import { closedNet, resolveAccount, type Account } from './account';
import { computeMoneyStats, lessonsOf, type Lesson, type MoneyStats, type StatsSource, type StatsUnit } from './money-stats';
import type { SimTrade } from './sim-engine';
import { computeStats } from './sim-stats';
import { buildStatsModel, signedR, type StatsModel } from './sim-stats-model';
import type { PipSizes } from './pip-sizes';
import { parsePositiveNumber } from './parse-number';
import { tradesOfMethod, type MethodBook } from './methods';
import { tickerOf } from './history-filter';
import { METHOD_TEXT, NO_METHOD } from './method-cards';
import { fmtNum } from './sim-dom';
import { approx, estimatesOf, percentText, valueText, type Estimates } from './stats-text';
import { shareCardOf } from './share-brand';
import { openShareDialog, type ShareDialogHandle } from './share-dialog';
import { tradeRange, type ShareInput } from './share-model';
import { SHARE_TEXT } from './share-text';
import { TEXT as SIM_TEXT, fmtMoney } from './sim-text';

// Three joined nodes: the sign for sharing, which the kit's icons do not include.
registerIcon('share', svg16('<circle cx="12" cy="3.5" r="1.8"/><circle cx="4" cy="8" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M5.6 7.1 10.4 4.4M5.6 8.9l4.8 2.7"/>'));

const TEXT = {
    scope: msg('widget.sim.scope', 'Statistics for'),
    scopeSymbol: msg('widget.sim.scope.symbol', 'This symbol'),
    scopeAll: msg('widget.sim.scope.all', 'All symbols'),
    unit: msg('widget.sim.stats.unit', 'Unit'),
    unitR: msg('widget.sim.stats.unitR', 'R'),
    emptyTitle: msg('widget.sim.stats.emptyTitle', 'No closed trades yet'),
    emptyBody: msg('widget.sim.stats.emptyBody', 'Place trades during a bar replay. Their results and charts appear here.'),

    netTitle: msg('widget.sim.stats.netTitle', 'Profit or loss?'),
    tradeCount: msg('widget.sim.stats.tradeCount', '{count, plural, one {# trade} other {# trades}}'),
    winTitle: msg('widget.sim.stats.winTitle', 'How often do you win?'),
    winRate: msg('widget.sim.stats.winRate', 'Win rate'),
    winsKey: msg('widget.sim.stats.winsKey', '{count, plural, one {# win} other {# wins}}'),
    lossesKey: msg('widget.sim.stats.lossesKey', '{count, plural, one {# loss} other {# losses}}'),
    evenKey: msg('widget.sim.stats.evenKey', '{count} breakeven'),
    split: msg('widget.sim.stats.split', '{wins, plural, one {# win} other {# wins}} · {losses, plural, one {# loss} other {# losses}} · {breakeven} breakeven'),
    sizesTitle: msg('widget.sim.stats.sizesTitle', 'Are wins bigger than losses?'),
    avgWin: msg('widget.sim.stats.avgWin', 'Average win'),
    avgLoss: msg('widget.sim.stats.avgLoss', 'Average loss'),
    sizesYes: msg('widget.sim.stats.sizesYes', 'Yes: the average win is {ratio}× the average loss.'),
    sizesNo: msg('widget.sim.stats.sizesNo', 'No: the average loss is {ratio}× the average win.'),
    noWins: msg('widget.sim.stats.noWins', 'No winning trades yet.'),
    noLosses: msg('widget.sim.stats.noLosses', 'No losing trades yet.'),
    fallTitle: msg('widget.sim.stats.fallTitle', 'How far did you fall?'),
    fallPercent: msg('widget.sim.stats.fallPercent', '{pct} of the start balance'),
    fallStreak: msg('widget.sim.stats.fallStreak', 'Longest losing streak: {count, plural, one {# trade} other {# trades}}'),

    balanceTitle: msg('widget.sim.stats.balanceTitle', 'Balance after each trade'),
    resultTitle: msg('widget.sim.stats.resultTitle', 'Result after each trade'),
    tipStart: msg('widget.sim.stats.tipStart', 'Start: {value}'),
    tradeTip: msg('widget.sim.stats.tip', 'Trade {n}: {value}'),
    perTradeTitle: msg('widget.sim.stats.perTradeTitle', 'Profit and loss per trade'),
    perTradeNewest: msg('widget.sim.stats.perTradeNewest', 'Newest {shown} of {total} trades'),

    lessonsTitle: msg('widget.sim.stats.lessonsTitle', 'What to learn'),
    profitLowWinRate: msg('widget.sim.lesson.profitLowWinRate', 'You made money with fewer than half of your trades winning, because the wins outweighed the losses.'),
    profitHighWinRate: msg('widget.sim.lesson.profitHighWinRate', 'You made money, and at least half of your trades won.'),
    lossLowWinRate: msg('widget.sim.lesson.lossLowWinRate', 'You lost money: fewer than half of your trades won, and the wins did not make up for the losses.'),
    lossHighWinRate: msg('widget.sim.lesson.lossHighWinRate', 'You lost money although at least half of your trades won, because the losses outweighed the wins.'),
    feesLesson: msg('widget.sim.lesson.fees', 'Fees were {fees}, or {pct} of your gross profit. They weigh most when targets and stops are small price moves.'),
    longBetter: msg('widget.sim.lesson.longBetter', 'Your long trades did better than your short ones: {better} against {worse}.'),
    shortBetter: msg('widget.sim.lesson.shortBetter', 'Your short trades did better than your long ones: {better} against {worse}.'),
    liquidatedLesson: msg('widget.sim.lesson.liquidations', '{count, plural, one {# trade was} other {# trades were}} liquidated. A lower leverage, with the stop reached before the liquidation price, keeps part of the margin.'),
    fewTrades: msg('widget.sim.lesson.fewTrades', 'Only {count, plural, one {# trade} other {# trades}} so far. Fewer than 20 says little about a method.'),
    estimatedLesson: msg('widget.sim.lesson.estimated', '{count, plural, one {# trade has} other {# trades have}} no size, so their money is estimated from the assumed risk.'),
    estimatedNote: msg('widget.sim.stats.estimatedNote', '≈ marks money that includes trades without a size, counted at the assumed risk of their account.'),

    detailsTitle: msg('widget.sim.stats.detailsTitle', 'Details for analysis'),
    netResult: msg('widget.sim.stats.netResult', 'Net result'),
    netPips: msg('widget.sim.stats.netPips', 'Net pips'),
    avgR: msg('widget.sim.stats.avgR', 'Average per trade'),
    drawdown: msg('widget.sim.stats.drawdown', 'Max drawdown'),
    drawdownSub: msg('widget.sim.stats.drawdownSub', '{pips} pips'),
    lossStreak: msg('widget.sim.stats.lossStreak', 'Losing streak'),
    winStreak: msg('widget.sim.stats.winStreak', 'Winning streak'),
    total: msg('widget.sim.stats.total', 'Total trades'),
    feesPaid: msg('widget.sim.stats.feesPaid', 'Fees paid'),
    liquidations: msg('widget.sim.stats.liquidations', 'Liquidations'),
    largestLoss: msg('widget.sim.stats.largestLoss', 'Largest loss'),
    avgLeverage: msg('widget.sim.stats.avgLeverage', 'Average leverage'),
    ratiosTitle: msg('widget.sim.rrTitle', 'Target ratios'),
    ratiosDesc: msg('widget.sim.stats.ratiosDesc', 'How often trades moved this far in their favor before the stop'),
    recommendedBadge: msg('widget.sim.stats.recommendedBadge', 'Recommended'),
    recommended: msg('widget.sim.recommended', 'Recommended R:R {rr}: reached in {probability} of trades, {expectancy}R per trade on average.'),
    moreTrades: msg('widget.sim.stats.moreTrades', '{count, plural, one {# more trade unlocks} other {# more trades unlock}} a recommendation.'),
    noEdge: msg('widget.sim.noEdge', 'No ratio has a positive expectancy yet.'),
    showTable: msg('widget.sim.stats.showTable', 'Show as table'),
    rrHead: msg('widget.sim.rrHead', 'R:R'),
    rrProbability: msg('widget.sim.rrProbability', 'Reached'),
    rrExpectancy: msg('widget.sim.rrExpectancy', 'Expectancy'),
    pipTitle: msg('widget.sim.stats.pipTitle', 'Pip size'),
    pipLine: msg('widget.sim.stats.pipLine', '1 pip of {symbol} = {size}'),
    pipHint: msg('widget.sim.stats.pipHint', 'Leave empty to use the tick size.'),
    pipInvalid: msg('widget.sim.pipInvalid', 'A pip size must be a positive number'),
};

const STYLE_ID = 'vela-widget-sim-stats';
const CSS = css`@layer vela.chrome {

.vela-sim-stats:where(:not([hidden])), .vela-sim-stats-body:where(:not([hidden])) { display: flex; flex-direction: column; gap: 10px; }
.vela-sim-filters:where(:not([hidden])) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.vela-sim-scope:where(:not([hidden])) { display: flex; align-items: center; gap: 8px; color: ${t.fg.muted}; }
.vela-sim-units { margin-inline-start: auto; }
/* The kit paints its options as flex boxes, which a bare hidden attribute does not undo. */
.vela-sim-units [data-unit][hidden] { display: none; }
.vela-sim-answers:where(:not([hidden])) { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
/* The one number the tab leads with. */
.vela-sim-hero { font-size: 28px; font-weight: 600; line-height: 1.2; color: ${t.fg.bright}; unicode-bidi: isolate; }
.vela-sim-big { font-size: 22px; font-weight: 600; line-height: 1.25; color: ${t.fg.bright}; unicode-bidi: isolate; }
.vela-sim-hero[data-tone='profit'], .vela-sim-big[data-tone='profit'] { color: ${t.profit}; }
.vela-sim-hero[data-tone='loss'], .vela-sim-big[data-tone='loss'] { color: ${t.loss}; }
.vela-sim-sub { margin-top: 4px; color: ${t.fg.muted}; line-height: 1.45; font-variant-numeric: tabular-nums; }
.vela-sim-split:where(:not([hidden])) { display: flex; gap: 2px; height: 8px; margin-top: 8px; }
.vela-sim-seg { border-radius: ${t.radius.sm}; min-width: 0; }
.vela-sim-seg[data-kind='win'] { background: ${t.profit}; }
.vela-sim-seg[data-kind='loss'] { background: ${t.loss}; }
.vela-sim-seg[data-kind='even'] { background: ${t.fg.faint}; }
.vela-sim-legend:where(:not([hidden])) { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 6px; color: ${t.fg.muted}; }
.vela-sim-key:where(:not([hidden])) { display: inline-flex; align-items: center; gap: 6px; }
.vela-sim-key::before { content: ''; width: 8px; height: 8px; border-radius: ${t.radius.sm}; background: var(--_key); }
.vela-sim-size:where(:not([hidden])) { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px; margin-bottom: 6px; color: ${t.fg.muted}; }
.vela-sim-size-track { height: 8px; }
.vela-sim-size-fill { display: block; height: 100%; border-radius: ${t.radius.sm}; background: ${t.profit}; }
.vela-sim-size[data-kind='loss'] .vela-sim-size-fill { background: ${t.loss}; }
.vela-sim-size-figure { color: ${t.fg.bright}; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; unicode-bidi: isolate; }
.vela-sim-plot { position: relative; }
.vela-sim-plot[data-size='lg'] { height: 170px; }
.vela-sim-plot[data-size='md'] { height: 140px; }
.vela-sim-lessons { margin: 0; padding: 0; list-style: none; }
.vela-sim-lesson:where(:not([hidden])) { display: flex; gap: 8px; padding: 3px 0; line-height: 1.45; }
.vela-sim-lesson-icon { flex: none; color: ${t.fg.muted}; }
.vela-sim-lesson[data-tone='good'] .vela-sim-lesson-icon { color: ${t.profit}; }
.vela-sim-lesson[data-tone='warn'] .vela-sim-lesson-icon { color: ${t.danger}; }
.vela-sim-analysis-summary { cursor: pointer; color: ${t.fg.muted}; padding: 4px 0; }
.vela-sim-analysis-body:where(:not([hidden])) { display: flex; flex-direction: column; gap: 10px; padding-block: 6px 10px; }
.vela-sim-kpis:where(:not([hidden])) { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; }
.vela-sim-ratios:where(:not([hidden])) { display: flex; flex-direction: column; gap: 8px; }
.vela-sim-ratio:where(:not([hidden])) {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 10px;
}
.vela-sim-ratio-name { color: ${t.fg.bright}; font-weight: 600; font-variant-numeric: tabular-nums; }
.vela-sim-ratio-track { height: 8px; border-radius: ${t.radius.sm}; background: ${t.border.soft}; overflow: hidden; }
.vela-sim-ratio-fill { display: block; height: 100%; border-radius: ${t.radius.sm}; background: ${t.profit}; }
.vela-sim-ratio[data-recommended] .vela-sim-ratio-fill { background: ${t.accent}; }
.vela-sim-ratio-figure { color: ${t.fg}; font-variant-numeric: tabular-nums; white-space: nowrap; unicode-bidi: isolate; }
.vela-sim-ratio-badge { grid-column: 2 / -1; justify-self: start; }
.vela-sim-stats-note { margin: 10px 0 0; color: ${t.fg.muted}; line-height: 1.45; }
.vela-sim-ratios details { margin-top: 10px; color: ${t.fg.muted}; }
.vela-sim-ratios summary { cursor: pointer; }
.vela-sim-pip:where(:not([hidden])) { display: flex; flex-direction: column; gap: 6px; color: ${t.fg.muted}; }

}`;


/** Which trades the Stats tab reads: `'all'`, a method's id, or {@link NO_METHOD}. */
export type MethodFilter = string;

const UNITS: readonly StatsUnit[] = ['usd', 'r', 'percent'];
type Section = 'net' | 'winrate' | 'sizes' | 'fall' | 'balance' | 'pertrade' | 'lessons';
type Figure = 'net' | 'pips' | 'avg' | 'drawdown' | 'loss-streak' | 'win-streak' | 'total' | 'fees' | 'liquidations' | 'largest-loss' | 'leverage';

const FIGURE_LABELS: Record<Figure, (typeof TEXT)[keyof typeof TEXT]> = {
    net: TEXT.netResult,
    pips: TEXT.netPips,
    avg: TEXT.avgR,
    drawdown: TEXT.drawdown,
    'loss-streak': TEXT.lossStreak,
    'win-streak': TEXT.winStreak,
    total: TEXT.total,
    fees: TEXT.feesPaid,
    liquidations: TEXT.liquidations,
    'largest-loss': TEXT.largestLoss,
    leverage: TEXT.avgLeverage,
};

export class SimStatsView {
    readonly el: HTMLElement;
    private scope: 'symbol' | 'all' = 'all';
    private unit: StatsUnit = 'usd';
    /** The unit on screen: percent reads as USD when the trades are not one account's. */
    private shown: StatsUnit = 'usd';
    private book: MethodBook | null = null;
    /** The panel's suggestion (the active method) until the user picks a method here. */
    private follow: MethodFilter = 'all';
    private picked: MethodFilter | null = null;
    private trades: readonly SimTrade[] = [];
    private symbol = '';
    /** The language the labels were built in; another one rebuilds them. */
    private builtLocale = '';
    private detailsOpen = false;

    /** The first point of the balance line that counts an estimate, and the bars that do. */
    private estimatedFrom = Infinity;
    private estimatedBars = new Set<string>();
    private balanceIsMoney = true;
    private curveTrades = 0;

    /** What the Share dialog turns into a card: the figures on screen, kept from the last paint. */
    private shareInput: ShareInput | null = null;
    private shareHandle: ShareDialogHandle | null = null;
    private sharing = false;

    private methodRow!: HTMLElement;
    private methodSig = '';
    private scopeSelect!: ReturnType<typeof createSelect>;
    private units!: ToggleGroupHandle;
    private shareButton!: ButtonHandle;
    private shareRow!: HTMLElement;
    private empty!: ReturnType<typeof createEmpty>;
    private body!: HTMLElement;
    private cards!: Record<Section | 'ratios' | 'pip', CardHandle>;
    private hero!: HTMLElement;
    private heroSub!: HTMLElement;
    private winValue!: HTMLElement;
    private split!: HTMLElement;
    private legend!: HTMLElement;
    private sizes!: HTMLElement;
    private fallValue!: HTMLElement;
    private fallSub!: HTMLElement;
    private curveProps!: LineChartProps;
    private curve!: LineChartHandle;
    private bars!: BarChartHandle;
    private lessons!: HTMLElement;
    private note!: HTMLElement;
    private details!: HTMLDetailsElement;
    private figureGrid!: HTMLElement;
    private figures!: Record<Figure, FigureHandle>;
    private figureCards: CardHandle[] = [];
    private ratios!: HTMLElement;
    private pipField!: ReturnType<typeof createInput>;
    private pipLine!: HTMLElement;
    private pipHint!: HTMLElement;

    constructor(private readonly ctx: WidgetContext, private readonly pips: PipSizes) {
        injectChromeStyles(STYLE_ID, CSS);
        this.el = Object.assign(ctx.host.ownerDocument.createElement('div'), { className: 'vela-sim-stats' });
        this.build();
    }

    private element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
        const el = this.ctx.host.ownerDocument.createElement(tag);
        el.className = className;
        if (text !== undefined) el.textContent = text;
        return el;
    }

    private div(className: string, ...children: Node[]): HTMLElement {
        const el = this.element('div', className);
        el.append(...children);
        return el;
    }

    /** Build the tab's parts with their labels in the current language. */
    private build(): void {
        const ctx = this.ctx;
        const tr = ctx.i18n;
        this.builtLocale = tr.locale;

        this.methodRow = this.div('vela-sim-scope vela-sim-method-filter');
        this.methodSig = '';
        this.scopeSelect = createSelect({
            options: [
                { value: 'symbol', label: tr.t(TEXT.scopeSymbol) },
                { value: 'all', label: tr.t(TEXT.scopeAll) },
            ],
            value: this.scope,
            size: 'sm',
            list: { host: ctx.host },
            onValueChange: (v) => this.setScope(v === 'all' ? 'all' : 'symbol'),
        });
        this.scopeSelect.el.setAttribute('aria-label', tr.t(TEXT.scope));
        this.units = createToggleGroup({
            items: [
                { value: 'usd', label: '$' },
                { value: 'r', label: tr.t(TEXT.unitR) },
                { value: 'percent', label: '%' },
            ],
            size: 'sm',
            label: tr.t(TEXT.unit),
            className: 'vela-sim-units',
            defaultValue: this.unit,
            onValueChange: (v) => this.setUnit(v === 'r' || v === 'percent' ? v : 'usd'),
        });
        this.units.el.querySelectorAll<HTMLElement>('[data-slot="toggle-group-item"]').forEach((button, i) => (button.dataset.unit = UNITS[i]));
        this.shareButton = createButton({ text: tr.t(SHARE_TEXT.button), icon: 'share', size: 'sm', variant: 'outline', onClick: () => this.openShare() });
        this.shareButton.el.dataset.action = 'share';
        this.shareRow = this.div('vela-sim-share', this.shareButton.el);
        const filters = this.div('vela-sim-filters', this.methodRow, this.div('vela-sim-scope', this.element('span', '', tr.t(TEXT.scope)), this.scopeSelect.el), this.units.el, this.shareRow);

        this.empty = createEmpty({ icon: 'trade', title: tr.t(TEXT.emptyTitle), description: tr.t(TEXT.emptyBody) });

        const section = (name: Section, title: string, ...content: Node[]): CardHandle => {
            const card = createCard({ size: 'sm', title, content: this.div('', ...content) });
            card.el.dataset.section = name;
            return card;
        };

        this.hero = this.div('vela-sim-hero');
        this.heroSub = this.div('vela-sim-sub');
        this.winValue = this.div('vela-sim-big');
        this.split = this.div('vela-sim-split');
        this.split.setAttribute('role', 'img');
        this.legend = this.div('vela-sim-legend');
        this.sizes = this.div('');
        this.fallValue = this.div('vela-sim-big');
        this.fallSub = this.div('vela-sim-sub');

        // The line fills toward the start balance; the baseline is set with each paint.
        this.curveProps = {
            axes: true,
            smooth: true,
            baseline: 0,
            format: (p) => this.curveTip(p.x, p.y),
            xFormat: (x) => this.tradeNumber(x),
            yFormat: (v) => this.axisText(v, false),
        };
        this.curve = createLineChart(this.curveProps);
        this.bars = createBarChart({
            axes: true,
            yFormat: (v) => this.axisText(v, true),
            format: (d) => this.ctx.i18n.t(TEXT.tradeTip, { n: d.label, value: approx(valueText(this.ctx, this.shown, d.value), this.estimatedBars.has(d.label)) }),
        });
        const plot = (size: 'lg' | 'md', chart: HTMLElement): HTMLElement => {
            const box = this.div('vela-sim-plot', chart);
            box.dataset.size = size;
            return box;
        };
        this.lessons = this.element('ul', 'vela-sim-lessons');

        this.figureGrid = this.div('vela-sim-kpis');
        const figure = (name: Figure): FigureHandle => {
            const f = createFigure({ label: tr.t(FIGURE_LABELS[name]) });
            f.el.dataset.figure = name;
            const card = createCard({ variant: 'inset', size: 'sm', content: f.el });
            this.figureCards.push(card);
            this.figureGrid.append(card.el);
            return f;
        };
        this.figures = Object.fromEntries((Object.keys(FIGURE_LABELS) as Figure[]).map((name) => [name, figure(name)])) as Record<Figure, FigureHandle>;

        this.ratios = this.div('vela-sim-ratios');
        this.pipField = createInput({ size: 'sm', fill: true });
        this.pipField.input.inputMode = 'decimal';
        this.pipField.input.setAttribute('aria-label', tr.t(TEXT.pipTitle));
        this.pipField.input.addEventListener('change', () => this.commitPip(this.pipField.input.value));
        this.pipLine = this.element('span', '');
        this.pipHint = this.element('span', '');

        this.cards = {
            net: section('net', tr.t(TEXT.netTitle), this.hero, this.heroSub),
            winrate: section('winrate', tr.t(TEXT.winTitle), this.winValue, this.split, this.legend),
            sizes: section('sizes', tr.t(TEXT.sizesTitle), this.sizes),
            fall: section('fall', tr.t(TEXT.fallTitle), this.fallValue, this.fallSub),
            balance: section('balance', tr.t(TEXT.balanceTitle), plot('lg', this.curve.el)),
            pertrade: section('pertrade', tr.t(TEXT.perTradeTitle), plot('md', this.bars.el)),
            lessons: section('lessons', tr.t(TEXT.lessonsTitle), this.lessons),
            ratios: createCard({ size: 'sm', title: tr.t(TEXT.ratiosTitle), description: tr.t(TEXT.ratiosDesc), content: this.ratios }),
            pip: createCard({ size: 'sm', title: tr.t(TEXT.pipTitle), content: this.div('vela-sim-pip', this.pipField.el, this.pipLine, this.pipHint) }),
        };
        const { net, winrate, sizes, fall, balance, pertrade, lessons, ratios, pip } = this.cards;

        this.note = this.element('p', 'vela-sim-estimate', tr.t(TEXT.estimatedNote));
        this.note.dataset.footnote = 'estimated';
        this.body = this.div('vela-sim-stats-body', this.div('vela-sim-answers', net.el, winrate.el, sizes.el, fall.el), balance.el, pertrade.el, lessons.el);

        this.details = this.element('details', 'vela-sim-analysis');
        this.details.dataset.section = 'details';
        this.details.open = this.detailsOpen;
        this.details.addEventListener('toggle', () => (this.detailsOpen = this.details.open));
        this.details.append(this.element('summary', 'vela-sim-analysis-summary', tr.t(TEXT.detailsTitle)), this.div('vela-sim-analysis-body', this.figureGrid, ratios.el, pip.el));

        this.el.replaceChildren(filters, this.empty.el, this.body, this.details);
    }

    private teardown(): void {
        this.curve.destroy();
        this.bars.destroy();
        this.units.destroy();
        this.shareButton.destroy();
        for (const f of Object.values(this.figures)) f.destroy();
        for (const c of this.figureCards.splice(0)) c.destroy();
        for (const c of Object.values(this.cards)) c.destroy();
        this.pipField.destroy();
        this.el.replaceChildren();
    }

    /** Show the trades of the chart's symbol, or of every symbol. */
    setScope(scope: 'symbol' | 'all'): void {
        this.scope = scope;
        if (this.scopeSelect.value !== scope) this.scopeSelect.setValue(scope);
        this.paint();
    }

    private setUnit(unit: StatsUnit): void {
        this.unit = unit;
        this.paint();
    }

    /** `methods` adds the method filter; it follows `methods.follow` (the active method) until the user picks one. */
    render(trades: readonly SimTrade[], symbol: string, methods?: { book: MethodBook; follow: MethodFilter }): void {
        this.trades = trades;
        this.symbol = symbol;
        this.book = methods?.book ?? null;
        this.follow = methods?.follow ?? 'all';
        this.paint();
    }

    /** Show one method's trades (`'all'`, a method id, or "No method"); it sticks over the active method. */
    setMethodFilter(filter: MethodFilter): void {
        this.picked = filter;
        this.paint();
    }

    /** The filter in force: the user's pick, else the panel's, falling back to all when its method is gone. */
    private methodFilter(): MethodFilter {
        const f = this.picked ?? this.follow;
        return f === 'all' || f === NO_METHOD || this.book?.has(f) ? f : 'all';
    }

    private paintMethodRow(filter: MethodFilter): void {
        const tr = this.ctx.i18n;
        const methods = this.book?.methods ?? [];
        const sig = JSON.stringify([methods.map((m) => [m.id, m.name]), filter, tr.locale]);
        if (sig === this.methodSig) return;
        this.methodSig = sig;
        this.methodRow.hidden = methods.length === 0;
        if (this.methodRow.hidden) {
            this.methodRow.replaceChildren();
            return;
        }
        const label = this.element('span', '', tr.t(METHOD_TEXT.method));
        const select = createSelect({
            options: [{ value: 'all', label: tr.t(METHOD_TEXT.allMethods) }, ...methods.map((m) => ({ value: m.id, label: m.name })), { value: NO_METHOD, label: tr.t(METHOD_TEXT.noMethod) }],
            value: filter,
            size: 'sm',
            list: { host: this.ctx.host },
            onValueChange: (v) => this.setMethodFilter(v),
        });
        select.el.setAttribute('aria-label', tr.t(METHOD_TEXT.method));
        this.methodRow.replaceChildren(label, select.el);
    }

    private accountFor(methodId: string | null): Account {
        return resolveAccount(this.book?.accountOf(methodId));
    }

    /** The trades the filters pick, with each one's money and, when they are one account's whole history, that account. */
    private source(filter: MethodFilter): StatsSource {
        const ofMethod = !this.book || filter === 'all' ? this.trades : tradesOfMethod(this.trades, filter === NO_METHOD ? null : filter, this.book);
        const trades = this.scope === 'all' ? ofMethod : ofMethod.filter((trade) => trade.symbol === this.symbol);
        // With no methods, "all" is the one account there is.
        const oneAccount = this.scope === 'all' && (filter !== 'all' || !this.book?.methods.length);
        return {
            trades,
            account: oneAccount ? this.accountFor(filter === 'all' || filter === NO_METHOD ? null : filter) : null,
            netOf: (trade) => closedNet(trade, this.accountFor(this.book?.has(trade.methodId) ? trade.methodId! : null).estimateRisk),
        };
    }

    private paint(): void {
        if (this.ctx.i18n.locale !== this.builtLocale) {
            this.teardown();
            this.build();
        }
        const filter = this.methodFilter();
        this.paintMethodRow(filter);
        const source = this.source(filter);
        const money = computeMoneyStats(source, 'usd');
        this.shown = this.unit === 'percent' && !source.account ? 'usd' : this.unit;
        const percent = this.units.el.querySelector<HTMLElement>('[data-unit="percent"]')!;
        percent.hidden = !source.account;
        this.units.setValue(this.shown);

        const empty = money.count === 0;
        this.empty.el.hidden = !empty;
        this.body.hidden = empty;
        this.figureGrid.hidden = empty;
        this.cards.ratios.el.hidden = empty;
        // A symbol's pip size can be set before it has any trade.
        this.cards.pip.el.hidden = this.symbol === '';
        this.details.hidden = empty && this.symbol === '';
        this.paintEstimates(source, money);
        this.shareRow.hidden = empty;
        this.shareInput = null;
        if (!empty) {
            const stats = this.shown === 'usd' ? money : computeMoneyStats(source, this.shown);
            const model = buildStatsModel(computeStats(source.trades, { pipOf: (trade) => this.pips.pipOf(trade) }));
            this.paintAnswers(source, stats);
            this.paintCharts(source, stats);
            this.paintLessons(money); // what to learn follows the money, whatever unit is on screen
            this.paintDetails(source, money, model);
            this.shareInput = { money: stats, model, unit: this.shown, estimates: estimatesOf(source), chips: this.shareChips(filter), range: tradeRange(source.trades) };
        }
        if (this.symbol !== '') this.paintPip();
    }

    /** The scope the card names, as the tab names it: the symbol or all of them, then the method when the tab has methods. */
    private shareChips(filter: MethodFilter): string[] {
        const tr = this.ctx.i18n;
        const chips = [this.scope === 'all' ? tr.t(TEXT.scopeAll) : tickerOf(this.symbol)];
        const methods = this.book?.methods ?? [];
        if (methods.length) {
            chips.push(filter === NO_METHOD ? tr.t(METHOD_TEXT.noMethod) : (methods.find((m) => m.id === filter)?.name ?? tr.t(METHOD_TEXT.allMethods)));
        }
        return chips;
    }

    private openShare(): void {
        const input = this.shareInput;
        if (!input || this.sharing || this.shareHandle?.el.isConnected) return;
        this.sharing = true;
        openShareDialog(this.ctx, { input, brand: shareCardOf(this.ctx) })
            .then((handle) => (this.shareHandle = handle))
            .catch(() => this.ctx.toast(this.ctx.i18n.t(SHARE_TEXT.failed), 'error'))
            .finally(() => (this.sharing = false));
    }

    private paintEstimates(source: StatsSource, money: MoneyStats): void {
        if (money.estimated > 0) this.body.append(this.note);
        else this.note.remove();
        const ordered = [...source.trades].sort((a, b) => (a.closeTime ?? 0) - (b.closeTime ?? 0));
        const first = ordered.findIndex((trade) => source.netOf(trade).estimated);
        this.estimatedFrom = first < 0 ? Infinity : first + 1;
        this.estimatedBars = new Set(ordered.map((trade, i) => (source.netOf(trade).estimated ? String(i + 1) : '')).filter(Boolean));
    }

    /** An axis label: short, with no more decimals than the step needs. */
    private axisText(value: number, compact: boolean): string {
        const size = Math.abs(value);
        const thousands = compact && this.shown === 'usd' && size >= 10_000;
        const shownSize = thousands ? size / 1000 : size;
        const decimals = Number.isInteger(+shownSize.toFixed(6)) ? 0 : Number.isInteger(+(shownSize * 10).toFixed(6)) ? 1 : 2;
        const text = this.ctx.i18n.format.price(shownSize, { decimals, grouping: true });
        const sign = value < 0 ? '−' : '';
        if (this.shown === 'r') return `${sign}${text}R`;
        if (this.shown === 'percent') return `${sign}${text}%`;
        return `${sign}$${text}${thousands ? 'k' : ''}`;
    }

    /** The balance line's x labels. With few trades a rounded label would sit visibly off its point. */
    private tradeNumber(x: number): string {
        return this.curveTrades >= 40 || Math.abs(x - Math.round(x)) < 1e-6 ? String(Math.round(x)) : '';
    }

    /** A point of the balance line: a balance when it is one account's, else the result so far. */
    private curveTip(n: number, y: number): string {
        const value = approx(this.balanceIsMoney ? fmtMoney(this.ctx, y) : valueText(this.ctx, this.shown, y), this.shown !== 'r' && n >= this.estimatedFrom);
        return n === 0 ? this.ctx.i18n.t(TEXT.tipStart, { value }) : this.ctx.i18n.t(TEXT.tradeTip, { n: String(n), value });
    }

    private tone(el: HTMLElement, value: number): void {
        el.dataset.tone = value > 1e-9 ? 'profit' : value < -1e-9 ? 'loss' : 'neutral';
    }

    private paintAnswers(source: StatsSource, stats: MoneyStats): void {
        const ctx = this.ctx;
        const tr = ctx.i18n;
        const fmt = tr.format;
        const estimates = estimatesOf(source);
        // R is exact for a trade without a size; money and percent of it are not.
        const money = (text: string): string => approx(text, estimates.any);
        const result = (text: string, estimated: boolean): string => approx(text, estimated && this.shown !== 'r');

        this.hero.textContent = result(valueText(this.ctx, this.shown, stats.net), estimates.any);
        this.tone(this.hero, stats.net);
        const path: string[] = [];
        if (stats.start !== null && stats.current !== null) {
            if (this.shown !== 'percent') path.push(money(percentText(this.ctx, stats.netPercent!)));
            path.push(`${fmtMoney(ctx, stats.start)} → ${money(fmtMoney(ctx, stats.current))}`);
        }
        path.push(tr.t(TEXT.tradeCount, { count: stats.count }));
        this.heroSub.textContent = path.join(' · ');

        const { wins, losses, breakeven } = stats;
        const rate = fmt.percent(stats.winRate * 100, { decimals: 1, signed: false });
        this.winValue.textContent = rate;
        this.split.setAttribute('aria-label', `${tr.t(TEXT.winRate)} ${rate}: ${tr.t(TEXT.split, { wins, losses, breakeven })}`);
        this.split.replaceChildren(
            ...([['win', wins], ['loss', losses], ['even', breakeven]] as const)
                .filter(([, count]) => count > 0)
                .map(([kind, count]) => {
                    const seg = this.element('span', 'vela-sim-seg');
                    seg.dataset.kind = kind;
                    seg.style.flex = `${count} 1 0`;
                    return seg;
                }),
        );
        const key = (color: string, text: string): HTMLElement => {
            const el = this.element('span', 'vela-sim-key', text);
            el.style.setProperty('--_key', color);
            return el;
        };
        this.legend.replaceChildren(
            key(String(t.profit), tr.t(TEXT.winsKey, { count: wins })),
            key(String(t.loss), tr.t(TEXT.lossesKey, { count: losses })),
            key(String(t.fg.faint), tr.t(TEXT.evenKey, { count: breakeven })),
        );

        this.paintSizes(stats, estimates, result);

        this.fallValue.textContent = result(valueText(this.ctx, this.shown, -stats.drawdown || 0), estimates.any);
        this.tone(this.fallValue, -stats.drawdown);
        const lines: string[] = [];
        if (stats.drawdownPercent !== null && this.shown !== 'percent') lines.push(tr.t(TEXT.fallPercent, { pct: money(fmt.percent(stats.drawdownPercent, { decimals: 1, signed: false })) }));
        lines.push(tr.t(TEXT.fallStreak, { count: stats.losingStreak }));
        this.fallSub.replaceChildren(...lines.map((line) => this.element('div', '', line)));
    }

    private paintSizes(stats: MoneyStats, estimates: Estimates, result: (text: string, estimated: boolean) => string): void {
        const tr = this.ctx.i18n;
        const { avgWin, avgLoss } = stats;
        const largest = Math.max(Math.abs(avgWin ?? 0), Math.abs(avgLoss ?? 0));
        const row = (kind: 'win' | 'loss', label: string, value: number | null, estimated: boolean): HTMLElement => {
            const fill = this.element('span', 'vela-sim-size-fill');
            fill.style.width = `${value !== null && largest > 0 ? (Math.abs(value) / largest) * 100 : 0}%`;
            const el = this.div(
                'vela-sim-size',
                this.element('span', '', label),
                this.div('vela-sim-size-track', fill),
                this.element('span', 'vela-sim-size-figure', value === null ? '—' : result(valueText(this.ctx, this.shown, value), estimated)),
            );
            el.dataset.kind = kind;
            return el;
        };
        let verdict = '';
        if (avgWin === null) verdict = tr.t(TEXT.noWins);
        else if (avgLoss === null) verdict = tr.t(TEXT.noLosses);
        else if (avgWin > 0 && avgLoss < 0) {
            const ratio = avgWin / -avgLoss;
            verdict = ratio >= 1 ? tr.t(TEXT.sizesYes, { ratio: fmtNum(this.ctx, ratio, 1) }) : tr.t(TEXT.sizesNo, { ratio: fmtNum(this.ctx, 1 / ratio, 1) });
        }
        this.sizes.replaceChildren(
            row('win', tr.t(TEXT.avgWin), avgWin, estimates.win),
            row('loss', tr.t(TEXT.avgLoss), avgLoss, estimates.loss),
            this.element('div', 'vela-sim-sub', verdict),
        );
    }

    private paintCharts(source: StatsSource, stats: MoneyStats): void {
        const tr = this.ctx.i18n;
        this.balanceIsMoney = this.shown === 'usd' && !!source.account;
        this.cards.balance.setTitle(tr.t(source.account ? TEXT.balanceTitle : TEXT.resultTitle));
        this.curveProps.baseline = stats.curve[0]!.y;
        this.curveTrades = stats.count;
        this.curve.setData(stats.curve);
        this.bars.setData(stats.perTrade.map((p) => ({ label: String(p.n), value: p.value, tone: p.value > 1e-9 ? 'profit' : p.value < -1e-9 ? 'loss' : 'muted' })));
        this.cards.pertrade.setDescription(stats.count > stats.perTrade.length ? tr.t(TEXT.perTradeNewest, { shown: stats.perTrade.length, total: stats.count }) : null);
    }

    private lessonText(lesson: Lesson, money: MoneyStats): string {
        const ctx = this.ctx;
        const tr = ctx.i18n;
        switch (lesson.kind) {
            case 'profit-low-winrate':
                return tr.t(TEXT.profitLowWinRate);
            case 'profit-high-winrate':
                return tr.t(TEXT.profitHighWinRate);
            case 'loss-low-winrate':
                return tr.t(TEXT.lossLowWinRate);
            case 'loss-high-winrate':
                return tr.t(TEXT.lossHighWinRate);
            case 'fees':
                return tr.t(TEXT.feesLesson, { fees: fmtMoney(ctx, money.fees), pct: tr.format.percent(lesson.share * 100, { decimals: 0, signed: false }) });
            case 'side': {
                const { long, short } = money.sides;
                const [better, worse] = lesson.better === 'long' ? [long, short] : [short, long];
                const params = { better: fmtMoney(ctx, better.net, true), worse: fmtMoney(ctx, worse.net, true) };
                return tr.t(lesson.better === 'long' ? TEXT.longBetter : TEXT.shortBetter, params);
            }
            case 'liquidations':
                return tr.t(TEXT.liquidatedLesson, { count: lesson.count });
            case 'few-trades':
                return tr.t(TEXT.fewTrades, { count: lesson.count });
            default:
                return tr.t(TEXT.estimatedLesson, { count: lesson.count });
        }
    }

    private paintLessons(money: MoneyStats): void {
        const doc = this.lessons.ownerDocument;
        this.lessons.replaceChildren(
            ...lessonsOf(money).map((lesson) => {
                const tone = lesson.kind.startsWith('profit') ? 'good' : lesson.kind.startsWith('loss') || lesson.kind === 'fees' || lesson.kind === 'liquidations' ? 'warn' : 'info';
                const icon = this.element('span', 'vela-sim-lesson-icon');
                icon.append(iconEl(tone === 'good' ? 'circle-check' : tone === 'warn' ? 'triangle-alert' : 'circle-info', doc));
                const item = this.element('li', 'vela-sim-lesson');
                item.dataset.tone = tone;
                item.append(icon, this.element('span', '', this.lessonText(lesson, money)));
                return item;
            }),
        );
        this.cards.lessons.el.hidden = !this.lessons.childElementCount;
    }

    private paintDetails(source: StatsSource, money: MoneyStats, m: StatsModel): void {
        const ctx = this.ctx;
        const tr = ctx.i18n;
        const fmt = tr.format;
        const pips = (v: number): string => `${v > 1e-9 ? '+' : v < -1e-9 ? '−' : ''}${fmt.price(Math.abs(v), { decimals: 1 })}`;
        const f = this.figures;
        f.net.set(signedR(fmt, m.netR), toneOf(m.netR), null);
        f.pips.set(pips(m.netPips), toneOf(m.netPips), null);
        f.avg.set(signedR(fmt, m.avgR), toneOf(m.avgR), null);
        f.drawdown.set(signedR(fmt, -m.maxDrawdownR || 0), m.maxDrawdownR > 1e-9 ? 'loss' : 'neutral', tr.t(TEXT.drawdownSub, { pips: fmt.price(m.maxDrawdownPips, { decimals: 1 }) }));
        f['loss-streak'].set(String(m.longestLosingStreak), m.longestLosingStreak > 0 ? 'loss' : 'neutral', null);
        f['win-streak'].set(String(m.longestWinningStreak), 'neutral', null);
        f.total.set(String(m.total), 'neutral', null);
        f.fees.set(fmtMoney(ctx, money.fees), 'neutral', null);
        f.liquidations.set(String(money.liquidations), money.liquidations > 0 ? 'loss' : 'neutral', null);
        f['largest-loss'].set(approx(fmtMoney(ctx, money.largestLoss, true), estimatesOf(source).loss), money.largestLoss < 0 ? 'loss' : 'neutral', null);
        f.leverage.set(money.avgLeverage === null ? '—' : tr.t(SIM_TEXT.times, { leverage: fmt.price(money.avgLeverage, { decimals: Number.isInteger(money.avgLeverage) ? 0 : 1 }) }), 'neutral', null);
        this.paintRatios(m);
    }

    private paintRatios(m: StatsModel): void {
        const tr = this.ctx.i18n;
        const fmt = tr.format;
        const doc = this.ratios.ownerDocument;
        const name = (rr: number): string => `1:${fmt.price(rr, { decimals: rr % 1 ? 1 : 0 })}`;
        const pct = (p: number): string => fmt.percent(p * 100, { decimals: 0, signed: false });
        const tableOpen = !!this.ratios.querySelector('details')?.open;
        const rows = m.ratios.map((row) => {
            const el = doc.createElement('div');
            el.className = 'vela-sim-ratio';
            if (row.recommended) el.dataset.recommended = '';
            const nameEl = Object.assign(doc.createElement('span'), { className: 'vela-sim-ratio-name', textContent: name(row.rr) });
            const track = Object.assign(doc.createElement('span'), { className: 'vela-sim-ratio-track' });
            const fill = Object.assign(doc.createElement('span'), { className: 'vela-sim-ratio-fill' });
            fill.style.width = `${row.sample ? Math.round(row.probability * 100) : 0}%`;
            track.append(fill);
            const figure = Object.assign(doc.createElement('span'), {
                className: 'vela-sim-ratio-figure',
                textContent: row.sample ? `${pct(row.probability)} · ${signedR(fmt, row.expectancy)}` : '—',
            });
            el.append(nameEl, track, figure);
            if (row.recommended) {
                const badge = createBadge({ text: tr.t(TEXT.recommendedBadge), className: 'vela-sim-ratio-badge' });
                el.append(badge.el);
            }
            return el;
        });
        const rec = m.ratios.find((r) => r.recommended);
        const note = Object.assign(doc.createElement('p'), { className: 'vela-sim-stats-note' });
        if (rec) note.textContent = tr.t(TEXT.recommended, { rr: name(rec.rr), probability: pct(rec.probability), expectancy: signedR(fmt, rec.expectancy).slice(0, -1) });
        else if (m.samplesToRecommend > 0) note.textContent = tr.t(TEXT.moreTrades, { count: m.samplesToRecommend });
        else note.textContent = tr.t(TEXT.noEdge);

        const details = doc.createElement('details');
        details.open = tableOpen;
        const summary = Object.assign(doc.createElement('summary'), { textContent: tr.t(TEXT.showTable) });
        const table = Object.assign(doc.createElement('table'), { className: 'vela-sim-table' });
        const head = doc.createElement('tr');
        for (const h of [TEXT.rrHead, TEXT.rrProbability, TEXT.rrExpectancy]) head.append(Object.assign(doc.createElement('th'), { textContent: tr.t(h) }));
        table.append(head);
        for (const row of m.ratios) {
            const r = doc.createElement('tr');
            if (row.recommended) r.dataset.best = '';
            for (const c of [name(row.rr), row.sample ? `${pct(row.probability)} (${row.sample})` : '—', row.sample ? signedR(fmt, row.expectancy) : '—']) {
                r.append(Object.assign(doc.createElement('td'), { textContent: c }));
            }
            table.append(r);
        }
        details.append(summary, table);
        this.ratios.replaceChildren(...rows, note, details);
    }

    /** Refresh the pip size card. A field the user is typing in keeps what they typed. */
    private paintPip(): void {
        const tr = this.ctx.i18n;
        const symbol = this.symbol;
        const own = this.pips.get(symbol);
        const tick = [...this.trades].reverse().find((trade) => trade.symbol === symbol)?.pip;
        const input = this.pipField.input;
        if (input.ownerDocument.activeElement !== input) input.value = own !== undefined ? String(own) : '';
        input.placeholder = tick !== undefined ? String(tick) : '';
        const size = own ?? tick;
        this.pipLine.textContent = size !== undefined ? tr.t(TEXT.pipLine, { symbol, size: String(size) }) : tr.t(TEXT.pipHint);
        this.pipHint.textContent = tr.t(TEXT.pipHint);
        this.pipHint.hidden = size === undefined;
    }

    /** Apply what the user committed: empty goes back to the tick size; anything but a positive number is refused. */
    private commitPip(raw: string): void {
        const text = raw.trim();
        if (text === '') {
            this.pips.set(this.symbol, null);
        } else {
            const size = parsePositiveNumber(text);
            if (size === null || !this.pips.set(this.symbol, size)) this.ctx.toast(this.ctx.i18n.t(TEXT.pipInvalid), 'error');
        }
        this.paintPip();
    }

    destroy(): void {
        this.shareHandle?.close();
        this.teardown();
        this.el.remove();
    }
}

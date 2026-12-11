// What the History tab shows: every trade and unfilled order, or only those of one symbol and/or one method. Pure.
import { NO_METHOD, tradesOfMethod, type MethodBook } from './methods';

/** "Every symbol" / "every method". Never a symbol (symbols are tickers) and never a method id (ids are `m_…`). */
export const ALL = 'all';

export interface HistoryFilter {
    /** A symbol's key (see `keyOf`: its canonical form in the panel), or {@link ALL}. */
    symbol: string;
    /** A method id, {@link NO_METHOD}, or {@link ALL}. */
    method: string;
}

/** How a stored symbol is grouped. The panel passes the shell's canonical form, so `binance:BTCUSDT` and `BTCUSDT` are one market. */
export type SymbolKey = (symbol: string) => string;
const asIs: SymbolKey = (s) => s;

export function filterHistory<T extends { symbol: string; methodId?: string }>(items: readonly T[], f: HistoryFilter, book: MethodBook, keyOf: SymbolKey = asIs): T[] {
    const ofMethod = f.method === ALL ? [...items] : tradesOfMethod(items, f.method === NO_METHOD ? null : f.method, book);
    return f.symbol === ALL ? ofMethod : ofMethod.filter((x) => keyOf(x.symbol) === f.symbol);
}

/** A market key without its venue: `BINANCE:BTCUSDT` reads `BTCUSDT`. */
export const tickerOf = (symbol: string): string => symbol.replace(/^[^:]*:/, '');

/** The markets the history holds, as keys, each once, sorted by ticker (then by the whole key, so venues stay apart). */
export function historySymbols(items: readonly { symbol: string }[], keyOf: SymbolKey = asIs): string[] {
    return [...new Set(items.map((x) => keyOf(x.symbol)))].sort((a, b) => tickerOf(a).localeCompare(tickerOf(b)) || a.localeCompare(b));
}

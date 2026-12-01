// The four trading styles of the LPOI rule backtest: data, engine config, filters, exits and costs.
// Every value is copied from the design spec (§1–§3, ruling R6).
import type { LiquidityPOIConfig } from '../src/core/native-indicators/liquidity-poi/engine';
import type { Style } from './types';

/** Thresholds that differ by style. HTF = 10, premium/discount > 0 and rr ≥ 2 apply to every style. */
export interface FilterSpec {
    score: number;
    sweep: number;
    structure?: number;
    session?: number;
    /** Minimum stop distance as a fraction of the entry price. */
    minRiskPct?: number;
}

export interface TpSpec {
    /** First partial target, in R. */
    tp1R: number;
    /** Share of the position closed at TP1. */
    tp1Fraction: number;
    /** The rest: a fixed R, or the POI's liquidity target capped at `capR`. */
    final: { r: number } | { target: true; capR: number };
}

export interface StyleConfig {
    style: Style;
    tf: string;
    htf: string;
    symbols: string[];
    period: { from: number; to: number };
    oosFrom: number;
    engine: Partial<LiquidityPOIConfig>;
    filters: FilterSpec;
    tp: TpSpec;
    timeStopBars: number;
    slippage: number;
    minTrades: { is: number; oos: number };
    /** Whether funding is charged (perpetual-style holding periods). */
    funding: boolean;
}

export const FEES = { maker: 0.0002, taker: 0.0005, fundingFallbackPer8h: 0.0001 } as const;

const day = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d);
const endOf = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d, 23, 59, 59, 999);
const usdt = (bases: string[]): string[] => bases.map((b) => `${b}USDT`);
const KILLZONES: Array<[number, number]> = [
    [7, 10],
    [12, 15],
];

const SWING_BASES = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'LTC', 'BCH', 'TRX', 'ATOM', 'NEAR', 'UNI', 'ETC', 'FIL', 'AAVE', 'XLM'];
const POSITION_EXTRA = ['HBAR', 'VET', 'ALGO', 'ICP', 'THETA', 'EOS', 'XTZ', 'SAND', 'MANA', 'GRT'];

export const STYLES: Record<Style, StyleConfig> = {
    scalping: {
        style: 'scalping',
        tf: '5',
        htf: '60',
        symbols: usdt(['BTC', 'ETH', 'SOL']),
        period: { from: day(2025, 1, 1), to: endOf(2026, 11, 30) },
        oosFrom: day(2026, 1, 1),
        engine: { swingLen: 30, internalLen: 3, atrLen: 14, eqTolAtr: 0.1, dispRangeAtr: 1.5, bosWindowBars: 15, maxZoneAge: 288, usePeriodLevels: true, killzonesUtc: KILLZONES, scoreThreshold: 70 },
        filters: { score: 70, sweep: 15, session: 5, minRiskPct: 0.003 },
        tp: { tp1R: 1.5, tp1Fraction: 0.5, final: { r: 2.5 } },
        timeStopBars: 36,
        slippage: 0.0003,
        minTrades: { is: 300, oos: 150 },
        funding: false,
    },
    intraday: {
        style: 'intraday',
        tf: '15',
        htf: '240',
        symbols: usdt(['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI']),
        period: { from: day(2023, 1, 1), to: endOf(2026, 11, 30) },
        oosFrom: day(2025, 7, 1),
        engine: { swingLen: 50, internalLen: 5, atrLen: 14, eqTolAtr: 0.1, dispRangeAtr: 1.5, bosWindowBars: 15, maxZoneAge: 384, usePeriodLevels: true, killzonesUtc: KILLZONES, scoreThreshold: 60 },
        filters: { score: 60, sweep: 10, minRiskPct: 0.002 },
        tp: { tp1R: 2, tp1Fraction: 0.5, final: { target: true, capR: 5 } },
        timeStopBars: 96,
        slippage: 0.0002,
        minTrades: { is: 200, oos: 100 },
        funding: false,
    },
    swing: {
        style: 'swing',
        tf: '240',
        htf: 'D',
        symbols: usdt(SWING_BASES),
        period: { from: day(2021, 1, 1), to: endOf(2026, 11, 30) },
        oosFrom: day(2024, 7, 1),
        engine: { swingLen: 50, internalLen: 5, atrLen: 14, eqTolAtr: 0.1, dispRangeAtr: 1.5, bosWindowBars: 15, maxZoneAge: 180, usePeriodLevels: true, killzonesUtc: [], scoreThreshold: 60 },
        filters: { score: 60, sweep: 10, structure: 11.25 },
        tp: { tp1R: 2, tp1Fraction: 0.5, final: { target: true, capR: 8 } },
        timeStopBars: 90,
        slippage: 0.0001,
        minTrades: { is: 100, oos: 50 },
        funding: true,
    },
    position: {
        style: 'position',
        tf: 'D',
        htf: 'W',
        symbols: usdt([...SWING_BASES, ...POSITION_EXTRA]),
        period: { from: day(2019, 1, 1), to: endOf(2026, 11, 30) },
        oosFrom: day(2024, 1, 1),
        engine: { swingLen: 30, internalLen: 5, atrLen: 14, eqTolAtr: 0.15, dispRangeAtr: 1.5, bosWindowBars: 12, maxZoneAge: 300, usePeriodLevels: false, killzonesUtc: [], scoreThreshold: 65 },
        filters: { score: 65, sweep: 15, structure: 11.25 },
        tp: { tp1R: 2, tp1Fraction: 0.33, final: { target: true, capR: 12 } },
        timeStopBars: 120,
        slippage: 0.0001,
        minTrades: { is: 40, oos: 20 },
        funding: true,
    },
};

/** Position style: a symbol needs this much data inside the period (R6). */
export const POSITION_MIN_HISTORY_MS = 3 * 365 * 86_400_000;

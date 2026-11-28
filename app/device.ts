// Which devices get the trading simulator. Backtesting by hand needs room for the chart, the order form and the
// trade cards side by side; on a phone it is cramped enough to spoil the experience, so ChartLab offers it on
// tablets (an iPad mini and up) and larger only. Pure.

/**
 * The shorter side of the screen, in CSS pixels, from which the simulator opens. Phones stay below it in either
 * orientation (about 360–430); an iPad mini is 744 and a 7" Android tablet 600. The SCREEN decides, not the window,
 * so a narrow desktop window keeps the simulator.
 */
export const MIN_SIM_SCREEN = 600;

export function allowsTradingSimulator(screen: { width: number; height: number }): boolean {
    const shorter = Math.min(screen.width, screen.height);
    return Number.isFinite(shorter) && shorter >= MIN_SIM_SCREEN;
}

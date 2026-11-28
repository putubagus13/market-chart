import { describe, it, expect } from 'vitest';
import { allowsTradingSimulator, MIN_SIM_SCREEN } from '../app/device';

describe('allowsTradingSimulator: tablets (an iPad mini and up) and larger, never phones', () => {
    it.each([
        ['iPhone SE', 375, 667],
        ['iPhone 15', 393, 852],
        ['iPhone 15 Pro Max', 430, 932],
        ['iPhone 15 turned sideways', 852, 393],
        ['a large Android phone', 412, 915],
    ])('keeps it closed on %s (%ix%i)', (_name, width, height) => {
        expect(allowsTradingSimulator({ width, height })).toBe(false);
    });

    it.each([
        ['iPad mini', 744, 1133],
        ['iPad mini turned sideways', 1133, 744],
        ['iPad Air', 820, 1180],
        ['iPad Pro 12.9"', 1024, 1366],
        ['a 7" Android tablet', 600, 960],
        ['a laptop', 1440, 900],
        ['a desktop', 1920, 1080],
    ])('opens it on %s (%ix%i)', (_name, width, height) => {
        expect(allowsTradingSimulator({ width, height })).toBe(true);
    });

    it('draws the line at the shorter side of the screen', () => {
        expect(MIN_SIM_SCREEN).toBe(600);
        expect(allowsTradingSimulator({ width: 599, height: 2000 })).toBe(false);
        expect(allowsTradingSimulator({ width: 2000, height: 600 })).toBe(true);
    });

    it('stays closed when the screen size is unknown', () => {
        expect(allowsTradingSimulator({ width: 0, height: 0 })).toBe(false);
        expect(allowsTradingSimulator({ width: Number.NaN, height: 900 })).toBe(false);
    });
});

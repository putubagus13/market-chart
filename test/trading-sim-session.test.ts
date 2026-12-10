// @vitest-environment jsdom
// The session holds the simulator's state and actions, so any view of it can come and go: the
// order ticket, the account dock and the chart all act on the same one.
import { describe, it, expect, afterEach } from 'vitest';
import { setupSession, flush, nextBar, LAST_CLOSE } from './support/sim-harness';

describe('the simulator session', () => {
    afterEach(() => document.body.replaceChildren());

    it('places and closes a market trade with no view mounted', async () => {
        const { session, engine } = setupSession();
        await session.openDraft('long');
        expect(session.placeDraft({ tags: '', note: '' })).toBe(true);
        expect(engine.openTrades[0]!.entry).toBe(LAST_CLOSE);
        session.closeTrade(engine.openTrades[0]!.id);
        expect(engine.history[0]!.outcome).toBe('manual');
    });

    it('asks for the order page when a draft opens and for the positions page when it is placed', async () => {
        const { session } = setupSession();
        const asked: string[] = [];
        session.onShow((page) => asked.push(page));
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        expect(asked).toEqual(['order', 'positions']);
    });

    it('tells its subscribers when a replay bar changes what a trade is worth, until they leave', async () => {
        const { session, emitChart } = setupSession();
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        let changes = 0;
        const off = session.subscribe(() => (changes += 1));
        emitChart('bar', nextBar(1, 101.5, 102.5, 102));
        expect(changes).toBeGreaterThan(0);
        expect(session.lastBar!.close).toBe(102);
        off();
        const seen = changes;
        emitChart('bar', nextBar(2, 101.5, 102.5, 102.2));
        expect(changes).toBe(seen);
    });

    it("names the trade whose screenshots changed, so a view drops what it cached", async () => {
        const { session, engine } = setupSession();
        const ids: string[] = [];
        session.onShotsChanged((id) => ids.push(id));
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        const id = engine.openTrades[0]!.id;
        session.closeTrade(id);
        await flush();
        await flush();
        expect(ids).toContain(id);
    });

    it('stops listening to the chart once destroyed', async () => {
        const { session, engine, emitChart } = setupSession();
        await session.openDraft('long');
        session.placeDraft({ tags: '', note: '' });
        session.destroy();
        emitChart('bar', nextBar(1, 50, 150, 100));
        expect(engine.openTrades).toHaveLength(1);
    });
});

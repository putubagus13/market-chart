// The trade simulator reads whole in Indonesian: a half-translated ticket or statistics view
// would mix two languages in one sentence.
import { describe, it, expect } from 'vitest';
import english from '../src/locales/en.json';
import indonesian from '../src/locales/id.json';

describe('the simulator in Indonesian', () => {
    it('translates every simulator message', () => {
        expect(Object.keys(english).filter((k) => k.startsWith('widget.sim.') && !(k in indonesian))).toEqual([]);
    });
});

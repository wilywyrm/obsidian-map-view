import { describe, it, expect } from 'vitest';
import nlp from 'compromise';

describe('compromise dependency', () => {
    it('detects Paris as a place', () => {
        const doc = nlp('I visited Paris.');
        const places = doc.places().out('array');
        expect(places.some((place) => place.includes('Paris'))).toBe(true);
    });
});

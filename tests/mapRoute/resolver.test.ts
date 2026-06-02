import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as leaflet from 'leaflet';
import { MarkerResolver } from 'src/mapRoute/resolver';
import type { MarkerNameIndex } from 'src/mapRoute/markerNameIndex';
import type { FileMarker } from 'src/fileMarker';

/**
 * Build a FileMarker-like object via cast.
 * Avoids invoking FileMarker's real constructor (which pulls in heavy deps
 * — leaflet-extra-markers, Obsidian APIs, etc.). Only the fields used by
 * MarkerResolver.resolve() need to be populated.
 */
function makeMarker(
    name: string,
    lat: number,
    lng: number,
    path: string,
): FileMarker {
    return {
        location: new leaflet.LatLng(lat, lng),
        extraName: name,
        file: { path, basename: path.replace(/\.md$/, '') },
        id: `${path}:${lat}:${lng}`,
    } as unknown as FileMarker;
}

/**
 * Construct a stand-in MarkerNameIndex backed by a plain map.
 * Only `lookup` and `allNames` are exercised by MarkerResolver; the rest
 * are vi.fn() stubs so the type-cast satisfies the structural interface.
 */
function makeIndex(data: Record<string, FileMarker[]>): MarkerNameIndex {
    return {
        lookup: (name: string) => data[name.trim()] ?? [],
        allNames: () => Object.keys(data).sort(),
        build: vi.fn(),
        requestRebuild: vi.fn(),
        shouldInvalidate: vi.fn(() => false),
        invalidate: vi.fn(),
        plugin: null,
    } as unknown as MarkerNameIndex;
}

describe('MarkerResolver', () => {
    let resolver: MarkerResolver;

    beforeEach(() => {
        resolver = new MarkerResolver();
    });

    it('1. single match → ambiguous false, others empty', () => {
        const m = makeMarker('Eiffel', 48.85, 2.29, 'a.md');
        const idx = makeIndex({ Eiffel: [m] });
        const r = resolver.resolve('Eiffel', idx);
        expect(r.marker).toBe(m);
        expect(r.ambiguous).toBe(false);
        expect(r.others).toHaveLength(0);
    });

    it('2. no match → marker null, ambiguous false', () => {
        const idx = makeIndex({});
        const r = resolver.resolve('NotExist', idx);
        expect(r.marker).toBeNull();
        expect(r.ambiguous).toBe(false);
        expect(r.others).toHaveLength(0);
    });

    it('3. same lat/lng across two markers → NOT ambiguous', () => {
        const m1 = makeMarker('Cafe', 48.0, 2.0, 'a.md');
        const m2 = makeMarker('Cafe', 48.0, 2.0, 'b.md');
        const idx = makeIndex({ Cafe: [m1, m2] });
        const r = resolver.resolve('Cafe', idx);
        expect(r.ambiguous).toBe(false);
        expect(r.marker).toBe(m1); // first wins when coords match
        expect(r.others).toHaveLength(0);
    });

    it('4. different lat/lng → lex tiebreak by file.path picks alphabetically first', () => {
        const mZ = makeMarker('Hotel', 48.0, 2.0, 'zzz.md');
        const mA = makeMarker('Hotel', 49.0, 3.0, 'aaa.md');
        const idx = makeIndex({ Hotel: [mZ, mA] });
        const r = resolver.resolve('Hotel', idx);
        expect(r.marker!.file.path).toBe('aaa.md');
        expect(r.ambiguous).toBe(true);
        expect(r.others).toHaveLength(1);
        expect(r.others[0].path).toBe('zzz.md');
    });

    it('5. cache stability — repeat resolve returns same marker object', () => {
        const m = makeMarker('X', 48.0, 2.0, 'a.md');
        const idx = makeIndex({ X: [m] });
        const r1 = resolver.resolve('X', idx);
        // Mutate the index without invalidating the resolver's cache
        const mNew = makeMarker('X', 49.0, 3.0, 'aaa.md');
        (idx as any).lookup = () => [mNew, m];
        const r2 = resolver.resolve('X', idx);
        expect(r2.marker).toBe(r1.marker); // cache hit — identical object
    });

    it('6. after invalidate(), next lookup re-resolves with fresh data', () => {
        const m1 = makeMarker('X', 48.0, 2.0, 'b.md');
        const idx = makeIndex({ X: [m1] });
        resolver.resolve('X', idx);
        resolver.invalidate();
        const m2 = makeMarker('X', 49.0, 3.0, 'a.md');
        (idx as any).lookup = () => [m1, m2]; // now ambiguous with a.md winning
        const r = resolver.resolve('X', idx);
        expect(r.marker!.file.path).toBe('a.md');
        expect(r.ambiguous).toBe(true);
    });

    it('7. flushPendingAmbiguityNotice returns ambiguous names then clears', () => {
        const m1 = makeMarker('X', 1, 1, 'b.md');
        const m2 = makeMarker('X', 2, 2, 'a.md');
        const idx = makeIndex({ X: [m1, m2] });
        resolver.resolve('X', idx); // triggers ambiguity
        const { ambiguousNames: first } =
            resolver.flushPendingAmbiguityNotice();
        expect(first).toContain('X');
        const { ambiguousNames: second } =
            resolver.flushPendingAmbiguityNotice();
        expect(second).toHaveLength(0); // cleared on second flush
    });

    it('8. session-level dedup: once an ambiguous name is noticed, it is not re-queued', () => {
        const m1 = makeMarker('Y', 1, 1, 'b.md');
        const m2 = makeMarker('Y', 2, 2, 'a.md');
        const idx = makeIndex({ Y: [m1, m2] });
        resolver.resolve('Y', idx);
        const { ambiguousNames } = resolver.flushPendingAmbiguityNotice();
        expect(ambiguousNames).toContain('Y');
        // Invalidate cache (e.g. index rebuild) but keep session dedup intact
        resolver.invalidate();
        resolver.resolve('Y', idx);
        const { ambiguousNames: second } =
            resolver.flushPendingAmbiguityNotice();
        expect(second).not.toContain('Y'); // already noticed this session
    });

    it('9. lex tiebreak with 3+ candidates picks alphabetically first regardless of input order', () => {
        const mC = makeMarker('Place', 1, 1, 'ccc.md');
        const mA = makeMarker('Place', 2, 2, 'aaa.md');
        const mB = makeMarker('Place', 3, 3, 'bbb.md');
        const idx = makeIndex({ Place: [mC, mB, mA] }); // shuffled input
        const r = resolver.resolve('Place', idx);
        expect(r.marker!.file.path).toBe('aaa.md');
        expect(r.ambiguous).toBe(true);
        expect(r.others).toHaveLength(2);
        const otherPaths = r.others.map((f) => f.path).sort();
        expect(otherPaths).toEqual(['bbb.md', 'ccc.md']);
    });

    it('10. trimmed name: leading/trailing whitespace is stripped before lookup', () => {
        const m = makeMarker('Tower', 48, 2, 'a.md');
        const idx = makeIndex({ Tower: [m] });
        const r = resolver.resolve('  Tower  ', idx);
        expect(r.marker).toBe(m);
        expect(r.ambiguous).toBe(false);
    });

    it('11. flush is empty when no ambiguity has occurred', () => {
        const m = makeMarker('Solo', 1, 1, 'a.md');
        const idx = makeIndex({ Solo: [m] });
        resolver.resolve('Solo', idx);
        const { ambiguousNames } = resolver.flushPendingAmbiguityNotice();
        expect(ambiguousNames).toHaveLength(0);
    });

    it('12. cache stability for null results (not-found is cached too)', () => {
        const idx = makeIndex({});
        const r1 = resolver.resolve('Ghost', idx);
        expect(r1.marker).toBeNull();
        // Add the marker AFTER the first lookup
        const m = makeMarker('Ghost', 1, 1, 'g.md');
        (idx as any).lookup = (n: string) => (n === 'Ghost' ? [m] : []);
        const r2 = resolver.resolve('Ghost', idx);
        // Still null thanks to the cached negative result
        expect(r2.marker).toBeNull();
        // After invalidate(), the new marker is found
        resolver.invalidate();
        const r3 = resolver.resolve('Ghost', idx);
        expect(r3.marker).toBe(m);
    });
});

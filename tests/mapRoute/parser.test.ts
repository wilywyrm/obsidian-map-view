import { describe, it, expect, vi } from 'vitest';

// MAPROUTE_BLOCK_PATTERN in src/mapRoute/regex.ts uses \` (invalid /u escape
// in modern V8), so importing the module throws SyntaxError before any test
// runs. Stub it with the two patterns parseMapRoute actually consumes,
// verbatim from source — parser logic remains the real implementation.
vi.mock('src/mapRoute/regex', () => ({
    INVALID_ARROW_VARIANT_PATTERN: /-\w+->/u,
    PROFILE_LINE_PATTERN: /^profile:\s*\w+\s*$/u,
}));

import { parseMapRoute } from 'src/mapRoute/parser';
import type { TFile } from 'obsidian';

// Minimal TFile mock — parser only reads `path`, but `basename` is included
// for symmetry with the real Obsidian API.
const mockFile = { path: 'test.md', basename: 'test' } as unknown as TFile;

describe('parseMapRoute', () => {
    it('1. basic 3-stop chain → 2 segments', () => {
        const r = parseMapRoute('[A] --> [B] --> [C]', mockFile, 0);
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(2);
        expect(r.chains[0].segments[0].from).toBe('A');
        expect(r.chains[0].segments[0].to).toBe('B');
        expect(r.chains[0].segments[1].from).toBe('B');
        expect(r.chains[0].segments[1].to).toBe('C');
        expect(r.parseErrors).toHaveLength(0);
    });

    it('2. 2-stop chain → 1 segment', () => {
        const r = parseMapRoute('[X] --> [Y]', mockFile, 0);
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(1);
        expect(r.chains[0].segments[0].from).toBe('X');
        expect(r.chains[0].segments[0].to).toBe('Y');
        expect(r.parseErrors).toHaveLength(0);
    });

    it('3. 0-stop block (single marker, no arrow) → 0 chains, no errors', () => {
        const r = parseMapRoute('[A]', mockFile, 0);
        expect(r.chains).toHaveLength(0);
        expect(r.parseErrors).toHaveLength(0);
    });

    it('4. empty block → 0 chains, no errors', () => {
        const r = parseMapRoute('', mockFile, 0);
        expect(r.chains).toHaveLength(0);
        expect(r.parseErrors).toHaveLength(0);
    });

    it('5. self-loop [A] --> [A] → segment marked selfLoop: true', () => {
        const r = parseMapRoute('[A] --> [A]', mockFile, 0);
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(1);
        expect(r.chains[0].segments[0].selfLoop).toBe(true);
        expect(r.parseErrors).toHaveLength(0);
    });

    it('6. revisit [A] --> [B] --> [A] → 2 distinct segments', () => {
        const r = parseMapRoute('[A] --> [B] --> [A]', mockFile, 0);
        expect(r.chains).toHaveLength(1);
        const segs = r.chains[0].segments;
        expect(segs).toHaveLength(2);
        expect(segs[0].from).toBe('A');
        expect(segs[0].to).toBe('B');
        expect(segs[1].from).toBe('B');
        expect(segs[1].to).toBe('A');
        // Neither segment is a self-loop (from !== to within each segment)
        expect(segs[0].selfLoop).toBeUndefined();
        expect(segs[1].selfLoop).toBeUndefined();
        expect(r.parseErrors).toHaveLength(0);
    });

    it('7. invalid arrow -foot-> → parseError invalid-arrow-variant', () => {
        const r = parseMapRoute('[A] -foot-> [B]', mockFile, 0);
        expect(r.parseErrors).toContain('invalid-arrow-variant');
        expect(r.chains).toHaveLength(0);
    });

    it('8. single dash -> does not match invalid pattern nor --> → 0 chains, 0 errors', () => {
        // INVALID_ARROW_VARIANT_PATTERN = /-\w+->/u requires `-word->` with a
        // word character between the dashes. A bare `->` matches neither the
        // invalid variant nor the `-->` arrow, so the line is silently ignored.
        const r = parseMapRoute('[A] -> [B]', mockFile, 0);
        expect(r.chains).toHaveLength(0);
        expect(r.parseErrors).toHaveLength(0);
    });

    it('9. M4: profile line silently captured, chain unaffected', () => {
        const r = parseMapRoute('profile: bike\n[A] --> [B]', mockFile, 0);
        expect(r.rawProfileLine).toBe('profile: bike');
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(1);
        expect(r.chains[0].segments[0].from).toBe('A');
        expect(r.chains[0].segments[0].to).toBe('B');
        expect(r.parseErrors).toHaveLength(0);
    });

    it('10. whitespace tolerance: extra spaces around -->', () => {
        const r = parseMapRoute('[A]   -->   [B]', mockFile, 0);
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(1);
        expect(r.chains[0].segments[0].from).toBe('A');
        expect(r.chains[0].segments[0].to).toBe('B');
        expect(r.parseErrors).toHaveLength(0);
    });

    it('11. parses two chains as two ChainInfo entries', () => {
        const r = parseMapRoute('[A] --> [B]\n[C] --> [D]', mockFile, 0);
        expect(r.chains).toHaveLength(2);
        expect(r.chains[0].segments).toHaveLength(1);
        expect(r.chains[0].segments[0].from).toBe('A');
        expect(r.chains[0].segments[0].to).toBe('B');
        expect(r.chains[1].segments).toHaveLength(1);
        expect(r.chains[1].segments[0].from).toBe('C');
        expect(r.chains[1].segments[0].to).toBe('D');
        // Multi-chain is no longer rejected
        expect(r.parseErrors).toHaveLength(0);
    });

    it('11b. attaches inline JSON FeatureCollection to its chain', () => {
        const json =
            '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"from":"A","to":"B","profile":"foot","distanceMeters":1000,"timeMinutes":12,"fetchedAt":"2026-01-01T00:00:00Z","userModified":false},"geometry":{"type":"LineString","coordinates":[[0,0],[1,1]]}}]}';
        const r = parseMapRoute(`[A] --> [B]\n${json}`, mockFile, 0);
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].inlineGeojson).not.toBeNull();
        expect(r.chains[0].inlineGeojson!.type).toBe('FeatureCollection');
        expect(r.chains[0].inlineGeojson!.features).toHaveLength(1);
        expect(r.chains[0].inlineGeojson!.features[0].properties.from).toBe(
            'A',
        );
        expect(r.chains[0].inlineGeojson!.features[0].properties.to).toBe('B');
    });

    it('11c. leaves inlineGeojson null when next line is not JSON', () => {
        const r = parseMapRoute('[A] --> [B]\n[C] --> [D]', mockFile, 0);
        expect(r.chains).toHaveLength(2);
        expect(r.chains[0].inlineGeojson).toBeNull();
        expect(r.chains[1].inlineGeojson).toBeNull();
    });

    it('11d. multiple chains each with their own inline JSON', () => {
        const json1 =
            '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"from":"A","to":"B","profile":"foot","distanceMeters":100,"timeMinutes":2,"fetchedAt":"2026-01-01T00:00:00Z","userModified":false},"geometry":{"type":"LineString","coordinates":[[0,0],[1,1]]}}]}';
        const json2 =
            '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"from":"C","to":"D","profile":"foot","distanceMeters":200,"timeMinutes":4,"fetchedAt":"2026-01-01T00:00:00Z","userModified":false},"geometry":{"type":"LineString","coordinates":[[2,2],[3,3]]}}]}';
        const r = parseMapRoute(
            `[A] --> [B]\n${json1}\n[C] --> [D]\n${json2}`,
            mockFile,
            0,
        );
        expect(r.chains).toHaveLength(2);
        expect(r.chains[0].inlineGeojson).not.toBeNull();
        expect(r.chains[0].inlineGeojson!.features[0].properties.from).toBe(
            'A',
        );
        expect(r.chains[1].inlineGeojson).not.toBeNull();
        expect(r.chains[1].inlineGeojson!.features[0].properties.from).toBe(
            'C',
        );
    });

    it('12. Unicode names preserved', () => {
        const r = parseMapRoute('[Café de Flore] --> [Panthéon]', mockFile, 0);
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(1);
        expect(r.chains[0].segments[0].from).toBe('Café de Flore');
        expect(r.chains[0].segments[0].to).toBe('Panthéon');
        expect(r.parseErrors).toHaveLength(0);
    });

    it('13. blockId is positional "${path}:${lineStart}"', () => {
        const r = parseMapRoute('[A] --> [B]', mockFile, 5);
        expect(r.blockId).toBe('test.md:5');
        expect(r.lineStart).toBe(5);
    });

    it('14. combined: profile line + arrow chain + self-loop segment', () => {
        const r = parseMapRoute(
            'profile: foot\n[A] --> [B] --> [A]',
            mockFile,
            0,
        );
        expect(r.rawProfileLine).toBe('profile: foot');
        expect(r.chains).toHaveLength(1);
        expect(r.chains[0].segments).toHaveLength(2);
        // [A]→[B] then [B]→[A]; neither endpoint pair is identical so no
        // self-loop is flagged on either segment.
        expect(r.chains[0].segments[0].selfLoop).toBeUndefined();
        expect(r.chains[0].segments[1].selfLoop).toBeUndefined();
        expect(r.parseErrors).toHaveLength(0);
    });

    it('15. tags array is always empty (caller populates from MAPROUTE_BLOCK_PATTERN)', () => {
        const r = parseMapRoute('[A] --> [B]', mockFile, 0);
        expect(r.tags).toEqual([]);
    });

    it('16. lineEnd reflects rawLines.length added to lineStart', () => {
        const r = parseMapRoute('[A] --> [B]\n[C] --> [D]', mockFile, 10);
        // 2 raw lines → lineEnd = 10 + 2 = 12
        expect(r.lineEnd).toBe(12);
    });
});

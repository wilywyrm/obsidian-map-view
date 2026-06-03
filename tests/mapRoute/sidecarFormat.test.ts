import { describe, it, expect } from 'vitest';
import {
    findMapRouteBlockBounds,
    serializeBlockBody,
    makeFeatureCollection,
    diffSegments,
    isUserModified,
} from 'src/mapRoute/sidecarFormat';
import type {
    Segment,
    ChainInfo,
    SidecarFeature,
    SidecarFeatureCollection,
    BracketName,
} from 'src/mapRoute/types';

// ---------- helpers ----------

function makeSegment(from: string, to: string): Segment {
    return { from: from as BracketName, to: to as BracketName };
}

function makeFeature(
    from: string,
    to: string,
    overrides: Partial<SidecarFeature['properties']> = {},
): SidecarFeature {
    return {
        type: 'Feature',
        properties: {
            from,
            to,
            profile: 'foot',
            distanceMeters: 1000,
            timeMinutes: 12,
            fetchedAt: '2026-01-01T00:00:00.000Z',
            userModified: false,
            ...overrides,
        },
        geometry: {
            type: 'LineString',
            coordinates: [
                [0, 0],
                [1, 1],
            ],
        },
    };
}

function makeChain(
    rawLine: string,
    segments: Segment[],
    inlineGeojson: SidecarFeatureCollection | null = null,
    lineIndexInBody = 0,
): ChainInfo {
    return { rawLine, segments, inlineGeojson, lineIndexInBody };
}

function findMaprouteLineStart(note: string): number {
    return note.split('\n').findIndex((l) => l.trim() === '```maproute');
}

// ---------- tests ----------

describe('findMapRouteBlockBounds', () => {
    it('1. locates the body bounds of a basic block', () => {
        const note =
            '---\nlocation: [48,2]\n---\nSome text.\n```maproute\n[A] --> [B]\n```\nMore text';
        const lineStart = findMaprouteLineStart(note);
        const result = findMapRouteBlockBounds(note, lineStart);
        expect(result).not.toBeNull();
        expect(result!.closingFenceLine).toBeGreaterThan(lineStart);
        // The body should contain "[A] --> [B]"
        const body = note.slice(result!.bodyStart, result!.bodyEnd);
        expect(body).toContain('[A] --> [B]');
    });

    it('2. returns null when the closing fence is missing', () => {
        const note =
            '---\nlocation: [48,2]\n---\nSome text.\n```maproute\n[A] --> [B]\nMore text without close';
        const lineStart = findMaprouteLineStart(note);
        const result = findMapRouteBlockBounds(note, lineStart);
        expect(result).toBeNull();
    });

    it('3. returns null when no opening fence at or after lineStart', () => {
        const note = '---\nlocation: [48,2]\n---\nNo maproute block here.\n';
        const result = findMapRouteBlockBounds(note, 0);
        expect(result).toBeNull();
    });

    it('4. body contents excludes the fence lines themselves', () => {
        const note = '```maproute\n[A] --> [B]\n[C] --> [D]\n```\n';
        const result = findMapRouteBlockBounds(note, 0);
        expect(result).not.toBeNull();
        const body = note.slice(result!.bodyStart, result!.bodyEnd);
        // Body should NOT include "```maproute" or trailing "```"
        expect(body).not.toContain('```maproute');
        expect(body).toContain('[A] --> [B]');
        expect(body).toContain('[C] --> [D]');
    });

    it('5. finds block when lineStart points to a line before the fence', () => {
        const note = 'Prose\nMore prose\n```maproute\n[A] --> [B]\n```\n';
        const result = findMapRouteBlockBounds(note, 0);
        expect(result).not.toBeNull();
        // Should find the fence at line 2 (0-indexed)
        expect(result!.closingFenceLine).toBe(4);
    });
});

describe('serializeBlockBody', () => {
    it('6. emits one rawLine per chain', () => {
        const chains = [
            makeChain('[A] --> [B]', [makeSegment('A', 'B')]),
            makeChain('[C] --> [D]', [makeSegment('C', 'D')]),
        ];
        const out = serializeBlockBody(chains, null);
        expect(out).toContain('[A] --> [B]');
        expect(out).toContain('[C] --> [D]');
    });

    it('7. emits inline JSON line under chains with inlineGeojson set', () => {
        const fc = makeFeatureCollection([makeFeature('A', 'B')], false);
        const chains = [makeChain('[A] --> [B]', [makeSegment('A', 'B')], fc)];
        const out = serializeBlockBody(chains, null);
        const lines = out.split('\n');
        // First line is the rawLine; second should be the serialized JSON.
        expect(lines[0]).toBe('[A] --> [B]');
        const parsed = JSON.parse(lines[1]) as SidecarFeatureCollection;
        expect(parsed.type).toBe('FeatureCollection');
        expect(parsed.features).toHaveLength(1);
        expect(parsed.features[0].properties.from).toBe('A');
        expect(parsed.features[0].properties.to).toBe('B');
    });

    it('8. omits JSON line under chains with inlineGeojson null', () => {
        const chains = [
            makeChain('[A] --> [B]', [makeSegment('A', 'B')], null),
            makeChain('[C] --> [D]', [makeSegment('C', 'D')], null),
        ];
        const out = serializeBlockBody(chains, null);
        // Body should be exactly the two rawLines plus a trailing newline.
        expect(out).toBe('[A] --> [B]\n[C] --> [D]\n');
        // No JSON anywhere.
        expect(out).not.toContain('FeatureCollection');
    });

    it('9. includes profile line at the top when set', () => {
        const chains = [makeChain('[A] --> [B]', [makeSegment('A', 'B')])];
        const out = serializeBlockBody(chains, 'profile: foot');
        const lines = out.split('\n');
        expect(lines[0]).toBe('profile: foot');
        expect(lines[1]).toBe('[A] --> [B]');
    });

    it('10. omits profile line when null', () => {
        const chains = [makeChain('[A] --> [B]', [makeSegment('A', 'B')])];
        const out = serializeBlockBody(chains, null);
        expect(out).not.toContain('profile:');
        const lines = out.split('\n');
        expect(lines[0]).toBe('[A] --> [B]');
    });

    it('11. mixed chains: some with inlineGeojson, some without', () => {
        const fc = makeFeatureCollection([makeFeature('A', 'B')], false);
        const chains = [
            makeChain('[A] --> [B]', [makeSegment('A', 'B')], fc),
            makeChain('[C] --> [D]', [makeSegment('C', 'D')], null),
        ];
        const out = serializeBlockBody(chains, null);
        const lines = out.split('\n').filter((l) => l.length > 0);
        // 3 non-empty lines: chain1 raw, chain1 JSON, chain2 raw.
        expect(lines).toHaveLength(3);
        expect(lines[0]).toBe('[A] --> [B]');
        expect(JSON.parse(lines[1]).type).toBe('FeatureCollection');
        expect(lines[2]).toBe('[C] --> [D]');
    });

    it('12. body always ends with a single newline', () => {
        const chains = [makeChain('[A] --> [B]', [makeSegment('A', 'B')])];
        const out = serializeBlockBody(chains, null);
        expect(out.endsWith('\n')).toBe(true);
        expect(out.endsWith('\n\n')).toBe(false);
    });
});

describe('diffSegments', () => {
    it('13. reports missing segments when sidecar lacks one', () => {
        const declared = [makeSegment('A', 'B'), makeSegment('B', 'C')];
        const existing = [makeFeature('A', 'B')];
        const { missing, extra } = diffSegments(declared, existing);
        expect(missing).toHaveLength(1);
        expect(missing[0].from).toBe('B');
        expect(missing[0].to).toBe('C');
        expect(extra).toHaveLength(0);
    });

    it('14. reports extra features when sidecar has stale segments', () => {
        const declared = [makeSegment('A', 'B')];
        const existing = [makeFeature('A', 'B'), makeFeature('B', 'C')];
        const { missing, extra } = diffSegments(declared, existing);
        expect(missing).toHaveLength(0);
        expect(extra).toHaveLength(1);
        expect(extra[0].properties.from).toBe('B');
        expect(extra[0].properties.to).toBe('C');
    });

    it('15. empty inputs → empty missing and empty extra', () => {
        const { missing, extra } = diffSegments([], []);
        expect(missing).toEqual([]);
        expect(extra).toEqual([]);
    });

    it('16. treats A→B and B→A as distinct (ordered pair)', () => {
        const declared = [makeSegment('A', 'B')];
        const existing = [makeFeature('B', 'A')];
        const { missing, extra } = diffSegments(declared, existing);
        expect(missing).toHaveLength(1);
        expect(missing[0]).toEqual(makeSegment('A', 'B'));
        expect(extra).toHaveLength(1);
        expect(extra[0].properties.from).toBe('B');
        expect(extra[0].properties.to).toBe('A');
    });
});

describe('isUserModified', () => {
    it('17. returns true when properties.userModified === true', () => {
        const fc: SidecarFeatureCollection = {
            type: 'FeatureCollection',
            features: [],
            properties: { userModified: true },
        };
        expect(isUserModified(fc)).toBe(true);
    });

    it('18. returns false when properties.userModified === false', () => {
        const fc: SidecarFeatureCollection = {
            type: 'FeatureCollection',
            features: [],
            properties: { userModified: false },
        };
        expect(isUserModified(fc)).toBe(false);
    });

    it('19. returns false when properties is missing entirely', () => {
        const fc: SidecarFeatureCollection = {
            type: 'FeatureCollection',
            features: [],
        };
        expect(isUserModified(fc)).toBe(false);
    });
});

describe('makeFeatureCollection', () => {
    it('20. produces a valid SidecarFeatureCollection shape', () => {
        const feats = [makeFeature('A', 'B')];
        const fc = makeFeatureCollection(feats, false);
        expect(fc.type).toBe('FeatureCollection');
        expect(fc.features).toEqual(feats);
        expect(fc.properties).toEqual({ userModified: false });
    });

    it('21. encodes userModified=true on the FeatureCollection properties', () => {
        const fc = makeFeatureCollection([makeFeature('A', 'B')], true);
        expect(fc.properties?.userModified).toBe(true);
    });

    it('22. preserves an empty features array', () => {
        const fc = makeFeatureCollection([], false);
        expect(fc.type).toBe('FeatureCollection');
        expect(fc.features).toEqual([]);
        expect(fc.properties).toEqual({ userModified: false });
    });
});

import { describe, it, expect } from 'vitest';
import {
    serializeSidecar,
    findSidecarForBlock,
    diffSegments,
    isUserModified,
} from 'src/mapRoute/sidecarFormat';
import type {
    Segment,
    SidecarFeature,
    SidecarFeatureCollection,
    MapRouteBlock,
    BracketName,
} from 'src/mapRoute/types';
import type { TFile } from 'obsidian';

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

function makeBlock(lineStart: number, filePath = 'test.md'): MapRouteBlock {
    return {
        segments: [makeSegment('A', 'B')],
        tags: [],
        rawProfileLine: null,
        sourceFile: { path: filePath, basename: 'test' } as unknown as TFile,
        lineStart,
        lineEnd: lineStart + 4,
        blockId: `${filePath}:${lineStart}`,
        parseErrors: [],
    };
}

function findMaprouteLineStart(note: string): number {
    return note.split('\n').findIndex((l) => l.trim() === '```maproute');
}

// ---------- tests ----------

describe('serializeSidecar', () => {
    it('1. produces %% comments and geojson fence', () => {
        const feat = makeFeature('A', 'B');
        const out = serializeSidecar([feat], 'id-1', [], false);
        expect(out).toContain('%% maproute-sidecar:');
        expect(out).toContain('%% maproute-id: id-1');
        expect(out).toContain('```geojson');
        expect(out).toContain('```\n'); // closing fence
    });

    it('2. emits a tag line when tags are provided (strips leading #)', () => {
        const feat = makeFeature('A', 'B');
        const out = serializeSidecar([feat], 'id-1', ['#day1'], false);
        expect(out).toContain('tag:day1');
        // and not the # form
        expect(out).not.toContain('tag:#day1');
    });

    it('3. encodes userModified=true in the FeatureCollection properties', () => {
        const feat = makeFeature('A', 'B');
        const out = serializeSidecar([feat], 'id-1', [], true);
        // Extract the JSON between ```geojson and the closing ```
        const m = out.match(/```geojson\n([\s\S]*?)\n```/);
        expect(m).not.toBeNull();
        const parsed = JSON.parse(m![1]) as SidecarFeatureCollection;
        expect(parsed.properties?.userModified).toBe(true);
    });

    it('3b. encodes userModified=false in the FeatureCollection properties', () => {
        const feat = makeFeature('A', 'B');
        const out = serializeSidecar([feat], 'id-1', [], false);
        const m = out.match(/```geojson\n([\s\S]*?)\n```/);
        expect(m).not.toBeNull();
        const parsed = JSON.parse(m![1]) as SidecarFeatureCollection;
        expect(parsed.properties?.userModified).toBe(false);
        expect(parsed.type).toBe('FeatureCollection');
        expect(parsed.features).toHaveLength(1);
    });
});

describe('findSidecarForBlock', () => {
    it('4. returns the sidecar when it immediately follows the block', () => {
        const sidecarText = serializeSidecar(
            [makeFeature('A', 'B')],
            'test.md:4',
            [],
            false,
        );
        const note =
            '---\nlocation: [48,2]\n---\nSome text.\n```maproute\n[A] --> [B]\n```\n' +
            sidecarText +
            '\nMore text';
        const lineStart = findMaprouteLineStart(note);
        const block = makeBlock(lineStart);
        const result = findSidecarForBlock(note, block);
        expect(result).not.toBeNull();
        expect(result!.featureCollection.type).toBe('FeatureCollection');
        expect(result!.featureCollection.features).toHaveLength(1);
        expect(result!.featureCollection.features[0].properties.from).toBe('A');
        expect(result!.featureCollection.features[0].properties.to).toBe('B');
    });

    it('5. returns null when a blank line separates block and sidecar', () => {
        const sidecarText = serializeSidecar(
            [makeFeature('A', 'B')],
            'test.md:4',
            [],
            false,
        );
        const note =
            '---\nlocation: [48,2]\n---\nSome text.\n```maproute\n[A] --> [B]\n```\n\n' +
            sidecarText +
            '\nMore text';
        const lineStart = findMaprouteLineStart(note);
        const block = makeBlock(lineStart);
        const result = findSidecarForBlock(note, block);
        expect(result).toBeNull();
    });

    it('6. returns null when no sidecar follows the block', () => {
        const note =
            '---\nlocation: [48,2]\n---\nSome text.\n```maproute\n[A] --> [B]\n```\nJust more prose, no sidecar here.\n';
        const lineStart = findMaprouteLineStart(note);
        const block = makeBlock(lineStart);
        const result = findSidecarForBlock(note, block);
        expect(result).toBeNull();
    });

    it('7. round-trip: serializeSidecar → embed → findSidecarForBlock preserves properties', () => {
        const original = makeFeature('A', 'B', {
            distanceMeters: 2345,
            timeMinutes: 30,
            fetchedAt: '2026-06-15T12:34:56.000Z',
            userModified: true,
        });
        const sidecarText = serializeSidecar(
            [original],
            'test.md:4',
            ['#day1'],
            true,
        );
        const note =
            '---\nlocation: [48,2]\n---\nIntro.\n```maproute\n[A] --> [B]\n```\n' +
            sidecarText +
            'After.\n';
        const lineStart = findMaprouteLineStart(note);
        const block = makeBlock(lineStart);
        const result = findSidecarForBlock(note, block);
        expect(result).not.toBeNull();
        const fc = result!.featureCollection;
        expect(fc.properties?.userModified).toBe(true);
        expect(fc.features).toHaveLength(1);
        const p = fc.features[0].properties;
        expect(p.from).toBe('A');
        expect(p.to).toBe('B');
        expect(p.profile).toBe('foot');
        expect(p.distanceMeters).toBe(2345);
        expect(p.timeMinutes).toBe(30);
        expect(p.fetchedAt).toBe('2026-06-15T12:34:56.000Z');
        expect(p.userModified).toBe(true);
        expect(fc.features[0].geometry.coordinates).toEqual([
            [0, 0],
            [1, 1],
        ]);
    });
});

describe('diffSegments', () => {
    it('8. reports missing segments when sidecar lacks one', () => {
        const declared = [makeSegment('A', 'B'), makeSegment('B', 'C')];
        const existing = [makeFeature('A', 'B')];
        const { missing, extra } = diffSegments(declared, existing);
        expect(missing).toHaveLength(1);
        expect(missing[0].from).toBe('B');
        expect(missing[0].to).toBe('C');
        expect(extra).toHaveLength(0);
    });

    it('9. reports extra features when sidecar has stale segments', () => {
        const declared = [makeSegment('A', 'B')];
        const existing = [makeFeature('A', 'B'), makeFeature('B', 'C')];
        const { missing, extra } = diffSegments(declared, existing);
        expect(missing).toHaveLength(0);
        expect(extra).toHaveLength(1);
        expect(extra[0].properties.from).toBe('B');
        expect(extra[0].properties.to).toBe('C');
    });

    it('10. empty inputs → empty missing and empty extra', () => {
        const { missing, extra } = diffSegments([], []);
        expect(missing).toEqual([]);
        expect(extra).toEqual([]);
    });

    it('10b. treats A→B and B→A as distinct (ordered pair)', () => {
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
    it('11. returns true when properties.userModified === true', () => {
        const fc: SidecarFeatureCollection = {
            type: 'FeatureCollection',
            features: [],
            properties: { userModified: true },
        };
        expect(isUserModified(fc)).toBe(true);
    });

    it('12. returns false when properties.userModified === false', () => {
        const fc: SidecarFeatureCollection = {
            type: 'FeatureCollection',
            features: [],
            properties: { userModified: false },
        };
        expect(isUserModified(fc)).toBe(false);
    });

    it('12b. returns false when properties is missing entirely', () => {
        const fc: SidecarFeatureCollection = {
            type: 'FeatureCollection',
            features: [],
        };
        expect(isUserModified(fc)).toBe(false);
    });
});

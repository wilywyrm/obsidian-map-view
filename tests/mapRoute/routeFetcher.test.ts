import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as leaflet from 'leaflet';
import type { ResolvedSegment } from 'src/mapRoute/types';
import type { PluginSettings } from 'src/settings';

// Mock the routing module BEFORE importing the unit under test
vi.mock('src/routing', () => ({
    calcRoute: vi.fn(),
}));

import { fetchSegmentsSequentially } from 'src/mapRoute/routeFetcher';
import { calcRoute } from 'src/routing';

const mockCalcRoute = vi.mocked(calcRoute);

function makeSegment(
    fromName: string,
    toName: string,
    fromLat = 48.0,
    toLat = 49.0,
): ResolvedSegment {
    return {
        from: {
            location: new leaflet.LatLng(fromLat, 2.0),
            extraName: fromName,
            file: { path: 'a.md', basename: 'a' },
        } as any,
        to: {
            location: new leaflet.LatLng(toLat, 3.0),
            extraName: toName,
            file: { path: 'b.md', basename: 'b' },
        } as any,
    };
}

const mockSettings = {
    routingGraphHopperApiKey: 'test-key',
} as PluginSettings;

const mockRoutingResult = {
    distanceMeters: 1000,
    timeMinutes: 12,
    totalAscentMeters: 0,
    totalDescentMeters: 0,
    path: {
        type: 'LineString',
        coordinates: [
            [0, 0],
            [1, 1],
        ],
    },
    profileUsed: 'foot',
};

describe('fetchSegmentsSequentially', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Use fake timers to avoid actual 200ms waits between segments
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('1. empty segments → empty fetched and skipped', async () => {
        const result = await fetchSegmentsSequentially([], mockSettings);
        expect(result.fetched).toHaveLength(0);
        expect(result.skipped).toHaveLength(0);
        expect(mockCalcRoute).not.toHaveBeenCalled();
    });

    it('2. single success → 1 fetched, 0 skipped', async () => {
        mockCalcRoute.mockResolvedValueOnce(mockRoutingResult as any);
        const promise = fetchSegmentsSequentially(
            [makeSegment('A', 'B')],
            mockSettings,
        );
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched).toHaveLength(1);
        expect(result.fetched[0].properties.from).toBe('A');
        expect(result.fetched[0].properties.to).toBe('B');
        expect(result.fetched[0].properties.profile).toBe('foot');
        expect(result.fetched[0].properties.distanceMeters).toBe(1000);
        expect(result.fetched[0].properties.timeMinutes).toBe(12);
        expect(result.skipped).toHaveLength(0);
    });

    it('3. 429 on second call → 1 fetched, 2 skipped with rate-limit reason', async () => {
        mockCalcRoute
            .mockResolvedValueOnce(mockRoutingResult as any)
            .mockRejectedValueOnce(new Error('429 rate limit'));
        const segments = [
            makeSegment('A', 'B'),
            makeSegment('B', 'C'),
            makeSegment('C', 'D'),
        ];
        const promise = fetchSegmentsSequentially(segments, mockSettings);
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched).toHaveLength(1);
        expect(result.skipped).toHaveLength(2);
        expect(result.skipped[0].reason).toBe('rate-limit');
        expect(result.skipped[1].reason).toBe('rate-limit');
        // The failing segment (B→C) and the remaining segment (C→D) should both
        // be reported as rate-limited
        expect(result.skipped[0].segment.from).toBe('B');
        expect(result.skipped[0].segment.to).toBe('C');
        expect(result.skipped[1].segment.from).toBe('C');
        expect(result.skipped[1].segment.to).toBe('D');
    });

    it('4. api-error (non-429) on middle segment → skip that segment, continue', async () => {
        mockCalcRoute
            .mockResolvedValueOnce(mockRoutingResult as any)
            .mockRejectedValueOnce(new Error('network error'))
            .mockResolvedValueOnce(mockRoutingResult as any);
        const segments = [
            makeSegment('A', 'B'),
            makeSegment('B', 'C'),
            makeSegment('C', 'D'),
        ];
        const promise = fetchSegmentsSequentially(segments, mockSettings);
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched).toHaveLength(2);
        expect(result.skipped).toHaveLength(1);
        expect(result.skipped[0].reason).toBe('api-error');
        expect(result.skipped[0].segment.from).toBe('B');
        expect(result.skipped[0].segment.to).toBe('C');
        // The third segment was successfully processed after the error
        expect(result.fetched[1].properties.from).toBe('C');
        expect(result.fetched[1].properties.to).toBe('D');
    });

    it('5. abort before start → all skipped as aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        const segments = [makeSegment('A', 'B'), makeSegment('B', 'C')];
        const result = await fetchSegmentsSequentially(
            segments,
            mockSettings,
            controller.signal,
        );
        expect(result.fetched).toHaveLength(0);
        expect(result.skipped).toHaveLength(2);
        expect(result.skipped[0].reason).toBe('aborted');
        expect(result.skipped[1].reason).toBe('aborted');
        expect(mockCalcRoute).not.toHaveBeenCalled();
    });

    it('6. fetchedAt is ISO-8601 datetime string', async () => {
        mockCalcRoute.mockResolvedValueOnce(mockRoutingResult as any);
        const promise = fetchSegmentsSequentially(
            [makeSegment('A', 'B')],
            mockSettings,
        );
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched[0].properties.fetchedAt).toMatch(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
        );
        // Validate it parses as a real date
        expect(
            Number.isNaN(
                new Date(result.fetched[0].properties.fetchedAt).getTime(),
            ),
        ).toBe(false);
    });

    it('7. calcRoute called with hardcoded profile foot and graphhopper provider', async () => {
        mockCalcRoute.mockResolvedValueOnce(mockRoutingResult as any);
        const segment = makeSegment('A', 'B');
        const promise = fetchSegmentsSequentially([segment], mockSettings);
        await vi.runAllTimersAsync();
        await promise;
        expect(mockCalcRoute).toHaveBeenCalledTimes(1);
        expect(mockCalcRoute).toHaveBeenCalledWith(
            segment.from.location,
            segment.to.location,
            'graphhopper',
            { profile: 'foot' },
            mockSettings,
        );
    });

    it('8. userModified is false on freshly fetched features', async () => {
        mockCalcRoute
            .mockResolvedValueOnce(mockRoutingResult as any)
            .mockResolvedValueOnce(mockRoutingResult as any);
        const promise = fetchSegmentsSequentially(
            [makeSegment('A', 'B'), makeSegment('B', 'C')],
            mockSettings,
        );
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched).toHaveLength(2);
        expect(result.fetched[0].properties.userModified).toBe(false);
        expect(result.fetched[1].properties.userModified).toBe(false);
    });

    it('9. feature has type Feature and geometry from routing result', async () => {
        mockCalcRoute.mockResolvedValueOnce(mockRoutingResult as any);
        const promise = fetchSegmentsSequentially(
            [makeSegment('A', 'B')],
            mockSettings,
        );
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched[0].type).toBe('Feature');
        expect(result.fetched[0].geometry).toEqual(mockRoutingResult.path);
    });

    it('10. 429 on first call → 0 fetched, all segments skipped as rate-limit', async () => {
        mockCalcRoute.mockRejectedValueOnce(
            new Error('HTTP 429 Too Many Requests'),
        );
        const segments = [
            makeSegment('A', 'B'),
            makeSegment('B', 'C'),
            makeSegment('C', 'D'),
        ];
        const promise = fetchSegmentsSequentially(segments, mockSettings);
        await vi.runAllTimersAsync();
        const result = await promise;
        expect(result.fetched).toHaveLength(0);
        expect(result.skipped).toHaveLength(3);
        expect(result.skipped.every((s) => s.reason === 'rate-limit')).toBe(
            true,
        );
        // Only one call was made — the rest were skipped without invoking calcRoute
        expect(mockCalcRoute).toHaveBeenCalledTimes(1);
    });

    it('11. calcRoute called sequentially, not in parallel', async () => {
        // Track call order: each call must complete before the next begins
        const callOrder: number[] = [];
        let activeCalls = 0;
        let maxConcurrent = 0;
        mockCalcRoute.mockImplementation(async () => {
            activeCalls++;
            maxConcurrent = Math.max(maxConcurrent, activeCalls);
            callOrder.push(activeCalls);
            // Yield to event loop without using setTimeout (fake timers would block)
            await Promise.resolve();
            activeCalls--;
            return mockRoutingResult as any;
        });
        const segments = [
            makeSegment('A', 'B'),
            makeSegment('B', 'C'),
            makeSegment('C', 'D'),
        ];
        const promise = fetchSegmentsSequentially(segments, mockSettings);
        await vi.runAllTimersAsync();
        await promise;
        expect(mockCalcRoute).toHaveBeenCalledTimes(3);
        // Never more than one calcRoute in flight at a time
        expect(maxConcurrent).toBe(1);
        expect(callOrder).toEqual([1, 1, 1]);
    });

    it('12. abort mid-batch → partial fetched, remaining skipped as aborted', async () => {
        const controller = new AbortController();
        // First call succeeds, then abort before the second
        mockCalcRoute.mockImplementationOnce(async () => {
            return mockRoutingResult as any;
        });
        mockCalcRoute.mockImplementationOnce(async () => {
            controller.abort();
            return mockRoutingResult as any;
        });
        const segments = [
            makeSegment('A', 'B'),
            makeSegment('B', 'C'),
            makeSegment('C', 'D'),
        ];
        const promise = fetchSegmentsSequentially(
            segments,
            mockSettings,
            controller.signal,
        );
        await vi.runAllTimersAsync();
        const result = await promise;
        // First two succeeded (abort fires inside the second mock); third
        // segment sees the aborted signal and is skipped
        expect(result.fetched).toHaveLength(2);
        expect(result.skipped).toHaveLength(1);
        expect(result.skipped[0].reason).toBe('aborted');
        expect(result.skipped[0].segment.from).toBe('C');
        expect(result.skipped[0].segment.to).toBe('D');
    });
});

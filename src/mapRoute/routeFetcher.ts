import type { PluginSettings } from 'src/settings';
import type {
    ResolvedSegment,
    SidecarFeature,
    FetchResult,
    BracketName,
} from 'src/mapRoute/types';
import { calcRoute } from 'src/routing';
import type { LineString } from 'geojson';

/**
 * Fetch walking routes for each segment sequentially from GraphHopper.
 * - Hardcoded profile: 'foot' (v1, per D6)
 * - 200ms inter-request delay to respect rate limits
 * - On HTTP 429: stops batch, returns partial results (no retry)
 * - On other errors: skips segment, continues
 * - Supports AbortSignal for graceful cancellation
 */
export async function fetchSegmentsSequentially(
    segments: ResolvedSegment[],
    settings: PluginSettings,
    signal?: AbortSignal,
): Promise<FetchResult> {
    const fetched: SidecarFeature[] = [];
    const skipped: FetchResult['skipped'] = [];

    const nameOf = (m: ResolvedSegment['from']): string =>
        (m.extraName?.trim() || m.file.basename).trim();

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];

        // Check abort signal before each call
        if (signal?.aborted) {
            for (let j = i; j < segments.length; j++) {
                skipped.push({
                    segment: {
                        from: nameOf(segments[j].from) as BracketName,
                        to: nameOf(segments[j].to) as BracketName,
                    },
                    reason: 'aborted',
                });
            }
            break;
        }

        try {
            const result = await calcRoute(
                seg.from.location,
                seg.to.location,
                'graphhopper',
                { profile: 'foot' },
                settings,
            );

            const fromName = nameOf(seg.from);
            const toName = nameOf(seg.to);

            const feature: SidecarFeature = {
                type: 'Feature',
                properties: {
                    from: fromName,
                    to: toName,
                    profile: 'foot',
                    distanceMeters: result.distanceMeters,
                    timeMinutes: result.timeMinutes,
                    fetchedAt: new Date().toISOString(),
                    userModified: false,
                },
                geometry: result.path as unknown as LineString,
            };
            fetched.push(feature);

            // 200ms delay between successful requests (not after the last)
            if (i < segments.length - 1) {
                await new Promise<void>((resolve) => setTimeout(resolve, 200));
            }
        } catch (error: unknown) {
            const errorStr = String(error);
            const is429 =
                errorStr.includes('429') ||
                (typeof error === 'object' &&
                    error !== null &&
                    'status' in error &&
                    (error as { status?: number }).status === 429);

            const fromName = nameOf(seg.from);
            const toName = nameOf(seg.to);

            if (is429) {
                // Rate-limited: mark current + remaining as rate-limit; no retry
                skipped.push({
                    segment: {
                        from: fromName as BracketName,
                        to: toName as BracketName,
                    },
                    reason: 'rate-limit',
                });
                for (let j = i + 1; j < segments.length; j++) {
                    skipped.push({
                        segment: {
                            from: nameOf(segments[j].from) as BracketName,
                            to: nameOf(segments[j].to) as BracketName,
                        },
                        reason: 'rate-limit',
                    });
                }
                break;
            } else {
                // Other error: skip this segment, continue with the next
                skipped.push({
                    segment: {
                        from: fromName as BracketName,
                        to: toName as BracketName,
                    },
                    reason: 'api-error',
                });
            }
        }
    }

    return { fetched, skipped };
}

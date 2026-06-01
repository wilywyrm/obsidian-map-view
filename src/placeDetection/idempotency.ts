import { INLINE_LOCATION_WITH_OPTIONAL_QUESTION } from '../regex';
import type { Span, DetectedPlace } from './types';

/**
 * Finds all already-annotated location spans in the note content.
 * Uses INLINE_LOCATION_WITH_OPTIONAL_QUESTION regex to match [Name](geo:lat,lng) patterns,
 * including optional trailing ❓ marker.
 *
 * @param content - The note content to search
 * @returns Array of Span objects representing annotated locations, sorted by start position
 */
export function findAlreadyAnnotatedSpans(content: string): Span[] {
    const spans: Span[] = [];
    const regex = new RegExp(
        INLINE_LOCATION_WITH_OPTIONAL_QUESTION.source,
        'gu',
    );

    for (const match of content.matchAll(regex)) {
        const start = match.index!;
        const end = start + match[0].length;
        spans.push({ start, end });
    }

    // Sort by start position
    spans.sort((a, b) => a.start - b.start);
    return spans;
}

/**
 * Filters detected places to remove those that overlap with already-annotated spans.
 * A place overlaps with an annotated span if:
 * place.span.start < zone.end && place.span.end > zone.start
 *
 * @param places - Array of detected places to filter
 * @param annotatedSpans - Array of already-annotated spans to check against
 * @returns Filtered array containing only places with no overlap
 */
export function filterUnannotated(
    places: DetectedPlace[],
    annotatedSpans: Span[],
): DetectedPlace[] {
    return places.filter((place) => {
        // Check if this place overlaps with any annotated span
        const hasOverlap = annotatedSpans.some(
            (zone) =>
                place.span.start < zone.end && place.span.end > zone.start,
        );
        // Keep only if no overlap
        return !hasOverlap;
    });
}

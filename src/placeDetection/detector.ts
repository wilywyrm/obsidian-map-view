import type { DetectedPlace, DetectionRunOptions } from './types';
import { computeExclusionZones } from './exclusionZones';
import { detectStructural } from './structuralDetector';
import { detectByCompromise } from './nlpDetector';

/**
 * Source priority for dedup tie-breaking when two overlapping candidates
 * have identical confidence. Higher number wins.
 */
const SOURCE_PRIORITY: Record<string, number> = {
    manualLink: 6,
    markdownLink: 5,
    visitProse: 4,
    bold: 3,
    list: 2,
    compromise: 1,
};

/**
 * Collapse overlapping candidates. Input is sorted by span.start; we iterate
 * once and, when a candidate overlaps the previously-kept one, retain the
 * higher-confidence entry (source priority breaks ties).
 */
function dedup(candidates: DetectedPlace[]): DetectedPlace[] {
    const sorted = [...candidates].sort((a, b) => a.span.start - b.span.start);
    const result: DetectedPlace[] = [];
    for (const c of sorted) {
        const prev = result[result.length - 1];
        if (prev && c.span.start < prev.span.end) {
            const prevP = SOURCE_PRIORITY[prev.source] ?? 0;
            const cP = SOURCE_PRIORITY[c.source] ?? 0;
            if (
                c.confidence > prev.confidence ||
                (c.confidence === prev.confidence && cP > prevP)
            ) {
                result[result.length - 1] = c;
            }
        } else {
            result.push(c);
        }
    }
    return result;
}

/**
 * Detect place candidates in a note's content by running structural and NLP
 * detectors, deduplicating their results by span overlap, and returning a
 * sorted list. Pure CPU — no I/O, no caching across calls.
 *
 * Oversized notes (content.length > maxNoteChars) return [].
 * Cancellation is checked after every expensive step; on cancellation we
 * return whatever has been accumulated so far rather than discarding it.
 */
export function detectPlaces(options: DetectionRunOptions): DetectedPlace[] {
    if (options.content.length > options.maxNoteChars) return [];

    const accumulated: DetectedPlace[] = [];
    const finalize = () =>
        dedup(accumulated).sort((a, b) => a.span.start - b.span.start);

    const zones = computeExclusionZones(options.content);
    if (options.cancellationToken.cancelled) return finalize();

    const { places: structuralPlaces, emphasisSpans } = detectStructural(
        options.content,
        zones,
    );
    accumulated.push(...structuralPlaces);
    if (options.cancellationToken.cancelled) return finalize();

    const nlp = detectByCompromise(
        options.content,
        zones,
        structuralPlaces.map((p) => p.span),
        emphasisSpans,
    );
    accumulated.push(...nlp);
    if (options.cancellationToken.cancelled) return finalize();

    return finalize();
}

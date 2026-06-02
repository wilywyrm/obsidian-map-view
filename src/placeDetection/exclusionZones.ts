import type { Span } from './types';
import {
    FRONTMATTER_BLOCK_PATTERN,
    WIKILINK_PATTERN,
    INLINE_CODE_PATTERN,
    FENCED_CODE_BLOCK_PATTERN,
    URL_PATTERN,
    INLINE_LOCATION_WITH_OPTIONAL_QUESTION,
    HEADING_PATTERN,
} from '../regex';

/**
 * Computes character spans in note content that should be excluded from place detection.
 * Scans for: frontmatter, wikilinks, inline code, fenced code blocks, URLs, and already-annotated links.
 * Merges overlapping spans and returns sorted array.
 */
export function computeExclusionZones(content: string): Span[] {
    const spans: Span[] = [];

    // Patterns to scan for exclusion
    const patterns = [
        FRONTMATTER_BLOCK_PATTERN,
        WIKILINK_PATTERN,
        INLINE_CODE_PATTERN,
        FENCED_CODE_BLOCK_PATTERN,
        URL_PATTERN,
        INLINE_LOCATION_WITH_OPTIONAL_QUESTION,
        HEADING_PATTERN,
    ];

    // Collect all matches from all patterns
    for (const pattern of patterns) {
        // Reset lastIndex for global regexes (matchAll auto-resets, but be explicit)
        pattern.lastIndex = 0;
        const matches = content.matchAll(pattern);
        for (const match of matches) {
            if (match.index !== undefined) {
                spans.push({
                    start: match.index,
                    end: match.index + match[0].length,
                });
            }
        }
    }

    // Sort by start position
    spans.sort((a, b) => a.start - b.start);

    // Merge overlapping spans
    const merged: Span[] = [];
    for (const span of spans) {
        if (merged.length === 0) {
            merged.push(span);
        } else {
            const last = merged[merged.length - 1];
            if (span.start <= last.end) {
                // Overlapping or adjacent: merge
                last.end = Math.max(last.end, span.end);
            } else {
                // Non-overlapping: add as new span
                merged.push(span);
            }
        }
    }

    return merged;
}

/**
 * Returns true if the given span overlaps with any exclusion zone.
 * Overlap is defined as: span.start < zone.end && span.end > zone.start
 */
export function isInExclusionZone(span: Span, zones: Span[]): boolean {
    for (const zone of zones) {
        if (span.start < zone.end && span.end > zone.start) {
            return true;
        }
    }
    return false;
}

/**
 * Filters candidates to only those with zero overlap with any exclusion zone.
 * Returns a new array; does not mutate input.
 */
export function subtractZones(candidates: Span[], zones: Span[]): Span[] {
    return candidates.filter(
        (candidate) => !isInExclusionZone(candidate, zones),
    );
}

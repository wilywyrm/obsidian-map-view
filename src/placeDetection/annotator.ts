// Pure annotation builder: composes [name, address](geo:lat,lng) links and applies
// them to note content using end-to-start splicing so earlier offsets never shift.

import { formatAddress } from './addressFormatter';
import type {
    AnnotationCandidate,
    DetectedPlace,
    GeocodeResult,
    UncertaintyReason,
} from './types';

/**
 * Build a single annotation string for a detected place.
 *
 * Format rules:
 *  - If formatted address is empty → label = name.
 *  - If name contains a comma → label = `${name} — ${address}` (em-dash separator).
 *  - Otherwise → label = `${name}, ${address}`.
 *
 * The link is wrapped as `[label](geo:lat,lng)`; an uncertain match gets ` ❓` appended.
 */
export function buildAnnotation(
    place: DetectedPlace,
    result: GeocodeResult,
    uncertainty: UncertaintyReason,
): string {
    const address = formatAddress(result.address);
    const name = place.name.trim();

    let label: string;
    if (!address) {
        label = name;
    } else if (name.includes(',')) {
        label = `${name} — ${address}`;
    } else {
        label = `${name}, ${address}`;
    }

    const link = `[${label}](geo:${result.lat},${result.lng})`;
    return uncertainty !== null ? `${link} ❓` : link;
}

/**
 * Apply annotation candidates to note content without offset drift.
 *
 * Steps:
 *  1. Drop candidates that lack a geocode or carry a skipReason.
 *  2. Deduplicate by lowercase name, keeping only the first occurrence by span.start.
 *  3. Splice in annotations from end → start so earlier spans remain valid.
 *
 * Pure: returns a new string; input candidates array is not mutated.
 */
export function applyAnnotations(
    content: string,
    candidates: AnnotationCandidate[],
): string {
    const annotatedNames = new Set<string>();
    const toAnnotate = candidates
        .filter((c) => c.geocode !== null && !c.skipReason)
        .slice()
        .sort((a, b) => a.place.span.start - b.place.span.start)
        .filter((c) => {
            const key = c.place.name.toLowerCase();
            if (annotatedNames.has(key)) return false;
            annotatedNames.add(key);
            return true;
        })
        .sort((a, b) => b.place.span.start - a.place.span.start);

    let out = content;
    for (const candidate of toAnnotate) {
        // geocode is guaranteed non-null by the filter above.
        const annotation = buildAnnotation(
            candidate.place,
            candidate.geocode as GeocodeResult,
            candidate.uncertainty,
        );
        const { start, end } = candidate.place.span;
        out = out.slice(0, start) + annotation + out.slice(end);
    }
    return out;
}

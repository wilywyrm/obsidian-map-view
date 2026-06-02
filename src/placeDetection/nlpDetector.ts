import nlp from 'compromise';
import type { Span, DetectedPlace } from './types';
import { subtractZones } from './exclusionZones';

// Common stopwords that should never qualify as a place name on their own.
const STOPWORDS: ReadonlySet<string> = new Set(
    (
        'the a an i we he she they it you me my our your their this that these ' +
        'those and or but of in on at to from by for with as is are was were ' +
        'be been being'
    ).split(' '),
);

// Capitalized non-place words that compromise may surface as proper nouns.
const NON_PLACE_CAPITALIZED: ReadonlySet<string> = new Set(
    (
        'Day Monday Tuesday Wednesday Thursday Friday Saturday Sunday ' +
        'January February March April May June July August September ' +
        'October November December Mr Ms Mrs Dr Prof'
    ).split(' '),
);

const MIN_NAME_LENGTH = 3;
const MAX_NAME_LENGTH = 80;

type CompromiseTerm = {
    text?: string;
    offset?: { start?: number; length?: number };
};
type CompromiseMatch = { terms?: CompromiseTerm[] };

/**
 * Replace zones with spaces of equal byte-length so compromise offsets
 * still line up with positions in the original content.
 */
function maskContent(content: string, zones: readonly Span[]): string {
    if (zones.length === 0) return content;
    const chars = content.split('');
    for (const zone of zones) {
        const end = Math.min(zone.end, chars.length);
        for (let i = Math.max(0, zone.start); i < end; i++) chars[i] = ' ';
    }
    return chars.join('');
}

/**
 * Build a clean span+name pair from a compromise match by anchoring on the
 * first and last terms so trailing punctuation is excluded.
 */
function extractSpan(
    match: CompromiseMatch,
    content: string,
): { name: string; span: Span } | null {
    const terms = match.terms ?? [];
    const first = terms[0]?.offset;
    const last = terms[terms.length - 1]?.offset;
    if (!first || !last) return null;
    const start = first.start;
    const lastStart = last.start;
    const lastLen = last.length;
    if (
        typeof start !== 'number' ||
        typeof lastStart !== 'number' ||
        typeof lastLen !== 'number'
    )
        return null;
    const end = lastStart + lastLen;
    if (end <= start || end > content.length) return null;
    const name = content.slice(start, end).trim();
    if (!name) return null;
    return { name, span: { start, end: start + name.length } };
}

function isAcceptableName(name: string): boolean {
    if (name.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH)
        return false;
    if (STOPWORDS.has(name.toLowerCase())) return false;
    for (const token of name.split(/\s+/))
        if (NON_PLACE_CAPITALIZED.has(token)) return false;
    return true;
}

const spansOverlap = (a: Span, b: Span): boolean =>
    a.start < b.end && a.end > b.start;

/**
 * Detect place names from prose using two compromise.js passes:
 *   Pass A — `.places()` lexicon (confidence 0.7)
 *   Pass B — `#ProperNoun+` minus people/orgs/holidays (confidence 0.4)
 * Pass A wins when spans overlap. Zones and structural spans are masked
 * with spaces so offsets returned by compromise align with `content`.
 * Candidates overlapping emphasisSpans receive a +0.3 confidence boost (capped at 1.0).
 */
export function detectByCompromise(
    content: string,
    zones: Span[],
    structuralSpans: Span[],
    emphasisSpans: Span[] = [],
): DetectedPlace[] {
    const allZones = [...zones, ...structuralSpans];
    const masked = maskContent(content, allZones);

    const collect = (
        matches: CompromiseMatch[],
        confidence: number,
    ): DetectedPlace[] => {
        const out: DetectedPlace[] = [];
        for (const m of matches) {
            const extracted = extractSpan(m, content);
            if (!extracted || !isAcceptableName(extracted.name)) continue;
            out.push({
                name: extracted.name,
                span: extracted.span,
                source: 'compromise',
                confidence,
            });
        }
        return out;
    };

    const doc = nlp(masked);
    const passA = collect(
        doc.places().json({ offset: true }) as CompromiseMatch[],
        0.7,
    );
    const passB = collect(
        doc
            .match('#ProperNoun+')
            .not('#Person')
            .not('#Organization')
            .not('#Holiday')
            .json({ offset: true }) as CompromiseMatch[],
        0.4,
    );

    // Dedup: Pass A wins on overlap with Pass B.
    const merged: DetectedPlace[] = [...passA];
    for (const candidate of passB) {
        if (
            !merged.some((existing) =>
                spansOverlap(existing.span, candidate.span),
            )
        )
            merged.push(candidate);
    }

    // Boost confidence for candidates overlapping emphasis spans.
    for (const candidate of merged) {
        for (const emphSpan of emphasisSpans) {
            if (spansOverlap(candidate.span, emphSpan)) {
                candidate.confidence = Math.min(
                    1.0,
                    candidate.confidence + 0.3,
                );
                break; // Only boost once per candidate
            }
        }
    }

    // Defensive zone subtraction (masked spaces shouldn't yield hits anyway).
    const allowed = new Set(
        subtractZones(
            merged.map((p) => p.span),
            allZones,
        ).map((s) => `${s.start}:${s.end}`),
    );
    return merged.filter((p) => allowed.has(`${p.span.start}:${p.span.end}`));
}

import type {
    Span,
    DetectedPlace,
    DetectionSource,
    StructuralDetectionResult,
} from './types';
import { subtractZones } from './exclusionZones';
// prettier-ignore
import { MANUAL_GEOCODE_PLACEHOLDER_PATTERN, MARKDOWN_LINK_PATTERN, BOLD_PATTERN, LIST_ITEM_PATTERN, VISIT_PROSE_PATTERN } from '../regex';

// prettier-ignore
const STOPWORDS = new Set([
    'the', 'a', 'an', 'i', 'we', 'you', 'they',
    'here', 'there', 'today', 'tomorrow', 'yesterday', 'morning', 'evening',
]);

const SOURCE_PRIORITY: Record<DetectionSource, number> = {
    manualLink: 3,
    visitProse: 2,
    compromise: 1,
};

const LAT_LNG_RE = /^\s*[+-]?\d*\.?\d+\s*,\s*[+-]?\d*\.?\d+/;

const overlaps = (a: Span, b: Span): boolean =>
    a.start < b.end && a.end > b.start;

function detectManualLinks(content: string): DetectedPlace[] {
    const out: DetectedPlace[] = [];
    for (const m of content.matchAll(MANUAL_GEOCODE_PLACEHOLDER_PATTERN)) {
        if (m.index === undefined) continue;
        const name = m.groups?.name ?? '';
        const value = m.groups?.value ?? '';
        if (LAT_LNG_RE.test(value)) continue;
        const span: Span = { start: m.index, end: m.index + m[0].length };
        let query = name;
        let useCascade = true;
        let countrycodes: string | undefined;
        let viewbox: [number, number, number, number] | undefined;
        if (value.startsWith('?')) {
            const params = new URLSearchParams(value.slice(1));
            query = params.get('q') ?? name;
            useCascade = !params.has('nocascade');
            countrycodes = params.get('cc') ?? undefined;
            const vbStr = params.get('vb');
            if (vbStr) {
                const parts = vbStr.split(',').map(Number);
                if (parts.length === 4 && parts.every((n) => !Number.isNaN(n)))
                    viewbox = [parts[0], parts[1], parts[2], parts[3]];
            }
        } else if (value !== '') {
            query = value;
        }
        out.push({
            name,
            span,
            source: 'manualLink',
            confidence: 1.0,
            query,
            useCascade,
            countrycodes,
            viewbox,
        });
    }
    return out;
}

// Emit emphasis spans for non-geo markdown links: the [text] portion only
// (NLP detector uses these to boost confidence of candidates landing inside).
function detectMarkdownLinkSpans(content: string): Span[] {
    const out: Span[] = [];
    for (const m of content.matchAll(MARKDOWN_LINK_PATTERN)) {
        if (m.index === undefined) continue;
        const url = m[2] ?? '';
        if (url.startsWith('geo:')) continue;
        const rawName = m[1] ?? '';
        if (!rawName.trim()) continue;
        // Cover the inner text between the brackets (skip leading `[`).
        out.push({
            start: m.index + 1,
            end: m.index + 1 + rawName.length,
        });
    }
    return out;
}

// Emit emphasis spans for bold runs (**...** or __...__): inner text only.
function detectBoldSpans(content: string): Span[] {
    const out: Span[] = [];
    for (const m of content.matchAll(BOLD_PATTERN)) {
        if (m.index === undefined) continue;
        const rawText = m[1] ?? m[2] ?? '';
        if (!rawText.trim()) continue;
        // Skip the 2-char opener (`**` or `__`); end before the closer.
        out.push({
            start: m.index + 2,
            end: m.index + 2 + rawText.length,
        });
    }
    return out;
}

// Emit emphasis spans for list items: the item text after the bullet marker.
function detectListItemSpans(content: string): Span[] {
    const out: Span[] = [];
    for (const m of content.matchAll(LIST_ITEM_PATTERN)) {
        if (m.index === undefined) continue;
        const text = m[2] ?? '';
        if (!text) continue;
        // `(.+)$` is greedy to EOL, so m[2] aligns with the line's tail.
        const start = m.index + (m[0].length - text.length);
        out.push({ start, end: m.index + m[0].length });
    }
    return out;
}

function detectVisitProse(content: string): DetectedPlace[] {
    const out: DetectedPlace[] = [];
    for (const m of content.matchAll(VISIT_PROSE_PATTERN)) {
        if (m.index === undefined) continue;
        const placesStr = m.groups?.places ?? '';
        if (!placesStr) continue;
        const placesStart = m.index + (m[0].length - placesStr.length);
        const segments = placesStr
            .split(/\s*,\s*|\s+and\s+/)
            .map((s) => s.trim())
            .filter(Boolean);
        let searchFrom = 0;
        for (const name of segments) {
            const idx = placesStr.indexOf(name, searchFrom);
            if (idx < 0) continue;
            searchFrom = idx + name.length;
            out.push({
                name,
                span: {
                    start: placesStart + idx,
                    end: placesStart + idx + name.length,
                },
                source: 'visitProse',
                confidence: 0.7,
            });
        }
    }
    return out;
}

function compare(a: DetectedPlace, b: DetectedPlace): number {
    if (a.confidence !== b.confidence) return b.confidence - a.confidence;
    return SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
}

function dedupOverlapping(candidates: DetectedPlace[]): DetectedPlace[] {
    const sorted = [...candidates].sort((a, b) => a.span.start - b.span.start);
    const kept: DetectedPlace[] = [];
    for (const c of sorted) {
        let handled = false;
        for (let i = 0; i < kept.length; i++) {
            if (overlaps(c.span, kept[i].span)) {
                if (compare(c, kept[i]) < 0) kept[i] = c;
                handled = true;
                break;
            }
        }
        if (!handled) kept.push(c);
    }
    return kept;
}

export function detectStructural(
    content: string,
    zones: Span[],
): StructuralDetectionResult {
    // Steps 0 + 4: patterns that directly assert a place.
    const candidates: DetectedPlace[] = [
        ...detectManualLinks(content),
        ...detectVisitProse(content),
    ];
    // Steps 1-3: markup patterns that only signal "author emphasized this region".
    // Returned as-is — no dedup, no stopword filter, no zone subtraction. The NLP
    // detector consumes these to boost confidence of NER candidates within them.
    const emphasisSpans: Span[] = [
        ...detectMarkdownLinkSpans(content),
        ...detectBoldSpans(content),
        ...detectListItemSpans(content),
    ];
    const deduped = dedupOverlapping(candidates);
    const noStopwords = deduped.filter(
        (p) => !STOPWORDS.has(p.name.toLowerCase()),
    );
    const surviving = new Set(
        subtractZones(
            noStopwords.map((p) => p.span),
            zones,
        ),
    );
    const places = noStopwords.filter((p) => surviving.has(p.span));
    return { places, emphasisSpans };
}

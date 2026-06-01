import type { Span, DetectedPlace, DetectionSource } from './types';
import { subtractZones } from './exclusionZones';
// prettier-ignore
import { MANUAL_GEOCODE_PLACEHOLDER_PATTERN, MARKDOWN_LINK_PATTERN, BOLD_PATTERN, LIST_ITEM_PATTERN, VISIT_PROSE_PATTERN } from '../regex';

// prettier-ignore
const STOPWORDS = new Set([
    'the', 'a', 'an', 'i', 'we', 'you', 'they',
    'here', 'there', 'today', 'tomorrow', 'yesterday', 'morning', 'evening',
]);

const SOURCE_PRIORITY: Record<DetectionSource, number> = {
    manualLink: 5,
    markdownLink: 4,
    visitProse: 3,
    bold: 2,
    list: 1,
    compromise: 0,
};

const LAT_LNG_RE = /^\s*[+-]?\d*\.?\d+\s*,\s*[+-]?\d*\.?\d+/;
const PROPER_NOUN_PHRASE = /^[A-Z][a-zA-Z'-]*(?:\s+[A-Z][a-zA-Z'-]*)*\.?$/;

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

function detectMarkdownLinks(content: string): DetectedPlace[] {
    const out: DetectedPlace[] = [];
    for (const m of content.matchAll(MARKDOWN_LINK_PATTERN)) {
        if (m.index === undefined) continue;
        const url = m[2] ?? '';
        if (url.startsWith('geo:')) continue;
        const rawName = m[1] ?? '';
        const name = rawName.trim();
        if (!name) continue;
        // Span covers only [Name] portion so URL exclusion zone doesn't eat it.
        out.push({
            name,
            span: { start: m.index, end: m.index + 2 + rawName.length },
            source: 'markdownLink',
            confidence: 0.85,
        });
    }
    return out;
}

function detectBold(content: string): DetectedPlace[] {
    const out: DetectedPlace[] = [];
    for (const m of content.matchAll(BOLD_PATTERN)) {
        if (m.index === undefined) continue;
        const text = (m[1] ?? m[2] ?? '').trim();
        if (!text) continue;
        out.push({
            name: text,
            span: { start: m.index, end: m.index + m[0].length },
            source: 'bold',
            confidence: 0.65,
        });
    }
    return out;
}

function detectListItems(content: string): DetectedPlace[] {
    const out: DetectedPlace[] = [];
    for (const m of content.matchAll(LIST_ITEM_PATTERN)) {
        if (m.index === undefined) continue;
        const text = (m[2] ?? '').trim();
        if (!text || text.length > 80) continue;
        const body = text.replace(/\.$/, '');
        if (/[.!]/.test(body)) continue;
        if (!PROPER_NOUN_PHRASE.test(text)) continue;
        out.push({
            name: body,
            span: { start: m.index, end: m.index + m[0].length },
            source: 'list',
            confidence: 0.55,
        });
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
                confidence: 0.75,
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
): DetectedPlace[] {
    const all: DetectedPlace[] = [
        ...detectManualLinks(content),
        ...detectMarkdownLinks(content),
        ...detectBold(content),
        ...detectListItems(content),
        ...detectVisitProse(content),
    ];
    const deduped = dedupOverlapping(all);
    const noStopwords = deduped.filter(
        (p) => !STOPWORDS.has(p.name.toLowerCase()),
    );
    const surviving = new Set(
        subtractZones(
            noStopwords.map((p) => p.span),
            zones,
        ),
    );
    return noStopwords.filter((p) => surviving.has(p.span));
}

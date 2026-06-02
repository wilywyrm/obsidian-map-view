import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Module mocks (must precede source-under-test imports) ────────────────────
// We override the default tests/__mocks__/obsidian.ts only where commands.ts
// needs richer behaviour: Notice must expose a `messageEl` with DOM helpers so
// the folder command can build its "Stop" button UI, and `Vault.recurseChildren`
// is a static method that needs to be controllable per-test.

vi.mock('obsidian', async () => {
    const actual = await vi.importActual<any>('obsidian');
    // Persisted hook the folder tests use to swap recurseChildren per-test.
    const recurseHook: {
        fn: (parent: any, cb: (child: any) => void) => void;
    } = { fn: () => {} };
    // Obsidian extends HTMLElement with `empty`, `createSpan`, `createEl`
    // — polyfill the subset used by makeFolderCommand on the messageEl stub.
    function augment(el: HTMLElement): HTMLElement {
        const anyEl = el as any;
        anyEl.empty = function () {
            while (this.firstChild) this.removeChild(this.firstChild);
        };
        anyEl.createSpan = function (opts: { text?: string } = {}) {
            const span = document.createElement('span');
            if (opts.text) span.textContent = opts.text;
            augment(span);
            this.appendChild(span);
            return span;
        };
        anyEl.createEl = function (tag: string, opts: { text?: string } = {}) {
            const child = document.createElement(tag);
            if (opts.text) child.textContent = opts.text;
            augment(child);
            this.appendChild(child);
            return child;
        };
        return el;
    }
    class FakeNotice {
        public messageEl: HTMLElement;
        public message: string;
        public hidden = false;
        public hideCount = 0;
        constructor(message: string = '', _timeout?: number) {
            this.message = message;
            this.messageEl = augment(document.createElement('div'));
            this.messageEl.textContent = message;
        }
        setMessage(msg: string) {
            this.message = msg;
            this.messageEl.textContent = msg;
            return this;
        }
        hide() {
            this.hidden = true;
            this.hideCount += 1;
        }
    }
    class FakeVault {
        static recurseChildren(parent: any, cb: (child: any) => void) {
            recurseHook.fn(parent, cb);
        }
    }
    return {
        ...actual,
        Notice: FakeNotice,
        Vault: FakeVault,
        // `requestUrl` is consumed by the Photon dispatch path inside
        // geocoder.ts. The real Obsidian export is replaced here so no test
        // hits the wire; per-test behaviour is set via `mockedRequestUrl`.
        requestUrl: vi.fn(),
        // Expose the recurse hook so tests can patch behaviour per-it.
        __recurseHook: recurseHook,
    };
});

// Bypass the real `verifyOrAddFrontMatterForInline` (it inspects vault adapter
// internals); the place-detection callback only cares that it doesn't throw.
vi.mock('src/utils', async () => {
    const actual = await vi.importActual<any>('src/utils');
    return {
        ...actual,
        verifyOrAddFrontMatterForInline: vi.fn().mockResolvedValue(undefined),
    };
});

import { computeExclusionZones } from 'src/placeDetection/exclusionZones';
import { detectStructural } from 'src/placeDetection/structuralDetector';
import { detectByCompromise } from 'src/placeDetection/nlpDetector';
import { detectPlaces } from 'src/placeDetection/detector';
import {
    findAlreadyAnnotatedSpans,
    filterUnannotated,
} from 'src/placeDetection/idempotency';
import {
    buildAnnotation,
    applyAnnotations,
} from 'src/placeDetection/annotator';
import {
    makeActiveNoteCommand,
    makeFolderCommand,
} from 'src/placeDetection/commands';
import { resolveContext } from 'src/placeDetection/contextResolver';
import { GeocodeCache } from 'src/placeDetection/geocodeCache';
import { RateLimitQueue } from 'src/placeDetection/rateLimitQueue';
import { formatAddress } from 'src/placeDetection/addressFormatter';
import { scoreUncertainty } from 'src/placeDetection/uncertaintyScorer';
import { Geocoder } from 'src/placeDetection/geocoder';
import type {
    AnnotationCandidate,
    DetectedPlace,
    DetectionRunOptions,
    GeocodeResult,
    GeocodedAddress,
} from 'src/placeDetection/types';
import * as obsidianMock from 'obsidian';
import { requestUrl } from 'obsidian';

const recurseHook = (obsidianMock as any).__recurseHook as {
    fn: (parent: any, cb: (child: any) => void) => void;
};

const mockedRequestUrl = vi.mocked(requestUrl);

// Helper: build a fully-typed options object with sane defaults.
function buildOptions(
    content: string,
    overrides: Partial<DetectionRunOptions> = {},
): DetectionRunOptions {
    return {
        filePath: 'note.md',
        content,
        maxNoteChars: 100_000,
        cancellationToken: { cancelled: false },
        ...overrides,
    };
}

describe('computeExclusionZones', () => {
    it('excludes the frontmatter block', () => {
        const content =
            '---\ntitle: Trip\nlocation: 32.1,35.2\n---\n\nSome content.';
        const zones = computeExclusionZones(content);
        const fmEnd = content.indexOf('---\n', 4) + 4;
        const covers = zones.some((z) => z.start === 0 && z.end >= fmEnd);
        expect(covers).toBe(true);
    });

    it('excludes wikilinks', () => {
        const content = 'See [[My Note]] for details.';
        const zones = computeExclusionZones(content);
        const wikiStart = content.indexOf('[[');
        const wikiEnd = content.indexOf(']]') + 2;
        const covers = zones.some(
            (z) => z.start <= wikiStart && z.end >= wikiEnd,
        );
        expect(covers).toBe(true);
    });

    it('excludes inline code spans', () => {
        const content = 'Use `code here` carefully.';
        const zones = computeExclusionZones(content);
        const codeStart = content.indexOf('`');
        const codeEnd = content.lastIndexOf('`') + 1;
        const covers = zones.some(
            (z) => z.start <= codeStart && z.end >= codeEnd,
        );
        expect(covers).toBe(true);
    });

    it('excludes fenced code blocks', () => {
        const content = 'Before\n```\nfenced\n```\nAfter.';
        const zones = computeExclusionZones(content);
        const fenceStart = content.indexOf('```');
        const fenceEnd = content.lastIndexOf('```') + 3;
        const covers = zones.some(
            (z) => z.start <= fenceStart && z.end >= fenceEnd,
        );
        expect(covers).toBe(true);
    });

    it('excludes URLs', () => {
        const content = 'Visit https://example.com today.';
        const zones = computeExclusionZones(content);
        const urlStart = content.indexOf('https://');
        const covers = zones.some((z) => z.start === urlStart);
        expect(covers).toBe(true);
    });

    it('merges overlapping inline-code-and-URL zones into one combined span', () => {
        const content = '`https://example.com`';
        const zones = computeExclusionZones(content);
        expect(zones).toHaveLength(1);
        expect(zones[0].start).toBe(0);
        expect(zones[0].end).toBe(content.length);
    });
});

describe('detectStructural', () => {
    it('detects manual geo placeholder [Name](geo:) as manualLink', () => {
        const content = 'Trip: [Café](geo:) is next.';
        const { places } = detectStructural(content, []);
        const cafe = places.find((d) => d.name === 'Café');
        expect(cafe).toBeDefined();
        expect(cafe?.source).toBe('manualLink');
    });

    it('skips already-geocoded [Name](geo:lat,lng) links', () => {
        const content = 'See [Café](geo:32.1,35.2) here.';
        const { places } = detectStructural(content, []);
        expect(places).toHaveLength(0);
    });

    it('captures a markdown link inner text in emphasisSpans, not in places', () => {
        const content =
            '[New York](https://en.wikipedia.org/wiki/New_York) is huge.';
        const { places, emphasisSpans } = detectStructural(content, []);
        expect(places.find((d) => d.name === 'New York')).toBeUndefined();
        const start = content.indexOf('New York');
        const end = start + 'New York'.length;
        expect(
            emphasisSpans.some((s) => s.start === start && s.end === end),
        ).toBe(true);
    });

    it('captures bold inner text in emphasisSpans, not in places', () => {
        const content = 'We saw **Paris** last week.';
        const { places, emphasisSpans } = detectStructural(content, []);
        expect(places.find((d) => d.name === 'Paris')).toBeUndefined();
        const start = content.indexOf('Paris');
        const end = start + 'Paris'.length;
        expect(
            emphasisSpans.some((s) => s.start === start && s.end === end),
        ).toBe(true);
    });

    it('captures list-item text in emphasisSpans, not in places', () => {
        const content = '- Tokyo\n- Berlin\n';
        const { places, emphasisSpans } = detectStructural(content, []);
        expect(places.find((d) => d.name === 'Tokyo')).toBeUndefined();
        const tokyoStart = content.indexOf('Tokyo');
        const tokyoEnd = tokyoStart + 'Tokyo'.length;
        expect(
            emphasisSpans.some(
                (s) => s.start <= tokyoStart && s.end >= tokyoEnd,
            ),
        ).toBe(true);
    });

    it('detects a visit-prose phrase as visitProse', () => {
        const content = 'I visited Paris, Lyon today.';
        const { places } = detectStructural(content, []);
        const paris = places.find(
            (d) => d.name === 'Paris' && d.source === 'visitProse',
        );
        const lyon = places.find(
            (d) => d.name === 'Lyon' && d.source === 'visitProse',
        );
        expect(paris).toBeDefined();
        expect(lyon).toBeDefined();
    });

    it('filters stopwords (e.g. "Here", "There") from visit-prose places', () => {
        const content = 'I visited Here, There today.';
        const { places } = detectStructural(content, []);
        expect(places.find((p) => p.name === 'Here')).toBeUndefined();
        expect(places.find((p) => p.name === 'There')).toBeUndefined();
    });

    it('emphasisSpans capture bold outside wikilinks; places stay empty', () => {
        const content = '**Paris**\n[[**Tokyo**]]\n';
        const zones = computeExclusionZones(content);
        const { places, emphasisSpans } = detectStructural(content, zones);
        expect(places).toHaveLength(0);
        const parisStart = content.indexOf('Paris');
        const parisEnd = parisStart + 'Paris'.length;
        expect(
            emphasisSpans.some(
                (s) => s.start === parisStart && s.end === parisEnd,
            ),
        ).toBe(true);
    });
});

describe('detectByCompromise', () => {
    it('detects English places via .places() lexicon', () => {
        const content = 'I went to Paris last summer.';
        const places = detectByCompromise(content, [], []);
        const paris = places.find((p) => p.name === 'Paris');
        expect(paris).toBeDefined();
        expect(paris?.source).toBe('compromise');
    });

    it('detects romanized Japanese names via #ProperNoun+ (Shibuya, Asakusa)', () => {
        const content = 'I visited Shibuya and Asakusa last year.';
        const places = detectByCompromise(content, [], []);
        const shibuya = places.find((p) => p.name === 'Shibuya');
        const asakusa = places.find((p) => p.name === 'Asakusa');
        expect(shibuya).toBeDefined();
        expect(asakusa).toBeDefined();
    });

    it('filters person names (John, Mary)', () => {
        const content = 'John and Mary went home.';
        const places = detectByCompromise(content, [], []);
        expect(places.find((p) => p.name === 'John')).toBeUndefined();
        expect(places.find((p) => p.name === 'Mary')).toBeUndefined();
    });

    it('CJK input does not crash', () => {
        const places = detectByCompromise('東京から京都へ行きました。', [], []);
        expect(Array.isArray(places)).toBe(true);
        // CJK is a known v1 limitation; we only assert no exception.
    });

    it('masking preserves offsets (Shibuya found at correct position)', () => {
        const content = '[[skip this]] and Shibuya is great.';
        const zones = computeExclusionZones(content);
        const places = detectByCompromise(content, zones, []);
        const shibuya = places.find((p) => p.name === 'Shibuya');
        expect(shibuya).toBeDefined();
        expect(shibuya?.span.start).toBe(content.indexOf('Shibuya'));
    });
});

describe('detectPlaces (orchestrator)', () => {
    it('empty content → empty result', () => {
        const result = detectPlaces(buildOptions(''));
        expect(result).toEqual([]);
    });

    it('mixed structural + NLP content → union of detected names', () => {
        // [Paris](https://...) is structural (markdownLink); "Tokyo" alone is NLP.
        const content =
            'Travel: [Paris](https://example.com/paris). Also Tokyo is a great city.';
        const result = detectPlaces(buildOptions(content));
        const names = result.map((p) => p.name);
        expect(names).toContain('Paris');
        expect(names.some((n) => n.includes('Tokyo'))).toBe(true);
    });

    it('manualLink at a span masks NLP and survives as the sole entry', () => {
        const content = 'Visit [Berlin](geo:) next week.';
        const result = detectPlaces(buildOptions(content));
        const berlinEntries = result.filter((p) => p.name === 'Berlin');
        expect(berlinEntries.length).toBe(1);
        expect(berlinEntries[0].source).toBe('manualLink');
        expect(berlinEntries[0].confidence).toBe(1.0);
    });

    it('manualLink with URI override wins over any overlapping NLP candidate', () => {
        const content = '- [Madrid](geo:?q=Madrid+Spain)\n';
        const result = detectPlaces(buildOptions(content));
        const madrid = result.find((p) => p.name === 'Madrid');
        expect(madrid).toBeDefined();
        expect(madrid?.source).toBe('manualLink');
        expect(madrid?.confidence).toBe(1.0);
    });

    it('emphasisSpan from a list item boosts an overlapping compromise candidate', () => {
        const content = '- Amsterdam\n';
        const result = detectPlaces(buildOptions(content));
        const amsterdam = result.find((p) => p.name === 'Amsterdam');
        expect(amsterdam).toBeDefined();
        expect(amsterdam?.source).toBe('compromise');
        // Pass A (0.7) + emphasis-span boost (+0.3) → confidence ≥ 1.0.
        expect(amsterdam?.confidence).toBeGreaterThanOrEqual(1.0);
    });

    it('cancellation token check: returns array (possibly empty) quickly when cancelled before call', () => {
        const opt = buildOptions('Tokyo and Paris', {
            cancellationToken: { cancelled: true },
        });
        const result = detectPlaces(opt);
        // cancelled before any work: should return array (possibly empty)
        expect(Array.isArray(result)).toBe(true);
    });

    it('oversize note (content.length > maxNoteChars) → empty', () => {
        const content = 'Paris '.repeat(100); // 600 chars
        const opt = buildOptions(content, { maxNoteChars: 50 });
        const result = detectPlaces(opt);
        expect(result).toEqual([]);
    });

    it('span sort order is ascending by span.start', () => {
        const content =
            'First **Paris**, then **Tokyo**, then **Madrid** for dinner.';
        const result = detectPlaces(buildOptions(content));
        expect(result.length).toBeGreaterThanOrEqual(2);
        for (let i = 1; i < result.length; i++) {
            expect(result[i].span.start).toBeGreaterThanOrEqual(
                result[i - 1].span.start,
            );
        }
    });

    it('performance: 50 KB content processes in < 1000 ms', () => {
        // Build a ~50 KB note with structural cues sprinkled through it.
        const block =
            'On Monday we will visit Paris. Then Tokyo. Then **Madrid**. ' +
            '[Berlin](https://example.com/berlin) was great. Also Amsterdam.\n';
        const repeats = Math.ceil(50_000 / block.length);
        const content = block.repeat(repeats);
        expect(content.length).toBeGreaterThanOrEqual(50_000);

        const t0 = performance.now();
        const result = detectPlaces(buildOptions(content));
        const dt = performance.now() - t0;

        expect(Array.isArray(result)).toBe(true);
        expect(dt).toBeLessThan(1000);
    });
});

describe('findAlreadyAnnotatedSpans + filterUnannotated', () => {
    it('empty content → empty spans', () => {
        expect(findAlreadyAnnotatedSpans('')).toEqual([]);
    });

    it('annotated [Paris](geo:48.85,2.29) → 1 span', () => {
        const content = 'Visit [Paris](geo:48.85,2.29) tomorrow.';
        const spans = findAlreadyAnnotatedSpans(content);
        expect(spans).toHaveLength(1);
        // Span should cover the entire [Name](geo:...) pattern.
        const matched = content.slice(spans[0].start, spans[0].end);
        expect(matched).toContain('[Paris]');
        expect(matched).toContain('geo:48.85,2.29');
    });

    it('annotated with ❓ → span includes the ❓ marker', () => {
        const content = 'Maybe [Atlantis](geo:0,0) ❓ for the weekend.';
        const spans = findAlreadyAnnotatedSpans(content);
        expect(spans).toHaveLength(1);
        const matched = content.slice(spans[0].start, spans[0].end);
        expect(matched).toContain('❓');
    });

    it('multiple annotations → multiple spans, sorted by start', () => {
        const content =
            'Trip: [Paris](geo:48.85,2.29) then [Tokyo](geo:35.68,139.69) and [Rome](geo:41.9,12.5).';
        const spans = findAlreadyAnnotatedSpans(content);
        expect(spans.length).toBe(3);
        for (let i = 1; i < spans.length; i++) {
            expect(spans[i].start).toBeGreaterThan(spans[i - 1].start);
        }
    });

    it('filterUnannotated: removes candidates inside annotated spans, keeps outside ones', () => {
        const content = 'Visit [Paris](geo:48.85,2.29) and Tokyo next week.';
        const annotated = findAlreadyAnnotatedSpans(content);

        // Build two synthetic detected places: one inside the annotated span
        // (Paris at offset 6) and one outside it (Tokyo).
        const parisStart = content.indexOf('Paris');
        const tokyoStart = content.indexOf('Tokyo');
        const candidates: DetectedPlace[] = [
            {
                name: 'Paris',
                span: { start: parisStart, end: parisStart + 'Paris'.length },
                source: 'compromise',
                confidence: 0.5,
            },
            {
                name: 'Tokyo',
                span: { start: tokyoStart, end: tokyoStart + 'Tokyo'.length },
                source: 'compromise',
                confidence: 0.5,
            },
        ];

        const filtered = filterUnannotated(candidates, annotated);
        const filteredNames = filtered.map((p) => p.name);
        expect(filteredNames).not.toContain('Paris');
        expect(filteredNames).toContain('Tokyo');
    });

    it('round-trip: detect → annotate (simulated) → re-detect = 0 new', () => {
        const original = 'Visit Paris and Tokyo.';
        const first = detectPlaces(
            buildOptions(original, {
                filePath: 'x.md',
                maxNoteChars: 100_000,
                cancellationToken: { cancelled: false },
            }),
        );
        expect(first.length).toBeGreaterThan(0);

        const annotated =
            'Visit [Paris, France](geo:48.85,2.29) and [Tokyo, Japan](geo:35.68,139.69).';
        const spans = findAlreadyAnnotatedSpans(annotated);
        const second = detectPlaces(
            buildOptions(annotated, {
                filePath: 'x.md',
                maxNoteChars: 100_000,
                cancellationToken: { cancelled: false },
            }),
        );
        const remaining = filterUnannotated(second, spans);
        expect(remaining.length).toBe(0);
    });
});

describe('GeocodeCache', () => {
    const makeResult = (
        overrides: Partial<GeocodeResult> = {},
    ): GeocodeResult => ({
        query: 'Paris',
        lat: 48.85,
        lng: 2.29,
        spreadBboxAreaKm2: 0,
        address: { displayName: 'Paris, France' },
        provider: 'osm',
        ...overrides,
    });

    const makePlugin = () => ({
        manifest: { dir: '/tmp/test' },
        app: {
            vault: {
                adapter: {
                    read: vi.fn().mockRejectedValue(new Error('ENOENT')),
                    write: vi.fn().mockResolvedValue(undefined),
                    exists: vi.fn().mockResolvedValue(false),
                },
            },
        },
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('empty load when cache file does not exist (ENOENT)', async () => {
        const plugin = makePlugin();
        const cache = new GeocodeCache(plugin, 7);
        await cache.load();
        expect(cache.size()).toBe(0);
        expect(cache.get('paris')).toBeNull();
        // exists() returned false, so read() must never have been called.
        expect(plugin.app.vault.adapter.read).not.toHaveBeenCalled();
    });

    it('round-trips set + get', () => {
        const plugin = makePlugin();
        const cache = new GeocodeCache(plugin, 7);
        const r = makeResult();
        cache.set('Paris', r);
        expect(cache.get('Paris')).toEqual(r);
        expect(cache.size()).toBe(1);
    });

    it('expires entries past TTL (fake timers)', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));
        const plugin = makePlugin();
        const cache = new GeocodeCache(plugin, 1); // 1-day TTL
        cache.set('paris', makeResult());
        expect(cache.get('paris')).not.toBeNull();
        // Push the clock past the 1-day TTL.
        vi.setSystemTime(new Date('2024-01-02T00:00:01Z'));
        expect(cache.get('paris')).toBeNull();
        // Expired entries are evicted on access.
        expect(cache.size()).toBe(0);
    });

    it('normalizes keys (case + whitespace)', () => {
        const plugin = makePlugin();
        const cache = new GeocodeCache(plugin, 7);
        cache.set('  PARIS  ', makeResult());
        expect(cache.get('paris')).not.toBeNull();
        expect(cache.get('Paris')).not.toBeNull();
        expect(cache.get('  paris  ')).not.toBeNull();

        cache.set('Eiffel    Tower', makeResult({ query: 'Eiffel Tower' }));
        expect(cache.get('eiffel tower')).not.toBeNull();
        expect(cache.get('EIFFEL\tTOWER')).not.toBeNull();
    });

    it('debounces flush by ~2000ms (fake timers)', async () => {
        vi.useFakeTimers();
        const plugin = makePlugin();
        const cache = new GeocodeCache(plugin, 7);
        cache.set('paris', makeResult());
        expect(plugin.app.vault.adapter.write).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1500);
        // Still inside the debounce window.
        expect(plugin.app.vault.adapter.write).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(700); // total 2200ms
        // Debounced write should now have fired exactly once.
        expect(plugin.app.vault.adapter.write).toHaveBeenCalledTimes(1);
    });

    it('clear() empties cache and forces an immediate flush', async () => {
        vi.useFakeTimers();
        const plugin = makePlugin();
        const cache = new GeocodeCache(plugin, 7);
        cache.set('paris', makeResult());
        cache.set('berlin', makeResult({ query: 'Berlin' }));
        expect(cache.size()).toBe(2);

        // Drain the queued debounced flush first. ts-debounce's `cancel()`
        // (which clear() calls) rejects any queued promise — and since
        // GeocodeCache.set() discards that promise, the rejection would be
        // unhandled. Firing the debounce here lets the queue empty cleanly.
        await vi.advanceTimersByTimeAsync(2100);
        expect(plugin.app.vault.adapter.write).toHaveBeenCalledTimes(1);

        await cache.clear();

        expect(cache.size()).toBe(0);
        expect(cache.get('paris')).toBeNull();
        expect(cache.get('berlin')).toBeNull();
        // clear() bypasses the debounce and writes synchronously, so the
        // adapter sees a second invocation.
        expect(plugin.app.vault.adapter.write).toHaveBeenCalledTimes(2);
    });
});

describe('RateLimitQueue', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('preserves FIFO order with rate limiting (fake timers)', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));
        const order: string[] = [];
        const queue = new RateLimitQueue(1000);
        const p1 = queue.enqueue(async () => {
            order.push('A');
            return 'A';
        });
        const p2 = queue.enqueue(async () => {
            order.push('B');
            return 'B';
        });
        const p3 = queue.enqueue(async () => {
            order.push('C');
            return 'C';
        });

        // First task runs immediately (lastDispatchAt=0 → wait=0).
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(['A']);

        // Inside the 1-second post-A interval — B still queued.
        await vi.advanceTimersByTimeAsync(999);
        expect(order).toEqual(['A']);

        // Cross the boundary — B fires.
        await vi.advanceTimersByTimeAsync(1);
        expect(order).toEqual(['A', 'B']);

        await vi.advanceTimersByTimeAsync(1000);
        expect(order).toEqual(['A', 'B', 'C']);

        await expect(p1).resolves.toBe('A');
        await expect(p2).resolves.toBe('B');
        await expect(p3).resolves.toBe('C');
    });

    it('first enqueue runs without wait when lastDispatchAt is 0', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));
        const queue = new RateLimitQueue(1000);
        let ran = false;
        const p = queue.enqueue(async () => {
            ran = true;
            return 42;
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(ran).toBe(true);
        await expect(p).resolves.toBe(42);
    });

    it('propagates errors from queued tasks and the queue keeps running', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));
        const queue = new RateLimitQueue(1000);
        const p = queue.enqueue(async () => {
            throw new Error('boom');
        });
        // Attach the rejection assertion BEFORE advancing timers so the
        // microtask that rejects `p` already has a handler registered —
        // otherwise Node logs an unhandled-rejection warning.
        const rejection = expect(p).rejects.toThrow('boom');
        await vi.advanceTimersByTimeAsync(0);
        await rejection;

        // Subsequent tasks still proceed — error did not poison the queue.
        const p2 = queue.enqueue(async () => 'ok');
        await vi.advanceTimersByTimeAsync(1000);
        await expect(p2).resolves.toBe('ok');
    });

    it('clear() drops pending state', () => {
        const queue = new RateLimitQueue(1000);
        queue.enqueue(async () => 'A');
        queue.enqueue(async () => 'B');
        expect(queue.pending()).toBeGreaterThan(0);
        queue.clear();
        expect(queue.pending()).toBe(0);
    });

    it('pending() reflects in-flight task count accurately', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));
        const queue = new RateLimitQueue(1000);
        const p1 = queue.enqueue(async () => 'A');
        const p2 = queue.enqueue(async () => 'B');
        const p3 = queue.enqueue(async () => 'C');
        expect(queue.pending()).toBe(3);

        await vi.advanceTimersByTimeAsync(0);
        expect(queue.pending()).toBe(2);

        await vi.advanceTimersByTimeAsync(1000);
        expect(queue.pending()).toBe(1);

        await vi.advanceTimersByTimeAsync(1000);
        expect(queue.pending()).toBe(0);

        await Promise.all([p1, p2, p3]);
    });
});

describe('formatAddress', () => {
    it('formats with house number + street + city + country', () => {
        const addr: GeocodedAddress = {
            housenumber: '10',
            road: 'Rue du Centre',
            city: 'Paris',
            country: 'France',
        };
        expect(formatAddress(addr)).toBe('10 Rue du Centre, Paris, France');
    });

    it('city-only address', () => {
        const addr: GeocodedAddress = { city: 'Berlin' };
        expect(formatAddress(addr)).toBe('Berlin');
    });

    it('country-only address', () => {
        const addr: GeocodedAddress = { country: 'France' };
        expect(formatAddress(addr)).toBe('France');
    });

    it('falls back to displayName (first 3 comma components) when structured parts are absent', () => {
        const addr: GeocodedAddress = {
            displayName:
                'Eiffel Tower, 5 Avenue Anatole France, Paris, Île-de-France, France',
        };
        expect(formatAddress(addr)).toBe(
            'Eiffel Tower, 5 Avenue Anatole France, Paris',
        );
    });

    it('returns empty string when nothing is set', () => {
        expect(formatAddress({})).toBe('');
        expect(formatAddress({ displayName: '' })).toBe('');
    });

    it('road without house number renders without a leading space', () => {
        const addr: GeocodedAddress = {
            road: 'Champs-Élysées',
            city: 'Paris',
        };
        expect(formatAddress(addr)).toBe('Champs-Élysées, Paris');
    });
});

describe('scoreUncertainty', () => {
    const make = (overrides: Partial<GeocodeResult> = {}): GeocodeResult => ({
        query: 'Paris',
        lat: 48.85,
        lng: 2.29,
        spreadBboxAreaKm2: 0,
        address: {},
        provider: 'osm',
        ...overrides,
    });

    it('null result → null (no uncertainty if no result)', () => {
        expect(scoreUncertainty(null, 1000)).toBeNull();
    });

    it('spreadBboxAreaKm2 above maxSpreadKm2 → "ambiguous"', () => {
        const r = make({ spreadBboxAreaKm2: 5000 });
        expect(scoreUncertainty(r, 1000)).toBe('ambiguous');
    });

    it('spreadBboxAreaKm2 equal to maxSpreadKm2 → null (strictly greater)', () => {
        const r = make({ spreadBboxAreaKm2: 1000 });
        expect(scoreUncertainty(r, 1000)).toBeNull();
    });

    it('confident hit (spread well below threshold) → null', () => {
        const r = make({ spreadBboxAreaKm2: 10 });
        expect(scoreUncertainty(r, 1000)).toBeNull();
    });

    it('zero-spread result → null', () => {
        const r = make({ spreadBboxAreaKm2: 0 });
        expect(scoreUncertainty(r, 1000)).toBeNull();
    });
});

describe('Geocoder', () => {
    const makePlugin = (settingsOverride: Record<string, unknown> = {}) =>
        ({
            app: {
                vault: {
                    adapter: {
                        read: vi.fn(),
                        write: vi.fn(),
                        exists: vi.fn(),
                    },
                },
            },
            manifest: { dir: '/tmp/test' },
            settings: {
                placeDetectionProvider: 'osm',
                osmUser: 'test@example.com',
                placeDetectionPhotonUrl: 'https://photon.komoot.io',
                placeDetectionCacheTtlDays: 7,
                placeDetectionAmbiguityThreshold: 0.2,
                placeDetectionMinImportance: 0.5,
                ...settingsOverride,
            },
        }) as any;

    const makeCache = () => ({
        get: vi.fn().mockReturnValue(null),
        set: vi.fn(),
    });

    const makeQueue = () => ({
        enqueue: vi.fn(async (fn: () => Promise<unknown>) => fn()),
        pending: vi.fn().mockReturnValue(0),
        clear: vi.fn(),
    });

    beforeEach(() => {
        mockedRequestUrl.mockReset();
    });

    it('cache hit returns provider="cache" and the queue is never touched', async () => {
        const plugin = makePlugin();
        const cache = makeCache();
        const cached: GeocodeResult = {
            query: 'paris',
            lat: 48.85,
            lng: 2.29,
            spreadBboxAreaKm2: 0,
            address: { displayName: 'Paris' },
            provider: 'osm',
        };
        cache.get.mockReturnValue(cached);
        const queue = makeQueue();
        const geocoder = new Geocoder(plugin, cache as any, queue as any);

        const result = await geocoder.geocode('Paris');

        expect(result?.provider).toBe('cache');
        expect(result?.lat).toBe(48.85);
        expect(queue.enqueue).not.toHaveBeenCalled();
        expect(mockedRequestUrl).not.toHaveBeenCalled();
    });

    it('OSM provider with blank osmUser returns null (preflight refusal)', async () => {
        const plugin = makePlugin({
            placeDetectionProvider: 'osm',
            osmUser: '   ',
        });
        const queue = makeQueue();
        const geocoder = new Geocoder(plugin, makeCache() as any, queue as any);

        const result = await geocoder.geocode('Paris');

        expect(result).toBeNull();
        expect(queue.enqueue).not.toHaveBeenCalled();
        expect(mockedRequestUrl).not.toHaveBeenCalled();
    });

    it('Photon dispatch calls requestUrl with an encoded query URL', async () => {
        mockedRequestUrl.mockResolvedValue({
            status: 200,
            json: {
                features: [
                    {
                        geometry: { coordinates: [2.29, 48.85] },
                        properties: {
                            name: 'Paris',
                            street: 'Champs',
                            city: 'Paris',
                            country: 'France',
                        },
                    },
                ],
            },
        } as any);
        const plugin = makePlugin({ placeDetectionProvider: 'photon' });
        const cache = makeCache();
        const queue = makeQueue();
        const geocoder = new Geocoder(plugin, cache as any, queue as any);

        const result = await geocoder.geocode('Paris');

        expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
        const callArg = mockedRequestUrl.mock.calls[0][0] as { url: string };
        expect(callArg.url).toContain('https://photon.komoot.io/api/?q=');
        // Query is normalized to lowercase before dispatch.
        expect(callArg.url).toContain('q=paris');
        expect(result?.provider).toBe('photon');
        expect(result?.lat).toBe(48.85);
        expect(result?.lng).toBe(2.29);
        expect(cache.set).toHaveBeenCalledTimes(1);
    });

    it('OSM dispatch calls requestUrl with a Nominatim URL and computes spread', async () => {
        mockedRequestUrl.mockResolvedValue({
            status: 200,
            json: [
                {
                    lat: '48.85',
                    lon: '2.29',
                    display_name: 'Paris, France',
                    address: { city: 'Paris', country: 'France' },
                    boundingbox: ['48.80', '48.90', '2.25', '2.35'],
                },
                {
                    lat: '33.66',
                    lon: '-95.55',
                    display_name: 'Paris, TX, USA',
                    address: { city: 'Paris', country: 'USA' },
                },
            ],
        } as any);
        const plugin = makePlugin({
            placeDetectionProvider: 'osm',
            osmUser: 'a@b.c',
        });
        const cache = makeCache();
        const queue = makeQueue();
        const geocoder = new Geocoder(plugin, cache as any, queue as any);

        const result = await geocoder.geocode('Paris');

        expect(queue.enqueue).toHaveBeenCalledTimes(1);
        expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
        const callArg = mockedRequestUrl.mock.calls[0][0] as { url: string };
        expect(callArg.url).toContain('nominatim.openstreetmap.org/search');
        expect(callArg.url).toContain('q=paris');
        expect(result?.provider).toBe('osm');
        expect(result?.lat).toBe(48.85);
        expect(result?.lng).toBe(2.29);
        expect(result?.spreadBboxAreaKm2).toBeGreaterThan(0);
        expect(cache.set).toHaveBeenCalledTimes(1);
    });

    it('Photon returns no features → null and does not cache', async () => {
        mockedRequestUrl.mockResolvedValue({
            status: 200,
            json: { features: [] },
        } as any);
        const plugin = makePlugin({ placeDetectionProvider: 'photon' });
        const cache = makeCache();
        const queue = makeQueue();
        const geocoder = new Geocoder(plugin, cache as any, queue as any);

        const result = await geocoder.geocode('xyz');

        expect(result).toBeNull();
        expect(cache.set).not.toHaveBeenCalled();
    });

    it('per-annotation override beats context query in the dispatched URL', async () => {
        mockedRequestUrl.mockResolvedValue({
            status: 200,
            json: {
                features: [
                    {
                        geometry: { coordinates: [0, 0] },
                        properties: { name: 'Override' },
                    },
                ],
            },
        } as any);
        const plugin = makePlugin({ placeDetectionProvider: 'photon' });
        const cache = makeCache();
        const queue = makeQueue();
        const geocoder = new Geocoder(plugin, cache as any, queue as any);

        await geocoder.geocode(
            'paris',
            { query: 'fromContext' },
            { query: 'fromOverride' },
        );

        const callArg = mockedRequestUrl.mock.calls[0][0] as { url: string };
        expect(callArg.url).toContain('q=fromOverride');
        expect(callArg.url).not.toContain('fromContext');
    });
});

// ─── Shared helpers for the appended blocks ───────────────────────────────────

function makeSpan(start: number, end: number) {
    return { start, end };
}

function makePlace(
    name: string,
    start = 0,
    end = name.length,
    extras: Partial<DetectedPlace> = {},
): DetectedPlace {
    return {
        name,
        span: makeSpan(start, end),
        source: 'compromise',
        confidence: 0.8,
        ...extras,
    };
}

function makeGeocode(overrides: Partial<GeocodeResult> = {}): GeocodeResult {
    return {
        query: overrides.query ?? 'test',
        lat: overrides.lat ?? 1.0,
        lng: overrides.lng ?? 2.0,
        spreadBboxAreaKm2: overrides.spreadBboxAreaKm2 ?? 0,
        address: overrides.address ?? {},
        provider: overrides.provider ?? 'osm',
    };
}

function makeSettings(overrides: Record<string, any> = {}) {
    return {
        placeDetectionProvider: 'photon',
        placeDetectionPhotonUrl: 'https://photon.komoot.io',
        placeDetectionAmbiguityThreshold: 0.2,
        placeDetectionMinImportance: 0.5,
        placeDetectionCacheTtlDays: 7,
        placeDetectionFolderWarnThreshold: 1000,
        placeDetectionMaxNoteChars: 100000,
        osmUser: 'tester@example.com',
        ...overrides,
    };
}

// Pre-seed `_placeDetection*` so the callback skips lazy init and exercises
// only the orchestration we want to assert.
function makePluginStub(
    opts: {
        settings?: Record<string, any>;
        geocodeImpl?: (
            query: string,
            ctx?: any,
            per?: any,
        ) => Promise<GeocodeResult | null>;
        activeFile?: any;
        vaultRead?: (file: any) => Promise<string>;
        vaultModify?: any;
    } = {},
) {
    const geocodeImpl =
        opts.geocodeImpl ??
        (async () =>
            makeGeocode({
                lat: 1,
                lng: 2,
                spreadBboxAreaKm2: 0,
                address: { road: 'Main St', city: 'Town' },
            }));
    const vaultRead = opts.vaultRead ?? (async () => 'hello **Paris** world');
    const vaultModify =
        opts.vaultModify ?? vi.fn().mockResolvedValue(undefined);
    const plugin: any = {
        settings: makeSettings(opts.settings),
        app: {
            workspace: {
                getActiveFile: vi.fn(() => opts.activeFile ?? null),
            },
            vault: {
                getRoot: vi.fn(() => ({ path: '', children: [] })),
                getAbstractFileByPath: vi.fn(() => null),
                read: vi.fn(vaultRead),
                modify: vaultModify,
            },
            metadataCache: {
                getFileCache: vi.fn(() => null),
            },
            fileManager: {
                processFrontMatter: vi.fn().mockResolvedValue(undefined),
            },
        },
        _placeDetectionCache: { load: vi.fn().mockResolvedValue(undefined) },
        _placeDetectionQueue: {},
        _placeDetectionGeocoder: { geocode: vi.fn(geocodeImpl) },
        _placeDetectionCancelToken: { cancelled: false },
        _placeDetectionFolderRunning: false,
        _placeDetectionPendingConfirm: undefined,
    };
    return plugin;
}

// Anchor for `instanceof TFile` checks inside resolveContext: we attach the
// real mocked TFile.prototype to our plain context-file stubs.
const TFilePrototype = (obsidianMock as any).TFile.prototype;

// ─── buildAnnotation ──────────────────────────────────────────────────────────

describe('buildAnnotation', () => {
    it('plain place + address → `[name, address](geo:lat,lng)`', () => {
        const place = makePlace('Eiffel Tower');
        const geo = makeGeocode({
            lat: 48.85,
            lng: 2.29,
            address: { road: 'Champ de Mars', city: 'Paris' },
        });
        expect(buildAnnotation(place, geo, null)).toBe(
            '[Eiffel Tower, Champ de Mars, Paris](geo:48.85,2.29)',
        );
    });

    it('uncertain match appends ❓ after the link', () => {
        const place = makePlace('Reading');
        const geo = makeGeocode({
            lat: 51.45,
            lng: -0.97,
            address: { city: 'Reading', country: 'UK' },
        });
        const out = buildAnnotation(place, geo, 'ambiguous');
        expect(out.endsWith(' ❓')).toBe(true);
        expect(out).toBe('[Reading, Reading, UK](geo:51.45,-0.97) ❓');
    });

    it('name containing comma uses em-dash separator', () => {
        const place = makePlace('Smith, John Memorial');
        const geo = makeGeocode({
            lat: 10,
            lng: 20,
            address: { city: 'Springfield' },
        });
        expect(buildAnnotation(place, geo, null)).toBe(
            '[Smith, John Memorial — Springfield](geo:10,20)',
        );
    });

    it('no address → label is just the place name', () => {
        const place = makePlace('Atlantis');
        const geo = makeGeocode({ lat: 0, lng: 0, address: {} });
        expect(buildAnnotation(place, geo, null)).toBe('[Atlantis](geo:0,0)');
    });

    it('missing housenumber → street uses road only', () => {
        const place = makePlace('Office');
        const geo = makeGeocode({
            lat: 1,
            lng: 2,
            address: { road: 'Baker Street', city: 'London' },
        });
        expect(buildAnnotation(place, geo, null)).toBe(
            '[Office, Baker Street, London](geo:1,2)',
        );
    });

    it('displayName fallback when no structured address fields', () => {
        const place = makePlace('Nowhere');
        const geo = makeGeocode({
            lat: 5,
            lng: 6,
            address: { displayName: 'A, B, C, D, E' },
        });
        expect(buildAnnotation(place, geo, null)).toBe(
            '[Nowhere, A, B, C](geo:5,6)',
        );
    });

    it('ambiguous uncertainty also yields a trailing ❓', () => {
        const place = makePlace('Mobile');
        const geo = makeGeocode({
            lat: 30,
            lng: -88,
            address: { city: 'Mobile' },
        });
        expect(buildAnnotation(place, geo, 'ambiguous').endsWith(' ❓')).toBe(
            true,
        );
    });
});

// ─── applyAnnotations ─────────────────────────────────────────────────────────

describe('applyAnnotations', () => {
    it('single replacement splices annotation in place', () => {
        const content = 'We went to Paris yesterday.';
        const place = makePlace('Paris', 11, 16);
        const cand: AnnotationCandidate = {
            place,
            geocode: makeGeocode({
                lat: 48.85,
                lng: 2.35,
                address: { city: 'Paris' },
            }),
            uncertainty: null,
        };
        expect(applyAnnotations(content, [cand])).toBe(
            'We went to [Paris, Paris](geo:48.85,2.35) yesterday.',
        );
    });

    it('multiple replacements stay offset-safe (end-to-start splicing)', () => {
        const content = 'A Paris and B London.';
        const aIdx = content.indexOf('Paris');
        const bIdx = content.indexOf('London');
        const candA: AnnotationCandidate = {
            place: makePlace('Paris', aIdx, aIdx + 5),
            geocode: makeGeocode({ lat: 1, lng: 2 }),
            uncertainty: null,
        };
        const candB: AnnotationCandidate = {
            place: makePlace('London', bIdx, bIdx + 6),
            geocode: makeGeocode({ lat: 3, lng: 4 }),
            uncertainty: null,
        };
        const out = applyAnnotations(content, [candA, candB]);
        expect(out).toContain('A [Paris](geo:1,2)');
        expect(out).toContain('B [London](geo:3,4)');
        expect(out.indexOf('Paris')).toBeLessThan(out.indexOf('London'));
    });

    it('first-occurrence dedupe by lowercase name', () => {
        const content = 'paris and Paris and PARIS';
        const positions = [
            content.indexOf('paris'),
            content.indexOf('Paris'),
            content.indexOf('PARIS'),
        ];
        const candidates: AnnotationCandidate[] = positions.map((p, i) => ({
            place: makePlace(content.slice(p, p + 5), p, p + 5),
            geocode: makeGeocode({ lat: i, lng: i }),
            uncertainty: null,
        }));
        const out = applyAnnotations(content, candidates);
        expect(out.startsWith('[paris](geo:0,0)')).toBe(true);
        expect((out.match(/\(geo:/g) || []).length).toBe(1);
    });

    it('candidates with no geocode (null) are skipped', () => {
        const content = 'foo Paris bar';
        const cand: AnnotationCandidate = {
            place: makePlace('Paris', 4, 9),
            geocode: null,
            uncertainty: null,
        };
        expect(applyAnnotations(content, [cand])).toBe(content);
    });

    it('candidates with a skipReason are skipped', () => {
        const content = 'foo Paris bar';
        const cand: AnnotationCandidate = {
            place: makePlace('Paris', 4, 9),
            geocode: makeGeocode(),
            uncertainty: null,
            skipReason: 'alreadyAnnotated',
        };
        expect(applyAnnotations(content, [cand])).toBe(content);
    });

    it('empty candidates → content returned unchanged', () => {
        const content = 'nothing to annotate here';
        expect(applyAnnotations(content, [])).toBe(content);
    });
});

// ─── makeActiveNoteCommand ────────────────────────────────────────────────────

describe('makeActiveNoteCommand', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    function runCmd(plugin: any, view: any) {
        const cmd = makeActiveNoteCommand(plugin);
        return (cmd as any).editorCallback({} as any, view);
    }

    it('no active file → shows a Notice and does not read the vault', async () => {
        const plugin = makePluginStub();
        const noticeSpy = vi.spyOn(obsidianMock as any, 'Notice');
        await runCmd(plugin, { file: null });
        const msgs = noticeSpy.mock.calls.map((c: any[]) => String(c[0]));
        expect(msgs.some((m) => /no active file/i.test(m))).toBe(true);
        expect(plugin.app.vault.read).not.toHaveBeenCalled();
        noticeSpy.mockRestore();
    });

    it('oversize note → vault.modify is never called', async () => {
        const big = 'x'.repeat(200_001);
        const plugin = makePluginStub({
            settings: { placeDetectionMaxNoteChars: 100 },
            vaultRead: async () => big,
        });
        await runCmd(plugin, { file: { name: 'big.md', path: 'big.md' } });
        expect(plugin.app.vault.read).toHaveBeenCalled();
        expect(plugin.app.vault.modify).not.toHaveBeenCalled();
    });

    it('happy path: reads content, geocodes, writes via vault.modify', async () => {
        // Seed a manual-link placeholder so detection guarantees a candidate
        // without depending on compromise NER behaviour.
        const content = 'Trip notes: [Paris](geo:)';
        const plugin = makePluginStub({
            vaultRead: async () => content,
            geocodeImpl: async () =>
                makeGeocode({
                    lat: 48.85,
                    lng: 2.35,
                    spreadBboxAreaKm2: 0,
                    address: { city: 'Paris', country: 'France' },
                }),
        });
        const file = { name: 'trip.md', path: 'trip.md' };
        await runCmd(plugin, { file });
        expect(plugin.app.vault.read).toHaveBeenCalledWith(file);
        expect(plugin._placeDetectionGeocoder.geocode).toHaveBeenCalled();
        expect(plugin.app.vault.modify).toHaveBeenCalledTimes(1);
        const written = plugin.app.vault.modify.mock.calls[0][1];
        expect(written).toContain('(geo:48.85,2.35)');
    });

    it('osmUser blank with OSM provider → error Notice, no geocoder call', async () => {
        const plugin = makePluginStub({
            settings: { placeDetectionProvider: 'osm', osmUser: '' },
        });
        const noticeSpy = vi.spyOn(obsidianMock as any, 'Notice');
        await runCmd(plugin, { file: { name: 'a.md', path: 'a.md' } });
        const msgs = noticeSpy.mock.calls.map((c: any[]) => String(c[0]));
        expect(msgs.some((m) => /osmUser/i.test(m))).toBe(true);
        expect(plugin._placeDetectionGeocoder.geocode).not.toHaveBeenCalled();
        noticeSpy.mockRestore();
    });

    it('cache hit short-circuits: provider:"cache" result is accepted and applied', async () => {
        const content = '[Lyon](geo:)';
        const cachedHit = makeGeocode({
            provider: 'cache',
            lat: 45.76,
            lng: 4.83,
            spreadBboxAreaKm2: 0,
            address: { city: 'Lyon' },
        });
        const geocodeSpy = vi.fn().mockResolvedValue(cachedHit);
        const plugin = makePluginStub({
            vaultRead: async () => content,
            geocodeImpl: geocodeSpy,
        });
        await runCmd(plugin, { file: { name: 'a.md', path: 'a.md' } });
        expect(geocodeSpy).toHaveBeenCalledTimes(1);
        expect(plugin.app.vault.modify).toHaveBeenCalledTimes(1);
        const written = plugin.app.vault.modify.mock.calls[0][1];
        expect(written).toContain('(geo:45.76,4.83)');
    });
});

// ─── makeFolderCommand ────────────────────────────────────────────────────────

describe('makeFolderCommand', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        recurseHook.fn = () => {};
    });

    async function runFolderCmd(plugin: any) {
        const cmd = makeFolderCommand(plugin);
        return (cmd as any).callback();
    }

    // Build a `TFile`-like stub that passes `instanceof TFile` checks
    // inside `collectMarkdownFiles`.
    function makeTFileStub(path: string, extension = 'md') {
        const stub: any = Object.create(TFilePrototype);
        stub.path = path;
        stub.name = path.split('/').pop();
        stub.basename = stub.name.replace(/\.[^.]+$/, '');
        stub.extension = extension;
        return stub;
    }

    it('vault root is allowed: recurseChildren invoked on getRoot()', async () => {
        const root = { path: '', children: [] };
        const recurseSpy = vi.fn((_parent: any, cb: (child: any) => void) => {
            cb(makeTFileStub('top.md'));
        });
        recurseHook.fn = recurseSpy;
        const plugin = makePluginStub({
            activeFile: { parent: null, path: 'x.md' },
        });
        plugin.app.vault.getRoot.mockReturnValue(root);
        await runFolderCmd(plugin);
        expect(recurseSpy).toHaveBeenCalled();
        expect(recurseSpy.mock.calls[0][0]).toBe(root);
    });

    it('"Already running" Notice when a folder run is in flight', async () => {
        const plugin = makePluginStub({
            activeFile: { parent: { path: 'a' }, path: 'a/x.md' },
        });
        plugin._placeDetectionFolderRunning = true;
        const noticeSpy = vi.spyOn(obsidianMock as any, 'Notice');
        await runFolderCmd(plugin);
        const msgs = noticeSpy.mock.calls.map((c: any[]) => String(c[0]));
        expect(msgs.some((m) => /already running/i.test(m))).toBe(true);
        expect(plugin._placeDetectionGeocoder.geocode).not.toHaveBeenCalled();
        noticeSpy.mockRestore();
    });

    it('under-threshold folder proceeds straight to processing', async () => {
        const parent = { path: 'trips', children: [] };
        const files = ['trips/a.md', 'trips/b.md', 'trips/c.md'].map((p) =>
            makeTFileStub(p),
        );
        recurseHook.fn = (_p, cb) => files.forEach(cb);
        const plugin = makePluginStub({
            settings: { placeDetectionFolderWarnThreshold: 10 },
            activeFile: { parent, path: 'trips/a.md' },
            vaultRead: async () => 'no places here',
        });
        await runFolderCmd(plugin);
        expect(plugin.app.vault.read).toHaveBeenCalledTimes(3);
        expect(plugin._placeDetectionPendingConfirm).toBeUndefined();
    });

    it('over-threshold → pending confirm set, processing skipped', async () => {
        const parent = { path: 'big', children: [] };
        const files = Array.from({ length: 5 }, (_, i) =>
            makeTFileStub(`big/f${i}.md`),
        );
        recurseHook.fn = (_p, cb) => files.forEach(cb);
        const plugin = makePluginStub({
            settings: { placeDetectionFolderWarnThreshold: 2 },
            activeFile: { parent, path: 'big/f0.md' },
        });
        await runFolderCmd(plugin);
        expect(plugin._placeDetectionPendingConfirm).toBeDefined();
        expect(plugin._placeDetectionPendingConfirm.count).toBe(5);
        expect(plugin.app.vault.read).not.toHaveBeenCalled();
    });

    it('re-invocation within 5s with matching count proceeds', async () => {
        const parent = { path: 'big', children: [] };
        const files = Array.from({ length: 5 }, (_, i) =>
            makeTFileStub(`big/f${i}.md`),
        );
        recurseHook.fn = (_p, cb) => files.forEach(cb);
        const plugin = makePluginStub({
            settings: { placeDetectionFolderWarnThreshold: 2 },
            activeFile: { parent, path: 'big/f0.md' },
            vaultRead: async () => 'no places',
        });
        plugin._placeDetectionPendingConfirm = {
            count: 5,
            timestamp: Date.now() - 100,
        };
        await runFolderCmd(plugin);
        expect(plugin._placeDetectionPendingConfirm).toBeUndefined();
        expect(plugin.app.vault.read).toHaveBeenCalledTimes(5);
    });

    it('non-markdown files are filtered out', async () => {
        const parent = { path: 'mix', children: [] };
        const md = makeTFileStub('mix/note.md', 'md');
        const png = makeTFileStub('mix/img.png', 'png');
        recurseHook.fn = (_p, cb) => {
            cb(md);
            cb(png);
        };
        const plugin = makePluginStub({
            settings: { placeDetectionFolderWarnThreshold: 100 },
            activeFile: { parent, path: 'mix/note.md' },
            vaultRead: async () => '',
        });
        await runFolderCmd(plugin);
        expect(plugin.app.vault.read).toHaveBeenCalledTimes(1);
        expect(plugin.app.vault.read).toHaveBeenCalledWith(md);
    });

    it('recursive traversal: every md surfaced is processed', async () => {
        const parent = { path: 'root', children: [] };
        const nested = [
            'root/a.md',
            'root/sub/b.md',
            'root/sub/deeper/c.md',
            'root/sub/deeper/d.md',
        ].map((p) => makeTFileStub(p));
        recurseHook.fn = (_p, cb) => nested.forEach(cb);
        const plugin = makePluginStub({
            settings: { placeDetectionFolderWarnThreshold: 100 },
            activeFile: { parent, path: 'root/a.md' },
            vaultRead: async () => '',
        });
        await runFolderCmd(plugin);
        expect(plugin.app.vault.read).toHaveBeenCalledTimes(nested.length);
    });
});

// ─── Manual annotation pathway ────────────────────────────────────────────────

describe('Manual annotation pathway', () => {
    function detect(content: string): DetectedPlace[] {
        return detectPlaces({
            filePath: 't.md',
            content,
            maxNoteChars: 100_000,
            cancellationToken: { cancelled: false },
        });
    }

    it('`[Name](geo:)` → query=name, useCascade=true', () => {
        const places = detect('Visit [Paris](geo:) tomorrow.');
        const manual = places.find((p) => p.source === 'manualLink');
        expect(manual).toBeDefined();
        expect(manual!.name).toBe('Paris');
        expect(manual!.query).toBe('Paris');
        expect(manual!.useCascade).toBe(true);
    });

    it('free-form value overrides name', () => {
        const places = detect('[home spot](geo:Paris, France)');
        const manual = places.find((p) => p.source === 'manualLink');
        expect(manual).toBeDefined();
        expect(manual!.name).toBe('home spot');
        expect(manual!.query).toBe('Paris, France');
        expect(manual!.useCascade).toBe(true);
    });

    it('`?nocascade` flag → useCascade=false', () => {
        const places = detect('[Paris](geo:?q=Paris+museum&nocascade)');
        const manual = places.find((p) => p.source === 'manualLink');
        expect(manual).toBeDefined();
        expect(manual!.useCascade).toBe(false);
        expect(manual!.query).toBe('Paris museum');
    });

    it('`?cc=jp` → countrycodes=jp', () => {
        const places = detect('[Kyoto](geo:?cc=jp)');
        const manual = places.find((p) => p.source === 'manualLink');
        expect(manual).toBeDefined();
        expect(manual!.countrycodes).toBe('jp');
    });

    it('lat,lng form is NOT a manualLink (already geocoded)', () => {
        const places = detect('[Paris](geo:48.85,2.29)');
        const manual = places.find((p) => p.source === 'manualLink');
        expect(manual).toBeUndefined();
    });

    it('manual placeholder is replaced end-to-end via applyAnnotations', () => {
        const content = '[Paris](geo:)';
        const places = detect(content);
        const manual = places.find((p) => p.source === 'manualLink')!;
        const cand: AnnotationCandidate = {
            place: manual,
            geocode: makeGeocode({
                lat: 48.85,
                lng: 2.29,
                address: { city: 'Paris' },
            }),
            uncertainty: null,
        };
        expect(applyAnnotations(content, [cand])).toBe(
            '[Paris, Paris](geo:48.85,2.29)',
        );
    });
});

// ─── Context cascade resolver ─────────────────────────────────────────────────

describe('Context cascade resolver', () => {
    // `contextFiles` maps path → frontmatter object. Any path present is
    // treated as an existing TFile; the metadataCache returns its frontmatter.
    function makeApp(opts: { contextFiles?: Record<string, any> } = {}) {
        const contextFiles = opts.contextFiles ?? {};
        return {
            vault: {
                getAbstractFileByPath: vi.fn((path: string) => {
                    if (path in contextFiles) {
                        const stub: any = Object.create(TFilePrototype);
                        stub.path = path;
                        return stub;
                    }
                    return null;
                }),
                getRoot: vi.fn(() => ({ path: '', children: [] })),
            },
            metadataCache: {
                getFileCache: vi.fn((file: any) => {
                    if (!file) return null;
                    const fm = contextFiles[file.path];
                    return fm ? { frontmatter: fm } : null;
                }),
            },
        } as any;
    }

    function makeFile(path: string, parentPath: string) {
        const stub: any = Object.create(TFilePrototype);
        stub.path = path;
        stub.parent = { path: parentPath };
        return stub;
    }

    it('no `_placecontext.md` anywhere → empty context', async () => {
        const ctx = await resolveContext(makeFile('note.md', ''), makeApp());
        expect(ctx).toEqual({});
    });

    it('single folder _placecontext.md provides the query', async () => {
        const app = makeApp({
            contextFiles: {
                'trips/_placecontext.md': { placeContext: 'Europe' },
            },
        });
        const ctx = await resolveContext(
            makeFile('trips/note.md', 'trips'),
            app,
        );
        expect(ctx.query).toBe('Europe');
    });

    it('nested cascade concatenates inner-first', async () => {
        const app = makeApp({
            contextFiles: {
                'trips/_placecontext.md': { placeContext: 'Europe' },
                'trips/japan/_placecontext.md': { placeContext: 'Japan' },
                'trips/japan/tokyo/_placecontext.md': {
                    placeContext: 'Tokyo',
                },
            },
        });
        const ctx = await resolveContext(
            makeFile('trips/japan/tokyo/day1.md', 'trips/japan/tokyo'),
            app,
        );
        expect(ctx.query).toBeDefined();
        const parts = ctx.query!.split(', ');
        expect(parts[0]).toBe('Tokyo');
        expect(parts[1]).toBe('Japan');
        expect(parts[2]).toBe('Europe');
    });

    it('note frontmatter acts as the innermost layer', async () => {
        const app = makeApp({
            contextFiles: {
                'trips/_placecontext.md': { placeContext: 'Europe' },
                'trips/day1.md': { placeContext: 'Paris' },
            },
        });
        const ctx = await resolveContext(
            makeFile('trips/day1.md', 'trips'),
            app,
        );
        const parts = ctx.query!.split(', ');
        expect(parts[0]).toBe('Paris');
        expect(parts[1]).toBe('Europe');
    });

    it('structured `countrycodes` inherits from outer when inner absent', async () => {
        const app = makeApp({
            contextFiles: {
                'trips/_placecontext.md': {
                    placeContext: { countrycodes: 'fr' },
                },
                'trips/note.md': { placeContext: 'Paris' },
            },
        });
        const ctx = await resolveContext(
            makeFile('trips/note.md', 'trips'),
            app,
        );
        expect(ctx.countrycodes).toBe('fr');
        expect(ctx.query).toBe('Paris');
    });

    it('inner structured field wins over outer', async () => {
        const app = makeApp({
            contextFiles: {
                'trips/_placecontext.md': {
                    placeContext: { query: 'Europe', countrycodes: 'fr' },
                },
                'trips/japan/_placecontext.md': {
                    placeContext: { query: 'Japan', countrycodes: 'jp' },
                },
            },
        });
        const ctx = await resolveContext(
            makeFile('trips/japan/note.md', 'trips/japan'),
            app,
        );
        expect(ctx.countrycodes).toBe('jp');
        expect(ctx.query).toBe('Japan, Europe');
    });
});

import type { TFile } from 'obsidian';
import { FileMarker } from 'src/fileMarker';
import type { MarkerNameIndex } from 'src/mapRoute/markerNameIndex';
import type { MarkerNameResolution } from 'src/mapRoute/types';

/**
 * Resolves bracket-name strings to FileMarker objects with stable session caching.
 *
 * Key behaviours:
 * - Cache: resolved marker is cached after first lookup; stable for the session
 *   (MINOR-10 guardrail — avoids silent endpoint drift across render passes)
 * - Ambiguity: two markers share a name but have DIFFERENT lat/lng → sort candidates
 *   by file.path lexicographically (ascending), pick [0]. Track the collision so the
 *   caller can emit a single batched Notice (MINOR-5).
 * - Same lat/lng with same name → NOT ambiguous (same physical location)
 * - No Notice fired here — caller (commands.ts) calls flushPendingAmbiguityNotice()
 */
export class MarkerResolver {
    private resolutionCache: Map<string, FileMarker | null> = new Map();
    private pendingAmbiguousNames: Set<string> = new Set();
    /** Session-level dedup: once noticed, don't add again even after flush */
    private noticedAmbiguities: Set<string> = new Set();

    /**
     * Resolve a bracket-name to a FileMarker.
     * @param name   The raw bracket-name (will be trimmed)
     * @param index  The MarkerNameIndex to consult
     */
    resolve(name: string, index: MarkerNameIndex): MarkerNameResolution {
        const trimmed = name.trim();

        // Cache hit
        if (this.resolutionCache.has(trimmed)) {
            const cached = this.resolutionCache.get(trimmed)!;
            return cached !== null
                ? { marker: cached, ambiguous: false, others: [] }
                : { marker: null, ambiguous: false, others: [] };
        }

        const candidates = index.lookup(trimmed);

        // Not found
        if (candidates.length === 0) {
            this.resolutionCache.set(trimmed, null);
            return { marker: null, ambiguous: false, others: [] };
        }

        // Single match
        if (candidates.length === 1) {
            this.resolutionCache.set(trimmed, candidates[0]);
            return { marker: candidates[0], ambiguous: false, others: [] };
        }

        // Multiple matches — check if all share the same lat/lng
        const refLat = candidates[0].location.lat;
        const refLng = candidates[0].location.lng;
        const allSameCoords = candidates.every(
            (m) =>
                Math.abs(m.location.lat - refLat) < 1e-7 &&
                Math.abs(m.location.lng - refLng) < 1e-7,
        );

        if (allSameCoords) {
            // Same physical location — not genuinely ambiguous
            this.resolutionCache.set(trimmed, candidates[0]);
            return { marker: candidates[0], ambiguous: false, others: [] };
        }

        // Genuine collision: lex sort by file.path (ascending), winner = [0]
        const sorted = [...candidates].sort((a, b) =>
            a.file.path.localeCompare(b.file.path),
        );
        const winner = sorted[0];
        const others: TFile[] = sorted.slice(1).map((m) => m.file);

        this.resolutionCache.set(trimmed, winner);

        // Track for batched Notice (deduplicated per session)
        if (!this.noticedAmbiguities.has(trimmed)) {
            this.pendingAmbiguousNames.add(trimmed);
        }

        return { marker: winner, ambiguous: true, others };
    }

    /**
     * Return all ambiguous names accumulated since the last flush, then clear
     * the pending set. The session-level dedup set (noticedAmbiguities) is also
     * updated so the same name is never included in a future flush.
     *
     * Called by commands.ts once per fetch invocation to emit a single batched Notice.
     */
    flushPendingAmbiguityNotice(): { ambiguousNames: string[] } {
        const names = Array.from(this.pendingAmbiguousNames);
        for (const n of names) this.noticedAmbiguities.add(n);
        this.pendingAmbiguousNames.clear();
        return { ambiguousNames: names };
    }

    /**
     * Invalidate the resolution cache (called when MarkerNameIndex is rebuilt).
     * Does NOT clear noticedAmbiguities — session-level dedup persists.
     */
    invalidate(): void {
        this.resolutionCache.clear();
        // Note: pendingAmbiguousNames is also cleared since stale entries would
        // re-appear on the next resolve() call anyway.
        this.pendingAmbiguousNames.clear();
    }
}

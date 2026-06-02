import { debounce, type DebouncedFunction } from 'ts-debounce';
import type { GeocodeResult } from './types';

interface CacheEntry {
    result: GeocodeResult;
    cachedAt: number;
}

interface CacheSchema {
    version: number;
    entries: Record<string, CacheEntry>;
}

// Bump on every incompatible change to `GeocodeResult`; mismatched on-disk
// versions are dropped on load. v2: spreadBboxAreaKm2 replaced importance.
const CACHE_SCHEMA_VERSION = 2;

/**
 * Persistent JSON cache for geocoding results with 7-day TTL and debounced flush.
 * Uses Obsidian's vault adapter for cross-platform file access.
 */
export class GeocodeCache {
    private plugin: any;
    private ttlDays: number;
    private cachePath: string;
    private data: CacheSchema;
    private _debouncedFlush: DebouncedFunction<[], () => Promise<void>>;

    constructor(plugin: any, ttlDays: number) {
        this.plugin = plugin;
        this.ttlDays = ttlDays;
        this.cachePath = `${plugin.manifest.dir}/placeDetectionCache.json`;
        this.data = { version: CACHE_SCHEMA_VERSION, entries: {} };
        this._debouncedFlush = debounce(() => this._doFlush(), 2000);
    }

    /**
     * Load cache from disk. No-op if file doesn't exist.
     */
    async load(): Promise<void> {
        try {
            const exists = await this.plugin.app.vault.adapter.exists(
                this.cachePath,
            );
            if (!exists) {
                this.data = { version: CACHE_SCHEMA_VERSION, entries: {} };
                return;
            }

            const content = await this.plugin.app.vault.adapter.read(
                this.cachePath,
            );
            const parsed = JSON.parse(content) as CacheSchema;

            // Validate schema
            if (parsed.version === CACHE_SCHEMA_VERSION && parsed.entries) {
                this.data = parsed;
            } else {
                this.data = { version: CACHE_SCHEMA_VERSION, entries: {} };
            }
        } catch {
            // If read fails or JSON is invalid, start fresh
            this.data = { version: CACHE_SCHEMA_VERSION, entries: {} };
        }
    }

    /**
     * Normalize cache key: lowercase, trim, collapse internal whitespace.
     */
    private normalizeKey(query: string): string {
        return query.toLowerCase().trim().replace(/\s+/g, ' ');
    }

    /**
     * Get a cached result if it exists and hasn't expired.
     */
    get(query: string): GeocodeResult | null {
        const key = this.normalizeKey(query);
        const entry = this.data.entries[key];

        if (!entry) {
            return null;
        }

        // Check TTL
        const now = Date.now();
        const ttlMs = this.ttlDays * 86_400_000;
        if (now - entry.cachedAt > ttlMs) {
            // Expired, remove it
            delete this.data.entries[key];
            return null;
        }

        return entry.result;
    }

    /**
     * Store a geocoding result and schedule a debounced flush.
     */
    set(query: string, result: GeocodeResult): void {
        const key = this.normalizeKey(query);
        this.data.entries[key] = {
            result,
            cachedAt: Date.now(),
        };
        this._debouncedFlush();
    }

    /**
     * Debounced write to disk (2-second window).
     */
    private async _doFlush(): Promise<void> {
        try {
            const content = JSON.stringify(this.data);
            await this.plugin.app.vault.adapter.write(this.cachePath, content);
        } catch {
            // Silently fail on write errors
        }
    }

    /**
     * Debounced flush - call this to trigger a write.
     */
    async flush(): Promise<void> {
        // Cancel any pending debounced call and execute immediately
        this._debouncedFlush.cancel();
        await this._doFlush();
    }

    /**
     * Clear all entries and flush immediately.
     */
    async clear(): Promise<void> {
        this.data = { version: CACHE_SCHEMA_VERSION, entries: {} };
        this._debouncedFlush.cancel();
        await this._doFlush();
    }

    /**
     * Get the number of cached entries.
     */
    size(): number {
        return Object.keys(this.data.entries).length;
    }
}

import type { TFile } from 'obsidian';
import type MapViewPlugin from 'src/main';
import { FileMarker } from 'src/fileMarker';

/**
 * Vault-wide cache mapping marker names to FileMarker instances.
 *
 * The index is built lazily on first lookup (NOT in the constructor) by
 * scanning the plugin's LayerCache. Subsequent rebuilds can be scheduled
 * via {@link requestRebuild}, which debounces using setTimeout/clearTimeout.
 */
export class MarkerNameIndex {
    private byName: Map<string, FileMarker[]> = new Map();
    private built: boolean = false;
    private rebuildPending: number | null = null;
    private plugin: MapViewPlugin | null = null;

    /**
     * Build the index by scanning the plugin's LayerCache.
     * Collects FileMarker instances with valid locations, keyed by
     * `extraName || file.basename`. Call lazily — not in constructor.
     */
    build(plugin: MapViewPlugin): void {
        this.plugin = plugin;
        this.byName.clear();
        for (const layer of plugin.layerCache.layers) {
            if (!(layer instanceof FileMarker)) continue;
            if (!layer.location) continue; // skip markers without valid coordinates
            const rawName = layer.extraName?.trim() || layer.file.basename;
            const name = rawName.trim();
            if (!name) continue;
            const existing = this.byName.get(name) ?? [];
            existing.push(layer);
            this.byName.set(name, existing);
        }
        this.built = true;
    }

    /**
     * Look up all FileMarkers with the given name.
     * Triggers a lazy build on first call (if a plugin reference is available).
     */
    lookup(name: string): FileMarker[] {
        if (!this.built && this.plugin) this.build(this.plugin);
        return this.byName.get(name.trim()) ?? [];
    }

    /**
     * Schedule a debounced rebuild (min `delayMs` after last call, default 500ms).
     * Repeated calls within the window collapse into a single rebuild.
     */
    requestRebuild(plugin: MapViewPlugin, delayMs: number = 500): void {
        this.plugin = plugin;
        if (this.rebuildPending !== null) {
            clearTimeout(this.rebuildPending);
        }
        this.rebuildPending = window.setTimeout(() => {
            this.build(plugin);
            this.rebuildPending = null;
        }, delayMs) as unknown as number;
    }

    /**
     * Returns true if this file change might affect the marker index.
     * Cheap pre-filter — avoids full rebuilds on unrelated changes.
     */
    shouldInvalidate(file: TFile, plugin: MapViewPlugin): boolean {
        // Check if the file has any cached metadata suggesting geo content
        const cache = plugin.app.metadataCache.getFileCache(file);
        if (!cache) return true; // unknown — safer to rebuild
        // Has frontmatter location?
        if (cache.frontmatter && 'location' in cache.frontmatter) return true;
        // Has inline links containing geo: protocol?
        if (cache.links?.some((l) => l.link?.startsWith('geo:'))) return true;
        // Fallback: check if the file was previously indexed (had markers)
        for (const layer of plugin.layerCache.layers) {
            if (layer instanceof FileMarker && layer.file.path === file.path)
                return true;
        }
        return false;
    }

    /**
     * Returns all unique marker names, sorted alphabetically.
     * For autocomplete suggestion source.
     */
    allNames(): string[] {
        if (!this.built && this.plugin) this.build(this.plugin);
        return Array.from(this.byName.keys()).sort();
    }

    /** Invalidate (force next lookup to rebuild). */
    invalidate(): void {
        this.built = false;
    }
}

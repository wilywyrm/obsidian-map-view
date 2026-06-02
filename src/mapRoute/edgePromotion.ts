import type { TFile } from 'obsidian';
import { FileMarker } from 'src/fileMarker';
import type { SidecarFeature } from 'src/mapRoute/types';
import type { MapState } from 'src/mapState';
import { Query } from 'src/query';
import type MapViewPlugin from 'src/main';

type PromotionState = 'routed' | 'hidden' | 'unpromoted';

interface Declaration {
    feature: SidecarFeature;
    sourceNote: TFile;
}

/** Sort two marker IDs and join with | to produce a symmetric pair key. */
function pairKey(id1: string, id2: string): string {
    return id1 <= id2 ? `${id1}|${id2}` : `${id2}|${id1}`;
}

/**
 * Registry of route pairs declared in maproute blocks.
 *
 * M2 locking: per-view, three-state.
 * - 'routed':     declared pair, source note in active filter → show routed path
 * - 'hidden':     declared pair, source note filtered OUT → show nothing
 * - 'unpromoted': undeclared pair → existing wiki-link straight polyline behavior
 */
export class EdgePromotionRegistry {
    private declared: Map<string, Declaration> = new Map();

    /**
     * Register a declared pair from a maproute block.
     * @param marker1      First endpoint
     * @param marker2      Second endpoint
     * @param feature      The sidecar GeoJSON Feature for this segment
     * @param sourceNote   The note containing the maproute block
     */
    register(
        marker1: FileMarker,
        marker2: FileMarker,
        feature: SidecarFeature,
        sourceNote: TFile,
    ): void {
        const key = pairKey(marker1.id, marker2.id);
        this.declared.set(key, { feature, sourceNote });
    }

    /**
     * Check the promotion state for a pair.
     *
     * M2=per-view three-state:
     * - 'unpromoted': no declaration found
     * - 'routed':     declaration found AND source note passes the current filter
     * - 'hidden':     declaration found BUT source note is filtered out
     */
    isPromoted(
        marker1: FileMarker,
        marker2: FileMarker,
        plugin?: MapViewPlugin,
        mapState?: MapState,
    ): PromotionState {
        const key = pairKey(marker1.id, marker2.id);
        const decl = this.declared.get(key);
        if (!decl) return 'unpromoted';

        // If no filter context provided, treat as routed (best-effort)
        if (!plugin || !mapState?.query) return 'routed';

        // Check if the source note is in the active filter
        try {
            const query = new Query(plugin.app, mapState.query);
            // Build a minimal BaseGeoLayer-like object representing the source note
            // We need to test if the sourceNote would pass the query filter.
            // The simplest proxy: does any layer from the sourceNote pass the query?
            if (!plugin.layerCache) return 'routed';
            for (const layer of plugin.layerCache.layers) {
                if (layer.file.path === decl.sourceNote.path) {
                    if (query.testLayer(layer)) return 'routed';
                }
            }
            // Source note exists but no layers pass — filtered out
            return 'hidden';
        } catch {
            // If query evaluation fails, default to showing routed (fail-open)
            return 'routed';
        }
    }

    /**
     * Get the routed geometry for a declared pair.
     * @returns the SidecarFeature or null if not declared
     */
    getRoutedFeature(
        marker1: FileMarker,
        marker2: FileMarker,
    ): SidecarFeature | null {
        const key = pairKey(marker1.id, marker2.id);
        return this.declared.get(key)?.feature ?? null;
    }

    /**
     * Remove all declarations whose sourceNote is the given file.
     * Called when a file is deleted or when its maproute blocks are removed.
     */
    clearForFile(file: TFile): void {
        for (const [key, decl] of this.declared) {
            if (decl.sourceNote.path === file.path) {
                this.declared.delete(key);
            }
        }
    }

    /** Wipe the entire registry. Called on plugin unload. */
    clearAll(): void {
        this.declared.clear();
    }
}

import type { App, TFile } from 'obsidian';
import { GeoJsonLayer } from 'src/geojsonLayer';
import { addTagsToLayer } from 'src/baseGeoLayer';
import type { BaseGeoLayer } from 'src/baseGeoLayer';
import { FileMarker } from 'src/fileMarker';
import { MAPROUTE_BLOCK_PATTERN } from 'src/mapRoute/regex';
import { parseMapRoute } from 'src/mapRoute/parser';
import type MapViewPlugin from 'src/main';
import type { PluginSettings } from 'src/settings';

/**
 * Scans markdown files for ```maproute``` fenced blocks and emits a
 * `GeoJsonLayer` per chain.
 *
 * For each chain inside a block:
 * - If `chain.inlineGeojson` is set, the routed FeatureCollection (fetched via
 *   GraphHopper and stored on the line right after the chain) is wrapped in a
 *   GeoJsonLayer so it renders just like any other inline geojson.
 * - If the inline geojson is null (chain not yet fetched, or fetch was
 *   skipped), endpoints are resolved against the provided `allMarkers` pool
 *   using a self-contained lookup with lexicographic file-path tiebreak.
 *   A synthetic straight-line LineString FeatureCollection is then wrapped
 *   instead. Endpoint resolution failures cause the chain to be silently
 *   skipped — the same chain will be retried on the next layer-rebuild pass.
 *
 * The `allMarkers` parameter is the pool of markers visible to the resolver.
 * We deliberately don't reach into `plugin._mapRouteIndex` here because that
 * index needs the plugin's `layerCache` populated before it works, and this
 * function runs while the cache is still being built. The caller is
 * responsible for passing every marker that should be visible.
 *
 * The resulting layers carry the block-level tags (the `tag:foo tag:bar`
 * trailer that follows the closing fence), are placed on the line of their
 * chain (1-based), and run through `runDisplayRules` so display-rule styling
 * applies the same way it does to `buildGeoJsonLayers` output.
 */
export async function buildMapRouteLayers(
    files: TFile[],
    allMarkers: FileMarker[],
    settings: PluginSettings,
    app: App,
    plugin: MapViewPlugin,
): Promise<BaseGeoLayer[]> {
    // Build a local name -> markers lookup. Same indexing rule as the
    // MarkerNameIndex (extraName || basename, trimmed), so chains that match
    // by display name continue to work.
    const byName = new Map<string, FileMarker[]>();
    for (const m of allMarkers) {
        if (!m.location) continue;
        const name = (m.extraName?.trim() || m.file.basename).trim();
        if (!name) continue;
        const arr = byName.get(name) ?? [];
        arr.push(m);
        byName.set(name, arr);
    }

    function resolveName(name: string): FileMarker | null {
        const candidates = byName.get(name.trim()) ?? [];
        if (candidates.length === 0) return null;
        if (candidates.length === 1) return candidates[0];
        // Same-coordinate group → not ambiguous, pick any
        const refLat = candidates[0].location.lat;
        const refLng = candidates[0].location.lng;
        const allSame = candidates.every(
            (c) =>
                Math.abs(c.location.lat - refLat) < 1e-7 &&
                Math.abs(c.location.lng - refLng) < 1e-7,
        );
        if (allSame) return candidates[0];
        // Genuine collision → lex tiebreak by file.path (matches D4)
        return [...candidates].sort((a, b) =>
            a.file.path.localeCompare(b.file.path),
        )[0];
    }

    const layers: BaseGeoLayer[] = [];
    for (const file of files) {
        if (file.extension !== 'md') continue;
        let content: string;
        try {
            content = await app.vault.read(file);
        } catch {
            continue;
        }
        MAPROUTE_BLOCK_PATTERN.lastIndex = 0;
        const matches = [...content.matchAll(MAPROUTE_BLOCK_PATTERN)];
        if (matches.length === 0) continue;

        for (const match of matches) {
            const matchIndex = match.index ?? 0;
            const lineStart =
                content.substring(0, matchIndex).split('\n').length - 1;
            const blockContent = match.groups?.content ?? '';
            const tagsStr = match.groups?.tags ?? '';
            const block = parseMapRoute(blockContent, file, lineStart);
            if (block.parseErrors.length > 0 || block.chains.length === 0)
                continue;

            const blockTagsRaw: string[] = [];
            if (tagsStr) {
                const tagMatches = tagsStr.matchAll(/tag:([\w/-]+)/gu);
                for (const tm of tagMatches) blockTagsRaw.push(tm[1]);
            }

            for (const chain of block.chains) {
                if (chain.segments.length === 0) continue;

                let featureCollection: any = null;
                if (chain.inlineGeojson?.features?.length) {
                    featureCollection = chain.inlineGeojson;
                } else {
                    const endpoints = [
                        chain.segments[0].from,
                        ...chain.segments.map((s) => s.to),
                    ];
                    const coords: [number, number][] = [];
                    let anyMissing = false;
                    for (const name of endpoints) {
                        const marker = resolveName(name);
                        if (!marker) {
                            anyMissing = true;
                            break;
                        }
                        coords.push([marker.location.lng, marker.location.lat]);
                    }
                    if (anyMissing || coords.length < 2) continue;
                    featureCollection = {
                        type: 'FeatureCollection',
                        features: [
                            {
                                type: 'Feature',
                                properties: {
                                    pending: true,
                                    chain: endpoints.join(' \u2192 '),
                                },
                                geometry: {
                                    type: 'LineString',
                                    coordinates: coords,
                                },
                            },
                        ],
                    };
                }

                const layer = new GeoJsonLayer(file);
                layer.geojson = featureCollection;
                layer.fileLocation = matchIndex;
                layer.fileLine = lineStart + chain.lineIndexInBody + 1;
                layer.sourceType = 'geojson';
                if (blockTagsRaw.length > 0) {
                    addTagsToLayer(
                        layer,
                        blockTagsRaw.map((t) => `tag:${t}`).join(' '),
                    );
                }
                layer.populateMetadata();
                layer.generateId();
                layer.runDisplayRules(plugin);
                layers.push(layer);
            }
        }
    }
    return layers;
}

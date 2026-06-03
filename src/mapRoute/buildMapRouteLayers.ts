import type { App, TFile } from 'obsidian';
import { GeoJsonLayer } from 'src/geojsonLayer';
import { addTagsToLayer } from 'src/baseGeoLayer';
import type { BaseGeoLayer } from 'src/baseGeoLayer';
import { MAPROUTE_BLOCK_PATTERN } from 'src/mapRoute/regex';
import { parseMapRoute } from 'src/mapRoute/parser';
import type MapViewPlugin from 'src/main';

/**
 * Scans markdown files for ```maproute``` fenced blocks and emits a
 * `GeoJsonLayer` per chain.
 *
 * Endpoint resolution goes through the plugin's shared `_mapRouteIndex` and
 * `_mapRouteResolver`. Both callers (buildInitialLayersCache and
 * updateMarkersWithRelationToFile) populate `this.layerCache` first and
 * invalidate the index/resolver, so the next lookup here rebuilds against
 * the up-to-date marker pool.
 *
 * For each chain inside a block:
 * - If `chain.inlineGeojson` is set, the routed FeatureCollection (fetched via
 *   GraphHopper and stored on the line right after the chain) is wrapped in a
 *   GeoJsonLayer so it renders just like any other inline geojson.
 * - If the inline geojson is null (chain not yet fetched), endpoints are
 *   resolved via the shared resolver and a synthetic straight-line LineString
 *   FeatureCollection is wrapped instead. Endpoint resolution failures cause
 *   the chain to be silently skipped — the same chain will be retried on the
 *   next layer-rebuild pass.
 */
export async function buildMapRouteLayers(
    files: TFile[],
    app: App,
    plugin: MapViewPlugin,
): Promise<BaseGeoLayer[]> {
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
                        const res = plugin._mapRouteResolver.resolve(
                            name,
                            plugin._mapRouteIndex,
                        );
                        if (!res.marker) {
                            anyMissing = true;
                            break;
                        }
                        coords.push([
                            res.marker.location.lng,
                            res.marker.location.lat,
                        ]);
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
                if (chain.style?.color) {
                    layer.pathOptions = {
                        ...layer.pathOptions,
                        color: chain.style.color,
                    };
                }
                layers.push(layer);
            }
        }
    }
    return layers;
}

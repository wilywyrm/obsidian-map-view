import { requestUrl } from 'obsidian';
import type MapViewPlugin from '../main';
import { GeoSearcher } from '../geosearch';
import type { GeocodeCache } from './geocodeCache';
import type { RateLimitQueue } from './rateLimitQueue';
import type { GeocodeResult, GeocodedAddress, ResolvedContext } from './types';

/**
 * Photon's GeoJSON `Feature` payload — only the fields we consume are typed
 * here; everything else is left `unknown` to avoid pretending we understand
 * the rest of the response shape.
 */
interface PhotonFeature {
    geometry?: { coordinates?: number[] };
    properties?: {
        name?: string;
        street?: string;
        housenumber?: string;
        city?: string;
        country?: string;
    };
}

const PHOTON_USER_AGENT = 'obsidian-map-view/place-detection';

/**
 * Synthesize an importance score from rank order. The top hit always wins with
 * 1.0; each subsequent hit decays by 0.1 with a floor of 0 so the scores stay
 * compatible with the existing ambiguity threshold (`raw - second`).
 */
function rankImportance(rank: number): number {
    return Math.max(0, 1.0 - 0.1 * rank);
}

/**
 * Geocoder dispatches forward-geocoding queries to either OpenStreetMap (via
 * Map View's existing `GeoSearcher`) or a Photon endpoint, applies a resolved
 * `_placecontext.md` cascade plus optional per-annotation overrides, and
 * memoises successful results in a persistent cache. All network calls go
 * through the shared rate-limit queue — never in parallel.
 */
export class Geocoder {
    constructor(
        private plugin: MapViewPlugin,
        private cache: GeocodeCache,
        private queue: RateLimitQueue,
    ) {}

    /**
     * Look up coordinates for `query`. Optional `context` is the cascade
     * resolved from `_placecontext.md` files; `perAnnotationOverride` carries
     * URI-style overrides from a manual link.
     *
     * Returns `null` for: missing OSM email pre-flight, provider error, empty
     * result set, or any uncaught exception. Returning `null` is the only
     * failure signal — callers may surface a `Notice` based on settings.
     */
    async geocode(
        query: string,
        context?: ResolvedContext,
        perAnnotationOverride?: Partial<ResolvedContext>,
    ): Promise<GeocodeResult | null> {
        const normalized = query.toLowerCase().trim().replace(/\s+/g, ' ');

        // Per-annotation `query` is an absolute override; otherwise append the
        // resolved cascade so the most-specific phrase still leads.
        let effectiveQuery: string;
        if (perAnnotationOverride?.query) {
            effectiveQuery = perAnnotationOverride.query;
        } else if (context?.query) {
            effectiveQuery = `${normalized}, ${context.query}`;
        } else {
            effectiveQuery = normalized;
        }

        const cc = perAnnotationOverride?.countrycodes ?? context?.countrycodes;
        const vb = perAnnotationOverride?.viewbox ?? context?.viewbox;

        // Cache key includes structured params so the same place resolved under
        // different scopes (e.g. global vs. country-restricted) is cached
        // separately rather than collapsing into a single ambiguous entry.
        const cacheKey =
            effectiveQuery +
            (cc ? `|cc:${cc}` : '') +
            (vb ? `|vb:${vb.join(',')}` : '');

        const cached = this.cache.get(cacheKey);
        if (cached) {
            return { ...cached, provider: 'cache' };
        }

        const settings = this.plugin.settings;

        // OSM Nominatim requires identifying contact info per its usage policy;
        // refuse to dispatch until the user has supplied one.
        if (
            settings.placeDetectionProvider === 'osm' &&
            settings.osmUser.trim() === ''
        ) {
            return null;
        }

        let result: GeocodeResult | null = null;
        try {
            result = await this.queue.enqueue(() =>
                settings.placeDetectionProvider === 'osm'
                    ? this.geocodeOsm(effectiveQuery, cc, vb)
                    : this.geocodePhoton(effectiveQuery, cc, vb),
            );
        } catch {
            return null;
        }

        if (result) {
            this.cache.set(cacheKey, result);
        }
        return result;
    }

    /**
     * OpenStreetMap path via the existing `GeoSearcher` wrapper, which already
     * encapsulates the Nominatim email policy and result mapping. `GeoSearcher`
     * does not expose Nominatim's `countrycodes`/`viewbox` parameters or its
     * `importance` scores, so we (a) splice the structured constraints into the
     * query string as a hint and (b) synthesize rank-based importance scores —
     * the top hit gets 1.0 and the second's score lives in `rawSecondImportance`
     * for downstream ambiguity comparison.
     */
    private async geocodeOsm(
        query: string,
        countrycodes: string | undefined,
        viewbox: [number, number, number, number] | undefined,
    ): Promise<GeocodeResult | null> {
        try {
            const searcher = new GeoSearcher(
                this.plugin.app,
                this.plugin.settings,
            );
            const fullQuery = [
                query,
                countrycodes ? `(cc=${countrycodes})` : '',
                viewbox ? `(viewbox=${viewbox.join(',')})` : '',
            ]
                .filter(Boolean)
                .join(' ');
            const results = await searcher.search(fullQuery, null);
            if (!results || results.length === 0) return null;

            const top = results[0];
            return {
                query,
                lat: top.location.lat,
                lng: top.location.lng,
                importance: rankImportance(0),
                address: { displayName: top.name },
                provider: 'osm',
                rawSecondImportance:
                    results.length > 1 ? rankImportance(1) : undefined,
            };
        } catch {
            return null;
        }
    }

    /**
     * Photon path via `requestUrl` (not `fetch`, so we go through Obsidian's
     * CORS-exempt request layer). Importance is synthesized the same way as
     * the OSM path so downstream uncertainty math stays provider-agnostic.
     *
     * Photon coordinates are GeoJSON order `[lng, lat]`, not `[lat, lng]`.
     */
    private async geocodePhoton(
        query: string,
        countrycodes: string | undefined,
        viewbox: [number, number, number, number] | undefined,
    ): Promise<GeocodeResult | null> {
        try {
            const settings = this.plugin.settings;
            let url =
                `${settings.placeDetectionPhotonUrl}/api/?q=` +
                `${encodeURIComponent(query)}&limit=5&lang=en`;
            if (countrycodes) {
                url += `&countrycodes=${encodeURIComponent(countrycodes)}`;
            }
            if (viewbox) {
                url += `&bbox=${viewbox.join(',')}`;
            }
            const response = await requestUrl({
                url,
                headers: { 'User-Agent': PHOTON_USER_AGENT },
            });
            if (response.status < 200 || response.status >= 300) return null;

            const body = response.json as { features?: PhotonFeature[] };
            const features = body?.features;
            if (!Array.isArray(features) || features.length === 0) return null;

            const top = features[0];
            const coords = top.geometry?.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) return null;
            const [lng, lat] = coords;
            if (typeof lat !== 'number' || typeof lng !== 'number') return null;

            const props = top.properties ?? {};
            const address: GeocodedAddress = {
                housenumber: props.housenumber,
                road: props.street,
                city: props.city,
                country: props.country,
                displayName: [
                    props.name,
                    props.street,
                    props.city,
                    props.country,
                ]
                    .filter((part): part is string => Boolean(part))
                    .join(', '),
            };

            return {
                query,
                lat,
                lng,
                importance: rankImportance(0),
                address,
                provider: 'photon',
                rawSecondImportance:
                    features.length > 1 ? rankImportance(1) : undefined,
            };
        } catch {
            return null;
        }
    }
}

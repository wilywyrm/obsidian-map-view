import { requestUrl } from 'obsidian';
import type MapViewPlugin from '../main';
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
        // Photon ships an `extent` bbox on places that have one (countries,
        // regions, cities). Order matches GeoJSON bbox:
        // `[minLon, minLat, maxLon, maxLat]`.
        extent?: number[];
    };
}

/**
 * Nominatim `/search` result item — only the fields we read are typed. All
 * lat/lon values are stringly-encoded by Nominatim and must be `parseFloat`'d
 * before use.
 */
interface NominatimResult {
    lat: string;
    lon: string;
    display_name: string;
    // Nominatim's ordering is `[minLat, maxLat, minLon, maxLon]` — note the
    // axes are swapped relative to GeoJSON bbox.
    boundingbox?: string[];
    address?: {
        house_number?: string;
        road?: string;
        city?: string;
        town?: string;
        village?: string;
        hamlet?: string;
        country?: string;
    };
}

const PHOTON_USER_AGENT = 'obsidian-map-view/place-detection';
const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const MAX_CANDIDATES = 5;

/**
 * Geocoder dispatches forward-geocoding queries to either OpenStreetMap
 * Nominatim (via direct `requestUrl` so we own every URL parameter — the
 * project's `GeoSearcher` wrapper hides `viewbox`, `bounded`, `countrycodes`,
 * `limit`, and the raw `boundingbox` response field we need for the spread
 * metric) or a Photon endpoint. It applies a resolved `_placecontext.md`
 * cascade plus optional per-annotation overrides, and memoises successful
 * results in a persistent cache. All network calls go through the shared
 * rate-limit queue — never in parallel.
 *
 * Uncertainty is signalled out-of-band as `spreadBboxAreaKm2`: the area in
 * km² of the bounding box that just encloses the top-N candidates' centres.
 * A tight cluster means the candidates broadly agree on a location; a vast
 * spread means the query is ambiguous (e.g. "Paris" could land in France or
 * Texas). The downstream `uncertaintyScorer` decides where the threshold
 * lies.
 */
export class Geocoder {
    /**
     * Session-scoped (NOT persisted) cache of context-query → derived bbox.
     * Context cascades typically name a country, city, or region whose bbox
     * we want to reuse as a viewbox constraint across many per-annotation
     * lookups within the same note. Storing `null` on failure prevents
     * retry storms for a context that simply does not resolve.
     */
    private _contextBboxCache = new Map<
        string,
        [number, number, number, number] | null
    >();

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

        // Per-annotation `query` is an absolute override (it came from a
        // user-authored URI like `[Foo](geo:?q=bar)`); otherwise append the
        // resolved cascade so the most-specific phrase still leads.
        const hasOverrideQuery = !!perAnnotationOverride?.query;
        let effectiveQuery: string;
        if (hasOverrideQuery) {
            effectiveQuery = perAnnotationOverride!.query!;
        } else if (context?.query) {
            effectiveQuery = `${normalized}, ${context.query}`;
        } else {
            effectiveQuery = normalized;
        }

        const cc = perAnnotationOverride?.countrycodes ?? context?.countrycodes;

        // Viewbox resolution. An *explicit* viewbox (either from the
        // per-annotation override or from the resolved context) acts as a
        // hard filter via `bounded=1` — the user has effectively said
        // "restrict to this box". A viewbox *derived* from the context's
        // text query (e.g. cascade says "Spain", we look up Spain's bbox) is
        // only a soft hint, so we omit `bounded`. The override-query case
        // skips derivation entirely: the user replaced the cascade query
        // with their own, so deriving a bbox from cascade text would
        // contradict their intent.
        const explicitViewbox =
            perAnnotationOverride?.viewbox ?? context?.viewbox;
        let viewbox: [number, number, number, number] | undefined;
        let bounded = false;
        if (explicitViewbox) {
            viewbox = explicitViewbox;
            bounded = true;
        } else if (!hasOverrideQuery && context?.query) {
            const derived = await this.resolveContextBbox(
                context.bboxQuery ?? context.query,
            );
            if (derived) {
                viewbox = derived;
                bounded = false;
            }
        }

        // Cache key includes structured params so the same place resolved
        // under different scopes (e.g. global vs. country-restricted, or
        // narrowed by different context boxes) is cached separately rather
        // than collapsing into a single ambiguous entry.
        const cacheKey =
            effectiveQuery.toLowerCase().trim() +
            (viewbox ? `|vb:${viewbox.join(',')}` : '') +
            (cc ? `|cc:${cc}` : '');

        const cached = this.cache.get(cacheKey);
        if (cached) {
            return { ...cached, provider: 'cache' };
        }

        const settings = this.plugin.settings;

        // OSM Nominatim requires identifying contact info per its usage
        // policy; refuse to dispatch until the user has supplied one.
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
                    ? this.geocodeOsm(effectiveQuery, cc, viewbox, bounded)
                    : this.geocodePhoton(effectiveQuery, cc, viewbox),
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
     * Resolve a context query (e.g. "Spain", "the Bay Area") to a bounding
     * box usable as a viewbox constraint on subsequent `geocode()` calls.
     * Cached per session in `_contextBboxCache`; the first call within a
     * session funnels through the rate-limit queue, later calls return
     * synchronously without touching the queue at all.
     *
     * Returns `[west, south, east, north]` (GeoJSON bbox order) or `null`
     * if the context query did not resolve. The `null` is *also* cached so
     * we don't retry on every annotation in a long note when the cascade
     * names something unrecognisable.
     */
    async resolveContextBbox(
        contextQuery: string,
    ): Promise<[number, number, number, number] | null> {
        const key = contextQuery.toLowerCase().trim();
        if (this._contextBboxCache.has(key)) {
            return this._contextBboxCache.get(key) ?? null;
        }

        const settings = this.plugin.settings;
        // Same Nominatim pre-flight as `geocode()` — don't dispatch without
        // a contact email. Cache the `null` so the rest of the session
        // doesn't keep re-checking.
        if (
            settings.placeDetectionProvider === 'osm' &&
            settings.osmUser.trim() === ''
        ) {
            this._contextBboxCache.set(key, null);
            return null;
        }

        let bbox: [number, number, number, number] | null = null;
        try {
            bbox = await this.queue.enqueue(() =>
                settings.placeDetectionProvider === 'osm'
                    ? this.resolveContextBboxOsm(contextQuery)
                    : this.resolveContextBboxPhoton(contextQuery),
            );
        } catch {
            bbox = null;
        }
        this._contextBboxCache.set(key, bbox);
        return bbox;
    }

    /**
     * Build a Nominatim `/search` URL. `viewbox` (when present) is
     * serialised in Nominatim's documented order — `left,top,right,bottom`
     * which is `west,north,east,south` — distinct from the GeoJSON
     * `[west, south, east, north]` we carry around in memory.
     */
    private buildNominatimUrl(
        query: string,
        countrycodes: string | undefined,
        viewbox: [number, number, number, number] | undefined,
        bounded: boolean,
        limit: number,
    ): string {
        const settings = this.plugin.settings;
        const params: string[] = [
            `q=${encodeURIComponent(query)}`,
            'format=jsonv2',
            `limit=${limit}`,
            'addressdetails=1',
            'accept-language=en',
            `email=${encodeURIComponent(settings.osmUser)}`,
        ];
        if (countrycodes) {
            params.push(`countrycodes=${encodeURIComponent(countrycodes)}`);
        }
        if (viewbox) {
            const [west, south, east, north] = viewbox;
            // Nominatim viewbox order: left,top,right,bottom.
            params.push(`viewbox=${west},${north},${east},${south}`);
            if (bounded) params.push('bounded=1');
        }
        return `${NOMINATIM_ENDPOINT}?${params.join('&')}`;
    }

    /**
     * OSM Nominatim path. Fetches up to `MAX_CANDIDATES` results so we can
     * compute the spread metric across all of them; the top hit drives the
     * returned coordinates and address.
     */
    private async geocodeOsm(
        query: string,
        countrycodes: string | undefined,
        viewbox: [number, number, number, number] | undefined,
        bounded: boolean,
    ): Promise<GeocodeResult | null> {
        try {
            const url = this.buildNominatimUrl(
                query,
                countrycodes,
                viewbox,
                bounded,
                MAX_CANDIDATES,
            );
            const response = await requestUrl({
                url,
                headers: { 'User-Agent': PHOTON_USER_AGENT },
            });
            if (response.status < 200 || response.status >= 300) return null;
            const body = response.json as NominatimResult[] | undefined;
            if (!Array.isArray(body) || body.length === 0) return null;

            const top = body[0];
            const lat = parseFloat(top.lat);
            const lng = parseFloat(top.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

            const spreadBboxAreaKm2 = computeSpreadKm2(
                body.map((r) => parseFloat(r.lat)),
                body.map((r) => parseFloat(r.lon)),
            );

            const addr = top.address ?? {};
            const address: GeocodedAddress = {
                housenumber: addr.house_number,
                road: addr.road,
                city: addr.city ?? addr.town ?? addr.village ?? addr.hamlet,
                country: addr.country,
                displayName: top.display_name,
            };

            return {
                query,
                lat,
                lng,
                spreadBboxAreaKm2,
                address,
                provider: 'osm',
            };
        } catch {
            return null;
        }
    }

    /**
     * Nominatim-backed context bbox lookup. We pull the top result's
     * `boundingbox` (Nominatim ordering: `[minLat, maxLat, minLon,
     * maxLon]`) and rewrite it into the GeoJSON-order tuple
     * `[west, south, east, north]` we carry on `ResolvedContext.viewbox`.
     */
    private async resolveContextBboxOsm(
        query: string,
    ): Promise<[number, number, number, number] | null> {
        try {
            // No viewbox/countrycodes/bounded for the context lookup itself
            // — we *are* trying to discover the bbox, so constraining it
            // would be circular. `limit=1` is enough; we only need the top
            // hit's `boundingbox`.
            const url = this.buildNominatimUrl(
                query,
                undefined,
                undefined,
                false,
                1,
            );
            const response = await requestUrl({
                url,
                headers: { 'User-Agent': PHOTON_USER_AGENT },
            });
            if (response.status < 200 || response.status >= 300) return null;
            const body = response.json as NominatimResult[] | undefined;
            if (!Array.isArray(body) || body.length === 0) return null;
            const bb = body[0].boundingbox;
            if (!Array.isArray(bb) || bb.length < 4) return null;
            const minLat = parseFloat(bb[0]);
            const maxLat = parseFloat(bb[1]);
            const minLon = parseFloat(bb[2]);
            const maxLon = parseFloat(bb[3]);
            if (
                !Number.isFinite(minLat) ||
                !Number.isFinite(maxLat) ||
                !Number.isFinite(minLon) ||
                !Number.isFinite(maxLon)
            ) {
                return null;
            }
            return [minLon, minLat, maxLon, maxLat];
        } catch {
            return null;
        }
    }

    /**
     * Photon path via `requestUrl` (not `fetch`, so we go through
     * Obsidian's CORS-exempt request layer). Photon already accepts the
     * GeoJSON-order `[minLon, minLat, maxLon, maxLat]` bbox, so the
     * viewbox is forwarded unchanged. Spread is computed across all
     * returned feature centres.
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
                `${encodeURIComponent(query)}&limit=${MAX_CANDIDATES}&lang=en`;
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

            const lats: number[] = [];
            const lons: number[] = [];
            for (const feat of features) {
                const c = feat.geometry?.coordinates;
                if (
                    Array.isArray(c) &&
                    c.length >= 2 &&
                    typeof c[0] === 'number' &&
                    typeof c[1] === 'number'
                ) {
                    lons.push(c[0]);
                    lats.push(c[1]);
                }
            }
            const spreadBboxAreaKm2 = computeSpreadKm2(lats, lons);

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
                spreadBboxAreaKm2,
                address,
                provider: 'photon',
            };
        } catch {
            return null;
        }
    }

    /**
     * Photon-backed context bbox lookup. Photon's
     * `properties.extent` is already in GeoJSON bbox order so we forward
     * it unchanged.
     */
    private async resolveContextBboxPhoton(
        query: string,
    ): Promise<[number, number, number, number] | null> {
        try {
            const settings = this.plugin.settings;
            const url =
                `${settings.placeDetectionPhotonUrl}/api/?q=` +
                `${encodeURIComponent(query)}&limit=1&lang=en`;
            const response = await requestUrl({
                url,
                headers: { 'User-Agent': PHOTON_USER_AGENT },
            });
            if (response.status < 200 || response.status >= 300) return null;
            const body = response.json as { features?: PhotonFeature[] };
            const features = body?.features;
            if (!Array.isArray(features) || features.length === 0) return null;
            const extent = features[0].properties?.extent;
            if (!Array.isArray(extent) || extent.length < 4) return null;
            const [minLon, minLat, maxLon, maxLat] = extent;
            if (
                typeof minLon !== 'number' ||
                typeof minLat !== 'number' ||
                typeof maxLon !== 'number' ||
                typeof maxLat !== 'number'
            ) {
                return null;
            }
            return [minLon, minLat, maxLon, maxLat];
        } catch {
            return null;
        }
    }
}

/**
 * Bounding-box area in km² of the rectangle that just encloses the supplied
 * lat/lon pairs. Uses a flat ≈111 km / degree approximation — fine for the
 * "is this ambiguous?" yes/no question we're answering; we are not doing
 * geodesy. Single point (or fewer) collapses to 0 by convention so the
 * downstream uncertainty check treats it as confident.
 */
function computeSpreadKm2(lats: number[], lons: number[]): number {
    const cleanLats = lats.filter(Number.isFinite);
    const cleanLons = lons.filter(Number.isFinite);
    if (cleanLats.length <= 1 || cleanLons.length <= 1) return 0;
    const latRange = Math.max(...cleanLats) - Math.min(...cleanLats);
    const lonRange = Math.max(...cleanLons) - Math.min(...cleanLons);
    return latRange * lonRange * 111 * 111;
}

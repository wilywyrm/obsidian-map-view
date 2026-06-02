// Data flow: note text → DetectedPlace[] → AnnotationCandidate[] → [Name, Address](geo:lat,lng)

export type Span = {
    start: number;
    end: number;
};

export type DetectionSource = 'manualLink' | 'visitProse' | 'compromise';

/**
 * Optional fields (query, useCascade, countrycodes, viewbox) are populated
 * by manualLink source to carry URI-param overrides to the geocoder
 */
export type DetectedPlace = {
    name: string;
    span: Span;
    source: DetectionSource;
    confidence: number;
    query?: string;
    useCascade?: boolean;
    countrycodes?: string;
    viewbox?: [number, number, number, number];
};

export type GeocodedAddress = {
    housenumber?: string;
    road?: string;
    city?: string;
    country?: string;
    displayName?: string;
};

export type PlaceContextValue = {
    query?: string;
    countrycodes?: string;
    viewbox?: [number, number, number, number];
};

/**
 * The cascade-resolved context handed to `Geocoder.geocode`. `query` is the
 * full inner-first concatenation used as a search-hint suffix. `bboxQuery`
 * is the *raw* innermost non-empty context string (note frontmatter if
 * present, otherwise the deepest folder context's `query`) — kept separate
 * so `resolveContextBbox` can geocode just the most-specific scope and
 * return a tight bounding box, instead of widening the bbox by feeding it
 * the full cascaded phrase.
 */
export interface ResolvedContext {
    query?: string;
    bboxQuery?: string;
    countrycodes?: string;
    viewbox?: [number, number, number, number];
}

export type GeocodeResult = {
    query: string;
    lat: number;
    lng: number;
    address: GeocodedAddress;
    provider: 'osm' | 'photon' | 'cache';
    spreadBboxAreaKm2: number;
};

export type UncertaintyReason = 'ambiguous' | null;

export type StructuralDetectionResult = {
    places: DetectedPlace[];
    emphasisSpans: Span[];
};

export type AnnotationCandidate = {
    place: DetectedPlace;
    geocode: GeocodeResult | null;
    uncertainty: UncertaintyReason;
    skipReason?:
        | 'inExclusionZone'
        | 'alreadyAnnotated'
        | 'duplicateInNote'
        | 'noGeocodeMatch';
};

/**
 * Options for a detection run
 * cancellationToken: Token to signal cancellation of detection run
 */
export type DetectionRunOptions = {
    filePath: string;
    content: string;
    maxNoteChars: number;
    cancellationToken: { cancelled: boolean };
};

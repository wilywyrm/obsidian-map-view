// Data flow: note text → DetectedPlace[] → AnnotationCandidate[] → [Name, Address](geo:lat,lng)

export type Span = {
    start: number;
    end: number;
};

export type DetectionSource =
    | 'list'
    | 'bold'
    | 'markdownLink'
    | 'manualLink'
    | 'visitProse'
    | 'compromise';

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

export type ResolvedContext = PlaceContextValue;

export type GeocodeResult = {
    query: string;
    lat: number;
    lng: number;
    importance: number;
    address: GeocodedAddress;
    provider: 'osm' | 'photon' | 'cache';
    /** Secondary importance score from provider, used for tie-breaking */
    rawSecondImportance?: number;
};

export type UncertaintyReason = 'ambiguous' | 'low-importance' | null;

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

/**
 * Inline haversine distance calculation and distance formatting.
 * No npm dependencies — formula is public domain math.
 * v2 may add a units parameter to formatDistance.
 */

/**
 * Compute the great-circle distance between two lat/lng points in meters.
 * Uses the haversine formula (accurate to ~0.5% for typical distances).
 */
export function haversineDistanceMeters(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number,
): number {
    const R = 6371000; // Earth radius in metres
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Format a distance in metres as a human-readable string.
 * v1: km/m only (M5 decision — no units toggle).
 * v2 may add a `units: 'km' | 'miles'` parameter.
 *
 * @example formatDistance(850)   → "850 m"
 * @example formatDistance(3148)  → "3.1 km"
 */
export function formatDistance(meters: number): string {
    if (meters < 1000) {
        return `${Math.round(meters)} m`;
    }
    return `${(meters / 1000).toFixed(1)} km`;
}

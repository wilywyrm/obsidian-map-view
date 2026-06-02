import type { GeocodeResult, UncertaintyReason } from './types';

export function scoreUncertainty(
    result: GeocodeResult | null,
    maxSpreadKm2: number,
): UncertaintyReason {
    if (result === null) return null;
    if (result.spreadBboxAreaKm2 > maxSpreadKm2) return 'ambiguous';
    return null;
}

import type { GeocodeResult, UncertaintyReason } from './types';

export function scoreUncertainty(
    result: GeocodeResult | null,
    ambiguityThreshold: number,
    minImportance: number,
): UncertaintyReason {
    if (result === null) return null;
    if (result.importance < minImportance) return 'low-importance';
    if (
        result.rawSecondImportance !== undefined &&
        result.importance - result.rawSecondImportance < ambiguityThreshold
    ) {
        return 'ambiguous';
    }
    return null;
}

import type {
    ChainInfo,
    Segment,
    SidecarFeature,
    SidecarFeatureCollection,
} from 'src/mapRoute/types';

/**
 * Locate the body bounds of the maproute block containing lineStart.
 * `bodyStart` = char offset just after the opening fence's \n
 * `bodyEnd`   = char offset at the start of the closing ``` fence line (before its leading whitespace)
 * `closingFenceLine` = 0-based line number of the closing ``` line
 *
 * Returns null if the block can't be located (malformed or missing fences).
 */
export function findMapRouteBlockBounds(
    noteContent: string,
    lineStart: number,
): { bodyStart: number; bodyEnd: number; closingFenceLine: number } | null {
    const lines = noteContent.split('\n');
    // Find the ```maproute opening line at or after lineStart
    let openLine = -1;
    for (let i = lineStart; i < lines.length; i++) {
        if (lines[i].trim() === '```maproute') {
            openLine = i;
            break;
        }
    }
    if (openLine < 0) return null;
    // Find the closing ``` line after openLine
    let closeLine = -1;
    for (let i = openLine + 1; i < lines.length; i++) {
        if (lines[i].trim() === '```') {
            closeLine = i;
            break;
        }
    }
    if (closeLine < 0) return null;

    // Compute char offsets
    const linesBeforeBody = lines.slice(0, openLine + 1);
    const bodyStart =
        linesBeforeBody.join('\n').length + (openLine >= 0 ? 1 : 0);
    const linesBeforeClose = lines.slice(0, closeLine);
    const bodyEnd =
        linesBeforeClose.join('\n').length + (closeLine > 0 ? 1 : 0);

    return { bodyStart, bodyEnd, closingFenceLine: closeLine };
}

/**
 * Serialize the maproute block BODY (the text between fences) from chain info.
 * Each chain becomes one or two lines:
 *   Line 1: chain.rawLine (the "[A] --> [B] ..." text)
 *   Line 2: JSON.stringify(chain.inlineGeojson)  — ONLY if inlineGeojson is set
 *
 * Optional profile line goes first.
 *
 * Output always ends with a single \n.
 */
export function serializeBlockBody(
    chains: ChainInfo[],
    rawProfileLine: string | null,
): string {
    const out: string[] = [];
    if (rawProfileLine) out.push(rawProfileLine);
    for (const chain of chains) {
        out.push(chain.rawLine);
        if (chain.inlineGeojson) {
            out.push(JSON.stringify(chain.inlineGeojson));
        }
    }
    return out.join('\n') + '\n';
}

/**
 * Diff declared segments against existing fetched features (per chain).
 * Identity key: "${from}|${to}" (ordered pair).
 */
export function diffSegments(
    declared: Segment[],
    existing: SidecarFeature[],
): { missing: Segment[]; extra: SidecarFeature[] } {
    const existingKeys = new Set(
        existing.map((f) => `${f.properties.from}|${f.properties.to}`),
    );
    const declaredKeys = new Set(declared.map((s) => `${s.from}|${s.to}`));
    const missing = declared.filter(
        (s) => !existingKeys.has(`${s.from}|${s.to}`),
    );
    const extra = existing.filter(
        (f) => !declaredKeys.has(`${f.properties.from}|${f.properties.to}`),
    );
    return { missing, extra };
}

/** True if the FeatureCollection has properties.userModified === true. */
export function isUserModified(fc: SidecarFeatureCollection): boolean {
    return fc.properties?.userModified === true;
}

/** Compose a SidecarFeatureCollection from features. */
export function makeFeatureCollection(
    features: SidecarFeature[],
    userModified: boolean,
): SidecarFeatureCollection {
    return {
        type: 'FeatureCollection',
        features,
        properties: { userModified },
    };
}

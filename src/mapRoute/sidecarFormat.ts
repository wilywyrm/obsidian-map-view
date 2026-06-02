import type { Feature, FeatureCollection, LineString } from 'geojson';
import type {
    MapRouteBlock,
    Segment,
    SidecarFeature,
    SidecarFeatureCollection,
} from 'src/mapRoute/types';

/**
 * Find the sidecar geojson block immediately following a maproute block.
 * M1=positional: sidecar must start on the very next line after maproute's closing ```.
 * No blank line is allowed between them.
 *
 * @returns the parsed sidecar, or null if not found
 */
export function findSidecarForBlock(
    noteContent: string,
    mapRouteBlock: MapRouteBlock,
): {
    sidecarText: string;
    sidecarStartOffset: number;
    sidecarEndOffset: number;
    featureCollection: SidecarFeatureCollection;
} | null {
    // Find the end of the maproute block by scanning from lineStart
    const lines = noteContent.split('\n');
    let inBlock = false;
    let maprouteEndLine = -1;

    for (let i = mapRouteBlock.lineStart; i < lines.length; i++) {
        const line = lines[i];
        if (!inBlock && line.trim() === '```maproute') {
            inBlock = true;
        } else if (inBlock && line.trim() === '```') {
            maprouteEndLine = i;
            break;
        }
    }

    if (maprouteEndLine < 0) return null;

    // The next line (maprouteEndLine + 1) must start the sidecar %% comment or geojson block.
    // Allow optional %% comment lines (e.g., %% maproute-sidecar: ..., %% maproute-id: ...).
    let sidecarStartLine = maprouteEndLine + 1;
    if (sidecarStartLine >= lines.length) return null;

    // Skip optional %% comment lines (no blank line allowed between maproute and sidecar block)
    while (
        sidecarStartLine < lines.length &&
        lines[sidecarStartLine].startsWith('%%')
    ) {
        sidecarStartLine++;
    }

    if (
        sidecarStartLine >= lines.length ||
        lines[sidecarStartLine].trim() !== '```geojson'
    ) {
        return null; // no sidecar immediately following
    }

    // Find the end of the geojson block
    let sidecarEndLine = sidecarStartLine + 1;
    while (
        sidecarEndLine < lines.length &&
        lines[sidecarEndLine].trim() !== '```'
    ) {
        sidecarEndLine++;
    }
    if (sidecarEndLine >= lines.length) return null;

    // Extract geojson content (lines between the ```geojson opener and ``` closer)
    const geojsonLines = lines.slice(sidecarStartLine + 1, sidecarEndLine);
    const geojsonText = geojsonLines.join('\n');

    let featureCollection: SidecarFeatureCollection;
    try {
        featureCollection = JSON.parse(geojsonText) as SidecarFeatureCollection;
    } catch {
        return null; // invalid JSON in sidecar
    }

    // Compute byte offsets in the original note content.
    // sidecarStartOffset points at the ```geojson opener line.
    // sidecarEndOffset points just past the closing ``` line (and its trailing newline).
    const sidecarStartOffset =
        lines.slice(0, sidecarStartLine).join('\n').length +
        (sidecarStartLine > 0 ? 1 : 0);
    const sidecarEndOffset =
        lines.slice(0, sidecarEndLine + 1).join('\n').length + 1;

    const sidecarText = lines
        .slice(sidecarStartLine, sidecarEndLine + 1)
        .join('\n');

    return {
        sidecarText,
        sidecarStartOffset,
        sidecarEndOffset,
        featureCollection,
    };
}

/**
 * Serialize a set of sidecar features into the text that gets written to the note.
 * Includes an informational comment and the geojson block.
 */
export function serializeSidecar(
    features: SidecarFeature[],
    blockId: string,
    tags: string[],
    userModified: boolean,
): string {
    const featureCollection: SidecarFeatureCollection = {
        type: 'FeatureCollection',
        features,
        properties: { userModified },
    };

    const tagsLine =
        tags.length > 0
            ? tags.map((t) => `tag:${t.replace(/^#/, '')}`).join(' ') + '\n'
            : '';

    return (
        `%% maproute-sidecar: do not edit manually (will be regenerated). Set userModified=true in properties to protect.\n` +
        `%% maproute-id: ${blockId}\n` +
        '```geojson\n' +
        JSON.stringify(featureCollection, null, 2) +
        '\n' +
        '```\n' +
        tagsLine
    );
}

/**
 * Diff declared segments against existing sidecar features.
 * Returns which segments are missing from the sidecar, and which features are extra.
 * Identity key: "${from}|${to}" — ordered pair (A→B ≠ B→A per MINOR-13).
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

/**
 * Check if the sidecar has been manually modified by the user.
 * When true, the sidecar should not be overwritten without user confirmation.
 */
export function isUserModified(
    featureCollection: SidecarFeatureCollection,
): boolean {
    return featureCollection.properties?.userModified === true;
}

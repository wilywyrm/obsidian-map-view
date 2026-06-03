import type { TFile } from 'obsidian';
import type {
    BracketName,
    Segment,
    ChainInfo,
    MapRouteBlock,
    SidecarFeatureCollection,
} from 'src/mapRoute/types';
import {
    INVALID_ARROW_VARIANT_PATTERN,
    PROFILE_LINE_PATTERN,
} from 'src/mapRoute/regex';

/**
 * Pure parser for a maproute fenced code block body.
 *
 * Decision lockings:
 * - M1 (positional blockId): `${sourceFile.path}:${lineStart}`
 * - M4 (silently ignore profile): a `profile:` line is captured into
 *   `rawProfileLine` but is never an error — foot is hardcoded at fetch time.
 * - Multi-chain: any number of chain lines (`[A] --> [B]`) are supported.
 *   Each chain may have an inline GeoJSON FeatureCollection on the line
 *   immediately below it; if so the JSON is attached to that chain.
 *
 * The `content` parameter is the BLOCK BODY (between the ``` fences). Tags
 * (which live below the closing fence in the source markdown) are populated by
 * the caller from the MAPROUTE_BLOCK_PATTERN match groups, so this parser
 * always returns an empty `tags` array.
 */
export function parseMapRoute(
    content: string,
    sourceFile: TFile,
    lineStart: number,
): MapRouteBlock {
    const blockId = `${sourceFile.path}:${lineStart}`;
    const parseErrors: string[] = [];
    const chains: ChainInfo[] = [];
    const tags: string[] = [];
    let rawProfileLine: string | null = null;

    const rawLines = content.split('\n');
    const lineEnd = lineStart + rawLines.length;

    let i = 0;
    while (i < rawLines.length) {
        const trimmed = rawLines[i].trim();
        if (!trimmed) {
            i++;
            continue;
        }

        // M4: silently capture profile line; never an error.
        if (PROFILE_LINE_PATTERN.test(trimmed)) {
            rawProfileLine = rawLines[i].trimEnd();
            i++;
            continue;
        }

        // Reject `-foot->`, `-bike->`, `--label->`, etc. before checking `-->`
        // because the invalid variant also contains `->` as a substring.
        if (INVALID_ARROW_VARIANT_PATTERN.test(trimmed)) {
            parseErrors.push('invalid-arrow-variant');
            i++;
            continue;
        }

        if (trimmed.includes('-->')) {
            const rawLine = rawLines[i].trimEnd();
            let chainText = trimmed;
            let style: { color: string } | undefined;
            const colorMatch = chainText.match(
                /^(?<chain>.*?)\s*:::(?<color>\S+)\s*$/u,
            );
            if (colorMatch?.groups?.color && colorMatch.groups.chain) {
                style = { color: colorMatch.groups.color };
                chainText = colorMatch.groups.chain.trimEnd();
            }
            const segments = parseChainSegments(chainText);
            const chain: ChainInfo = {
                rawLine,
                segments,
                inlineGeojson: null,
                lineIndexInBody: i,
                ...(style ? { style } : {}),
            };

            // Look at the next non-empty line — if it's a JSON FeatureCollection, attach it.
            let j = i + 1;
            while (j < rawLines.length && !rawLines[j].trim()) j++;
            if (j < rawLines.length) {
                const nextTrim = rawLines[j].trim();
                if (
                    nextTrim.startsWith('{') &&
                    nextTrim.includes('"FeatureCollection"')
                ) {
                    try {
                        chain.inlineGeojson = JSON.parse(
                            nextTrim,
                        ) as SidecarFeatureCollection;
                        i = j; // consumed the JSON line too
                    } catch {
                        /* leave inlineGeojson null */
                    }
                }
            }
            chains.push(chain);
            i++;
            continue;
        }

        // Unknown line — skip (could be stray JSON, comment, etc.)
        i++;
    }

    return {
        chains,
        tags,
        rawProfileLine,
        sourceFile,
        lineStart,
        lineEnd,
        blockId,
        parseErrors,
    };
}

function parseChainSegments(line: string): Segment[] {
    const parts = line.split(/\s*-->\s*/u);
    const endpoints: BracketName[] = [];
    for (const part of parts) {
        const t = part.trim();
        if (!t) continue;
        const m = t.match(/^\[(?<name>[^\[\]\n]+)\]$/u);
        if (m?.groups?.name) {
            endpoints.push(m.groups.name.trim() as BracketName);
        }
    }
    const segments: Segment[] = [];
    for (let k = 0; k < endpoints.length - 1; k++) {
        const seg: Segment = { from: endpoints[k], to: endpoints[k + 1] };
        if (seg.from === seg.to) seg.selfLoop = true;
        segments.push(seg);
    }
    return segments;
}

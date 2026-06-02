import type { TFile } from 'obsidian';
import type { BracketName, Segment, MapRouteBlock } from 'src/mapRoute/types';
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
 * - M6 (single chain per block): if more than one non-empty line contains a
 *   `-->` arrow, `parseErrors` gains `'multi-chain-not-supported'` and
 *   `segments` is returned empty. The caller is responsible for surfacing the
 *   notice text to the user — this function does no I/O and fires no Notices.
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
    const segments: Segment[] = [];
    const tags: string[] = [];
    let rawProfileLine: string | null = null;

    const rawLines = content.split('\n');
    const lineEnd = lineStart + rawLines.length;

    let arrowLineCount = 0;
    let chainLine: string | null = null;

    for (const rawLine of rawLines) {
        const line = rawLine.trim();
        if (!line) continue;

        // M4: silently capture profile line; never an error.
        if (PROFILE_LINE_PATTERN.test(line)) {
            rawProfileLine = line;
            continue;
        }

        // Reject `-foot->`, `-bike->`, `--label->`, etc. before checking `-->`
        // because the invalid variant also contains `->` as a substring.
        if (INVALID_ARROW_VARIANT_PATTERN.test(line)) {
            parseErrors.push('invalid-arrow-variant');
            continue;
        }

        if (line.includes('-->')) {
            arrowLineCount++;
            if (arrowLineCount > 1) {
                // M6: more than one chain line — refuse to parse anything.
                parseErrors.push('multi-chain-not-supported');
                return {
                    segments: [],
                    tags,
                    rawProfileLine,
                    sourceFile,
                    lineStart,
                    lineEnd,
                    blockId,
                    parseErrors,
                };
            }
            chainLine = line;
        }
    }

    if (chainLine) {
        const parts = chainLine.split(/\s*-->\s*/u);
        const endpoints: BracketName[] = [];
        for (const part of parts) {
            const trimmed = part.trim();
            if (!trimmed) continue;
            const match = trimmed.match(/^\[(?<name>[^\[\]\n]+)\]$/u);
            if (match?.groups?.name) {
                endpoints.push(match.groups.name.trim() as BracketName);
            }
        }
        for (let i = 0; i < endpoints.length - 1; i++) {
            const from = endpoints[i];
            const to = endpoints[i + 1];
            const segment: Segment = { from, to };
            if (from === to) segment.selfLoop = true;
            segments.push(segment);
        }
    }

    return {
        segments,
        tags,
        rawProfileLine,
        sourceFile,
        lineStart,
        lineEnd,
        blockId,
        parseErrors,
    };
}

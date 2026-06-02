import { App, TFile, TFolder } from 'obsidian';
import type { PlaceContextValue, ResolvedContext } from './types';

/**
 * Normalize a raw `placeContext` frontmatter value into a structured form.
 * - A string shorthand becomes `{ query: <string> }`.
 * - An object is passed through (trusting the user's frontmatter shape).
 * - `null` / `undefined` / non-objects yield `null` so callers can ignore them.
 */
function normalizePlaceContext(raw: unknown): PlaceContextValue | null {
    if (!raw) return null;
    if (typeof raw === 'string') return { query: raw };
    if (typeof raw === 'object') return raw as PlaceContextValue;
    return null;
}

/**
 * Read the `placeContext` frontmatter from a file via Obsidian's synchronous
 * metadata cache. Never touches the vault adapter directly.
 */
function readContextFromFile(file: TFile, app: App): PlaceContextValue | null {
    const cache = app.metadataCache.getFileCache(file);
    return normalizePlaceContext(cache?.frontmatter?.placeContext);
}

/**
 * Build the chain of folder paths from the vault root down to (and including)
 * the given parent folder. The root folder is represented as the empty
 * string, so the returned array always contains at least `['']`.
 *
 * Example: parent.path === 'travel/europe' → ['', 'travel', 'travel/europe'].
 */
function folderChainPaths(parent: TFolder | null | undefined): string[] {
    const result: string[] = [''];
    const parentPath = parent?.path ?? '';
    if (parentPath === '') return result;
    const segments = parentPath.split('/').filter((s) => s.length > 0);
    let acc = '';
    for (const seg of segments) {
        acc = acc === '' ? seg : `${acc}/${seg}`;
        result.push(acc);
    }
    return result;
}

/**
 * Merge two comma-separated query strings with case-insensitive token-level
 * dedup. `inner` is preserved verbatim (order, casing, and any internal
 * repeats kept intact); each outer part is appended only if its lowercase
 * form is not already present in the running seen-set. The seen-set is
 * updated after each admitted outer part, so an outer string with its own
 * internal duplicates contributes each token at most once.
 *
 * Used by `resolveContext` to layer cascading folder contexts without
 * re-stating jurisdictions the note already names — e.g. inner "Tokyo, Japan"
 * + outer "Japan" stays "Tokyo, Japan".
 */
function mergeQueryStrings(inner: string, outer: string): string {
    const splitParts = (s: string): string[] =>
        s
            .split(',')
            .map((p) => p.trim())
            .filter((p) => p.length > 0);
    const innerParts = splitParts(inner);
    const outerParts = splitParts(outer);
    const seen = new Set<string>(innerParts.map((p) => p.toLowerCase()));
    const merged = [...innerParts];
    for (const part of outerParts) {
        const key = part.toLowerCase();
        if (!seen.has(key)) {
            merged.push(part);
            seen.add(key);
        }
    }
    return merged.join(', ');
}

/**
 * Resolve the geocoding context cascade for a note:
 * 1. Walk from `file.parent` upward to the vault root, collecting
 *    `_placecontext.md` contexts in **deepest-first** order (most-specific
 *    folder first).
 * 2. Merge folder contexts deepest-first via `mergeQueryStrings`: the first
 *    non-empty folder query is the initial inner; each shallower folder is
 *    layered on as the outer. `countrycodes` / `viewbox` use
 *    **innermost-wins** (deepest folder beats shallower).
 * 3. Layer the note's own `placeContext` frontmatter as the absolute
 *    innermost: `query` is merged with the folder query, `countrycodes` /
 *    `viewbox` override the folder values when present.
 * 4. `bboxQuery` is the *raw* innermost context string — the note's own
 *    `query` if non-empty, otherwise the deepest folder context's individual
 *    `query` (not the merged folder phrase). Feeds `resolveContextBbox` so
 *    the bounding box reflects only the most-specific scope.
 */
export async function resolveContext(
    file: TFile,
    app: App,
): Promise<ResolvedContext> {
    const folderLayers: PlaceContextValue[] = [];
    const folderPathsDeepestFirst = folderChainPaths(file.parent).reverse();
    for (const folderPath of folderPathsDeepestFirst) {
        const ctxPath =
            folderPath === ''
                ? '_placecontext.md'
                : `${folderPath}/_placecontext.md`;
        const ctxFile = app.vault.getAbstractFileByPath(ctxPath);
        if (ctxFile instanceof TFile) {
            const ctx = readContextFromFile(ctxFile, app);
            if (ctx) folderLayers.push(ctx);
        }
    }

    let folderQuery = '';
    let folderCountrycodes: string | undefined;
    let folderViewbox: [number, number, number, number] | undefined;
    let deepestFolderQuery: string | undefined;
    for (const layer of folderLayers) {
        const layerQuery = layer.query?.trim() ?? '';
        if (layerQuery) {
            if (deepestFolderQuery === undefined) {
                deepestFolderQuery = layerQuery;
                folderQuery = layerQuery;
            } else {
                folderQuery = mergeQueryStrings(folderQuery, layerQuery);
            }
        }
        if (
            folderCountrycodes === undefined &&
            layer.countrycodes !== undefined
        ) {
            folderCountrycodes = layer.countrycodes;
        }
        if (folderViewbox === undefined && layer.viewbox !== undefined) {
            folderViewbox = layer.viewbox;
        }
    }

    const noteCtx = readContextFromFile(file, app);
    const noteQuery = noteCtx?.query?.trim() ?? '';

    let fullQuery = '';
    if (noteQuery && folderQuery) {
        fullQuery = mergeQueryStrings(noteQuery, folderQuery);
    } else if (noteQuery) {
        fullQuery = noteQuery;
    } else if (folderQuery) {
        fullQuery = folderQuery;
    }

    const countrycodes = noteCtx?.countrycodes ?? folderCountrycodes;
    const viewbox = noteCtx?.viewbox ?? folderViewbox;
    const bboxQuery = noteQuery || deepestFolderQuery;

    const resolved: ResolvedContext = {};
    if (fullQuery) resolved.query = fullQuery;
    if (bboxQuery) resolved.bboxQuery = bboxQuery;
    if (countrycodes !== undefined) resolved.countrycodes = countrycodes;
    if (viewbox !== undefined) resolved.viewbox = viewbox;
    return resolved;
}

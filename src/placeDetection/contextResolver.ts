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
 * Resolve the geocoding context cascade for a note:
 * 1. Walk from the vault root down to `file.parent`.
 * 2. For each folder, look up `${folder.path}/_placecontext.md` (or just
 *    `_placecontext.md` at the root) and read its `placeContext` frontmatter.
 * 3. Layer the active note's own `placeContext` frontmatter as the innermost.
 *
 * Merge rules:
 * - `query` strings are concatenated inner-first, joined with `, ` so the
 *   most-specific scope leads the resulting search phrase.
 * - `countrycodes` and `viewbox` inherit from outer layers only when no inner
 *   layer sets them; the innermost non-undefined value wins.
 */
export async function resolveContext(
    file: TFile,
    app: App,
): Promise<ResolvedContext> {
    const layers: PlaceContextValue[] = [];

    for (const folderPath of folderChainPaths(file.parent)) {
        const ctxPath =
            folderPath === ''
                ? '_placecontext.md'
                : `${folderPath}/_placecontext.md`;
        const ctxFile = app.vault.getAbstractFileByPath(ctxPath);
        if (ctxFile instanceof TFile) {
            const ctx = readContextFromFile(ctxFile, app);
            if (ctx) layers.push(ctx);
        }
    }

    const noteCtx = readContextFromFile(file, app);
    if (noteCtx) layers.push(noteCtx);

    const merged: ResolvedContext = {};
    const queries: string[] = [];
    // Walk innermost → outermost so inner queries lead and inner structured
    // fields are picked up first.
    for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i];
        if (layer.query) queries.push(layer.query);
        if (
            merged.countrycodes === undefined &&
            layer.countrycodes !== undefined
        ) {
            merged.countrycodes = layer.countrycodes;
        }
        if (merged.viewbox === undefined && layer.viewbox !== undefined) {
            merged.viewbox = layer.viewbox;
        }
    }
    if (queries.length > 0) merged.query = queries.join(', ');

    return merged;
}

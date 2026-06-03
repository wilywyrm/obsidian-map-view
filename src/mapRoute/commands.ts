import { Notice } from 'obsidian';
import type MapViewPlugin from 'src/main';
import { MAPROUTE_BLOCK_PATTERN } from 'src/mapRoute/regex';
import { parseMapRoute } from 'src/mapRoute/parser';
import {
    findMapRouteBlockBounds,
    serializeBlockBody,
    diffSegments,
    isUserModified,
    makeFeatureCollection,
} from 'src/mapRoute/sidecarFormat';
import { fetchSegmentsSequentially } from 'src/mapRoute/routeFetcher';
import { tryAcquire, release } from 'src/mapRoute/fetchLock';
import type { ResolvedSegment, SidecarFeature } from 'src/mapRoute/types';
import type { MarkerNameIndex } from 'src/mapRoute/markerNameIndex';
import type { MarkerResolver } from 'src/mapRoute/resolver';

/**
 * Session-only flag: true once the "no GraphHopper API key" Notice has been
 * shown for this plugin load. Resets on plugin unload (module re-import).
 */
let apiKeyNoticeShown = false;

/**
 * Register the single Trip Routes fetch command.
 *
 * M7=document-as-limitation: exactly ONE command is registered here.
 * No vault rename handler is wired up — sidecar reuse across renames
 * is documented as a known limitation in v1.
 */
export function registerMapRouteCommands(
    plugin: MapViewPlugin,
    index: MarkerNameIndex,
    resolver: MarkerResolver,
): void {
    plugin.addCommand({
        id: 'trip-routes-fetch-active-file',
        name: 'Trip Routes: Fetch routes in active note',
        callback: () => {
            void makeFetchRoutesCommand(plugin, index, resolver);
        },
    });
}

/**
 * The fetch-routes pipeline:
 *
 *   lock → read → match blocks → parse → resolve markers → diff inline geojson →
 *   fetch missing segments → serialize block body → write file → refresh maps →
 *   emit notices (batched).
 *
 * Decision lockings enforced here:
 *   M1=positional blockId: parser already encodes `${path}:${lineStart}`.
 *   M4=silently ignore profile lines: parser captures, we don't act.
 *   Multi-chain: multiple chains per block are valid; each chain is processed
 *     independently and gets its own inline geojson line.
 *   M7=no rename handler: this file registers exactly ONE command.
 */
async function makeFetchRoutesCommand(
    plugin: MapViewPlugin,
    index: MarkerNameIndex,
    resolver: MarkerResolver,
): Promise<void> {
    const file = plugin.app.workspace.getActiveFile();
    if (!file) {
        new Notice('Trip Routes: No active note.');
        return;
    }

    // Missing GraphHopper API key → emit a one-shot Notice (per session) and bail.
    // Without a key, calcRoute() would throw on every segment; users should fix the
    // config before re-running. Straight wiki-link polylines continue to render.
    if (!plugin.settings.routingGraphHopperApiKey) {
        if (!apiKeyNoticeShown) {
            apiKeyNoticeShown = true;
            new Notice(
                'Maproute blocks detected. Add a GraphHopper API key in Map View Settings → Routing to enable routed paths. Straight lines will be drawn in the meantime.',
                8000,
            );
        }
        return;
    }

    // Per-file in-progress lock. Concurrent runs on the same file would race
    // when writing the block body.
    if (!tryAcquire(file.path)) {
        new Notice('Trip Routes: Fetch already in progress for this file.');
        return;
    }

    try {
        const content = await plugin.app.vault.read(file);

        // Global regex: reset lastIndex before each matchAll to keep this idempotent.
        MAPROUTE_BLOCK_PATTERN.lastIndex = 0;
        const blockMatches = [...content.matchAll(MAPROUTE_BLOCK_PATTERN)];

        if (blockMatches.length === 0) {
            new Notice('Trip Routes: No maproute blocks found in this note.');
            return;
        }

        let totalFetched = 0;
        let totalSkipped = 0;
        let rateLimited = false;
        let newContent = content;
        const missingNames: string[] = [];

        for (const match of blockMatches) {
            const blockContent = match.groups?.content ?? '';
            const tagsStr = match.groups?.tags ?? '';
            const matchIndex = match.index ?? 0;
            // lineStart: 0-based line number of the ```maproute fence opener.
            const lineStart =
                newContent.substring(0, matchIndex).split('\n').length - 1;

            const block = parseMapRoute(blockContent, file, lineStart);

            // Surface parse errors and skip this block. Multi-chain is now
            // valid, so the only fatal error here is invalid-arrow-variant.
            if (block.parseErrors.includes('invalid-arrow-variant')) {
                new Notice(
                    'Trip Routes: Invalid arrow syntax detected. Use --> only.',
                );
                continue;
            }

            // Parse "tag:foo tag:bar" line that follows the closing fence.
            if (tagsStr) {
                const tagMatches = tagsStr.matchAll(/tag:([\w/-]+)/gu);
                for (const tm of tagMatches) block.tags.push('#' + tm[1]);
            }

            if (block.chains.length === 0) continue;

            // Track whether anything in this block actually changed (so we
            // know whether to re-serialize and clear the edge-promotion cache).
            let blockChanged = false;
            let blockHadFetches = false;

            for (const chain of block.chains) {
                // userModified protection: never overwrite a hand-edited
                // inline geojson. Per-chain check.
                if (
                    chain.inlineGeojson &&
                    isUserModified(chain.inlineGeojson)
                ) {
                    new Notice(
                        `Trip Routes: Inline geojson for chain at line ${lineStart + 1 + chain.lineIndexInBody + 1} has userModified=true. Skipping overwrite.`,
                    );
                    continue;
                }

                const existingFeatures: SidecarFeature[] =
                    chain.inlineGeojson?.features ?? [];

                // Self-loops are skipped at fetch time (parser flags them).
                const validSegments = chain.segments.filter((s) => !s.selfLoop);
                if (validSegments.length === 0) continue;

                // Resolve all endpoints up front. Missing markers → batched
                // notice at end of file (collected across all chains/blocks).
                const resolvedSegments: ResolvedSegment[] = [];
                let chainHasMissing = false;
                for (const seg of validSegments) {
                    const fromResolved = resolver.resolve(seg.from, index);
                    const toResolved = resolver.resolve(seg.to, index);
                    if (!fromResolved.marker) {
                        missingNames.push(seg.from);
                        chainHasMissing = true;
                        continue;
                    }
                    if (!toResolved.marker) {
                        missingNames.push(seg.to);
                        chainHasMissing = true;
                        continue;
                    }
                    resolvedSegments.push({
                        from: fromResolved.marker,
                        to: toResolved.marker,
                    });
                }

                // If any endpoint is missing, skip the entire chain.
                if (chainHasMissing) continue;
                if (resolvedSegments.length === 0) continue;

                // Diff against the existing inline geojson (ordered pair identity).
                const diff = diffSegments(validSegments, existingFeatures);

                // Resolved version of just the segments we still need to fetch.
                // We match by display name (extraName || basename) — same
                // identity the routeFetcher uses for `from`/`to` properties.
                const nameOf = (m: ResolvedSegment['from']): string =>
                    (m.extraName?.trim() || m.file.basename).trim();
                const segmentsToFetch: ResolvedSegment[] = [];
                for (const missSeg of diff.missing) {
                    const resolved = resolvedSegments.find(
                        (r) =>
                            nameOf(r.from) === missSeg.from &&
                            nameOf(r.to) === missSeg.to,
                    );
                    if (resolved) segmentsToFetch.push(resolved);
                }

                // Nothing to add and no stale features to prune → leave chain alone.
                if (segmentsToFetch.length === 0 && diff.extra.length === 0)
                    continue;

                const result = await fetchSegmentsSequentially(
                    segmentsToFetch,
                    plugin.settings,
                );
                totalFetched += result.fetched.length;
                totalSkipped += result.skipped.length;

                const hasRateLimit = result.skipped.some(
                    (s) => s.reason === 'rate-limit',
                );
                if (hasRateLimit) rateLimited = true;

                // Merge: keep all still-declared existing features, drop the
                // extras (declared but no longer referenced), append newly
                // fetched.
                const mergedFeatures: SidecarFeature[] = [
                    ...existingFeatures.filter(
                        (f) =>
                            !diff.extra.some(
                                (e) =>
                                    e.properties.from === f.properties.from &&
                                    e.properties.to === f.properties.to,
                            ),
                    ),
                    ...result.fetched,
                ];

                // Attach the merged collection to the chain. If empty (no
                // existing, no fetched) keep the inline geojson null so the
                // serializer omits it entirely.
                chain.inlineGeojson =
                    mergedFeatures.length > 0
                        ? makeFeatureCollection(mergedFeatures, false)
                        : null;

                blockChanged = true;
                if (result.fetched.length > 0) blockHadFetches = true;
            }

            // Re-serialize and splice the block body back in.
            if (blockChanged) {
                const bounds = findMapRouteBlockBounds(
                    newContent,
                    block.lineStart,
                );
                if (!bounds) {
                    console.error(
                        'Trip Routes: Could not locate block body bounds for line',
                        block.lineStart,
                    );
                    continue;
                }
                const newBody = serializeBlockBody(
                    block.chains,
                    block.rawProfileLine,
                );
                newContent =
                    newContent.slice(0, bounds.bodyStart) +
                    newBody +
                    newContent.slice(bounds.bodyEnd);

                // Tell the edge-promotion registry to invalidate this file's
                // declarations so T16's bulk re-registration will repopulate
                // them on the next layer rebuild. We avoid importing
                // edgePromotion.ts directly here; the plugin reference is
                // intentionally cast.
                if (blockHadFetches) {
                    const edgeReg = (plugin as any)._mapRouteEdgePromotion;
                    if (edgeReg && typeof edgeReg.clearForFile === 'function') {
                        edgeReg.clearForFile(file);
                    }
                }
            }
        }

        // Batched missing-marker Notice (exactly once per invocation).
        if (missingNames.length > 0) {
            const unique = Array.from(new Set(missingNames));
            new Notice(
                `Trip Routes: Marker(s) not found — segment(s) skipped: ${unique.join(', ')}`,
            );
        }

        // Single vault write per invocation — avoids partial-state races.
        if (newContent !== content) {
            await plugin.app.vault.modify(file, newContent);
        }

        // Batched ambiguity Notice (exactly once per invocation).
        const { ambiguousNames } = resolver.flushPendingAmbiguityNotice();
        if (ambiguousNames.length > 0) {
            new Notice(
                `Trip Routes: ${ambiguousNames.length} ambiguous marker name(s) found — using lexicographic tiebreak. See console for details.`,
            );
            console.warn(
                'Trip Routes: Ambiguous marker names (lex tiebreak applied):',
                ambiguousNames,
            );
        }

        // Completion notice.
        if (rateLimited) {
            new Notice(
                `Trip Routes: Rate limit reached — fetched ${totalFetched} segment(s). Re-run to complete remaining.`,
            );
        } else {
            const skippedNote =
                totalSkipped > 0 ? ` (${totalSkipped} skipped)` : '';
            new Notice(
                `Trip Routes: Fetched ${totalFetched} segment(s)${skippedNote} (${totalFetched} GraphHopper credit(s) used this run).`,
            );
        }

        // Refresh all open map containers so they pick up the new geojson.
        // `allMapContainers` is `private` on the plugin today; T16 exposes it.
        const containers: any[] = (plugin as any).allMapContainers ?? [];
        for (const container of containers) {
            if (
                container &&
                typeof container.updateMarkersToState === 'function'
            ) {
                try {
                    container.updateMarkersToState(container.state, true);
                } catch (refreshErr) {
                    console.error(
                        'Trip Routes: Map container refresh failed:',
                        refreshErr,
                    );
                }
            }
        }
    } catch (e) {
        console.error('Trip Routes: Fetch error:', e);
        new Notice('Trip Routes: Fetch failed — see console for details.');
    } finally {
        release(file.path);
    }
}

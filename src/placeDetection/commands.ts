import {
    Notice,
    TFile,
    TFolder,
    Vault,
    type App,
    type Command,
    type Editor,
    type MarkdownFileInfo,
    type MarkdownView,
} from 'obsidian';
import type MapViewPlugin from '../main';
import { detectPlaces } from './detector';
import { findAlreadyAnnotatedSpans, filterUnannotated } from './idempotency';
import { GeocodeCache } from './geocodeCache';
import { RateLimitQueue } from './rateLimitQueue';
import { Geocoder } from './geocoder';
import { resolveContext } from './contextResolver';
import { scoreUncertainty } from './uncertaintyScorer';
import { applyAnnotations } from './annotator';
import { verifyOrAddFrontMatterForInline } from '../utils';
import type { AnnotationCandidate, ResolvedContext } from './types';

const NOTICE_HIDE_DELAY_MS = 5000;
const FOLDER_CONFIRM_WINDOW_MS = 5000;

/**
 * Returns true when the configured provider does not require an `osmUser`
 * or when one has actually been supplied. Used inline by the command to
 * fail fast (with a helpful Notice) before any network dispatch.
 */
export function checkOsmUserConfigured(plugin: MapViewPlugin): boolean {
    if (plugin.settings.placeDetectionProvider !== 'osm') return true;
    return (plugin.settings.osmUser ?? '').trim().length > 0;
}

/**
 * Ensure the plugin-level place-detection state (cache, queue, geocoder,
 * cancellation token) is initialised exactly once, then reuse it across
 * subsequent command invocations.
 */
async function ensurePlaceDetectionState(plugin: MapViewPlugin): Promise<void> {
    if (!plugin._placeDetectionCache) {
        plugin._placeDetectionCache = new GeocodeCache(
            plugin,
            plugin.settings.placeDetectionCacheTtlDays,
        );
        await plugin._placeDetectionCache.load();
    }
    if (!plugin._placeDetectionQueue) {
        plugin._placeDetectionQueue = new RateLimitQueue();
    }
    if (!plugin._placeDetectionGeocoder) {
        plugin._placeDetectionGeocoder = new Geocoder(
            plugin,
            plugin._placeDetectionCache,
            plugin._placeDetectionQueue,
        );
    }
    if (!plugin._placeDetectionCancelToken) {
        plugin._placeDetectionCancelToken = { cancelled: false };
    }
}

export type ProcessFileResult =
    | { status: 'tooLarge' }
    | { status: 'noNewPlaces' }
    | { status: 'cancelled'; annotatedCount: number }
    | { status: 'done'; annotatedCount: number };

export interface ProcessFileOptions {
    onProgress?: (current: number, total: number) => void;
    cancelToken: { cancelled: boolean };
}

/**
 * Per-file place-detection pipeline shared by the active-note command and
 * the folder command: read content, run the structural+NLP detector,
 * geocode each candidate via the plugin-level rate-limited queue, splice
 * annotations back into the file, and verify the geolocation front-matter
 * marker. Returns enough detail for the caller to surface progress / tally
 * results. The caller owns notice lifecycle; this function owns I/O,
 * detection, and the geocoder loop.
 */
export async function processFileForPlaceDetection(
    file: TFile,
    plugin: MapViewPlugin,
    options: ProcessFileOptions,
): Promise<ProcessFileResult> {
    const { cancelToken, onProgress } = options;

    const content = await plugin.app.vault.read(file);
    if (content.length > plugin.settings.placeDetectionMaxNoteChars) {
        return { status: 'tooLarge' };
    }

    const fileContext = await resolveContext(file, plugin.app);

    // Informational warning when no context could be derived from the
    // file's vault path, frontmatter, or inline tags. Geocoding still
    // proceeds, but match quality is typically worse without a regional
    // bias.
    if (
        !fileContext.query &&
        !fileContext.countrycodes &&
        !fileContext.viewbox
    ) {
        new Notice('No place context detected, specify for best results', 5000);
    }

    const candidates = detectPlaces({
        filePath: file.path,
        content,
        maxNoteChars: plugin.settings.placeDetectionMaxNoteChars,
        cancellationToken: cancelToken,
    });

    if (cancelToken.cancelled) {
        return { status: 'cancelled', annotatedCount: 0 };
    }

    const annotatedSpans = findAlreadyAnnotatedSpans(content);
    const newCandidates = filterUnannotated(candidates, annotatedSpans);

    if (newCandidates.length === 0) {
        return { status: 'noNewPlaces' };
    }

    const annotationCandidates: AnnotationCandidate[] = [];
    onProgress?.(0, newCandidates.length);
    for (let i = 0; i < newCandidates.length; i++) {
        if (cancelToken.cancelled) {
            return {
                status: 'cancelled',
                annotatedCount: annotationCandidates.filter(
                    (c) => c.geocode !== null && !c.skipReason,
                ).length,
            };
        }

        const detected = newCandidates[i];

        if (
            detected.confidence <
            plugin.settings.placeDetectionMinCandidateConfidence
        ) {
            continue;
        }

        const query = detected.query ?? detected.name;

        // `manualLink` candidates can carry URI-style overrides
        // (query / countrycodes / viewbox); other sources never do.
        const perAnnotation: Partial<ResolvedContext> = {};
        if (detected.query !== undefined) perAnnotation.query = detected.query;
        if (detected.countrycodes !== undefined)
            perAnnotation.countrycodes = detected.countrycodes;
        if (detected.viewbox !== undefined)
            perAnnotation.viewbox = detected.viewbox;
        const perAnnotationArg =
            Object.keys(perAnnotation).length > 0 ? perAnnotation : undefined;

        // `useCascade === false` (manual-link opt-out) bypasses the
        // file-context cascade entirely; per-annotation overrides
        // still apply.
        const skipCascade =
            detected.source === 'manualLink' && detected.useCascade === false;
        const contextArg = skipCascade ? undefined : fileContext;

        const geocode = await plugin._placeDetectionGeocoder!.geocode(
            query,
            contextArg,
            perAnnotationArg,
        );

        const uncertainty = scoreUncertainty(
            geocode,
            plugin.settings.placeDetectionMaxSpreadKm2,
        );

        annotationCandidates.push({
            place: detected,
            geocode,
            uncertainty,
            ...(geocode === null
                ? { skipReason: 'noGeocodeMatch' as const }
                : {}),
        });

        onProgress?.(i + 1, newCandidates.length);
    }

    const newContent = applyAnnotations(content, annotationCandidates);
    await plugin.app.vault.modify(file, newContent);

    await verifyOrAddFrontMatterForInline(
        plugin.app,
        null,
        file,
        plugin.settings,
    );

    const annotatedCount = annotationCandidates.filter(
        (c) => c.geocode !== null && !c.skipReason,
    ).length;

    return { status: 'done', annotatedCount };
}

/**
 * Active-note command: detect places in the currently focused note,
 * geocode them via the configured provider, and splice annotations back in.
 *
 * Always registered in `main.ts` `onload()` — per-feature gating (e.g. the
 * OSM-provider email requirement) happens inline so users still see the
 * command in the palette and learn what's missing.
 */
export function makeActiveNoteCommand(plugin: MapViewPlugin): Command {
    return {
        id: 'detect-places-in-active-note',
        name: 'Detect places in active note',
        icon: 'map-pin-house',
        editorCallback: async (
            _editor: Editor,
            view: MarkdownView | MarkdownFileInfo,
        ) => {
            const file = view.file;
            if (!file) {
                new Notice('No active file to detect places in.');
                return;
            }

            await ensurePlaceDetectionState(plugin);

            // OSM Nominatim requires identifying contact info per its usage
            // policy; refuse to dispatch until the user has supplied one (or
            // switched providers).
            if (!checkOsmUserConfigured(plugin)) {
                new Notice(
                    'Place detection with OSM requires an osmUser contact email in settings — set one, or switch the provider to Photon.',
                );
                return;
            }

            // The active-note command uses a fresh, dedicated cancel token
            // so it can't accidentally observe a stale `cancelled = true`
            // left behind by an aborted folder run.
            const cancelToken = { cancelled: false };

            const progressNotice = new Notice(
                `Detecting places in ${file.name}…`,
                0,
            );

            try {
                const result = await processFileForPlaceDetection(
                    file,
                    plugin,
                    {
                        cancelToken,
                        onProgress: (current, total) => {
                            progressNotice.setMessage(
                                `Detecting places in ${file.name}… (${current}/${total})`,
                            );
                        },
                    },
                );

                switch (result.status) {
                    case 'tooLarge':
                        progressNotice.setMessage(
                            'Note too large; skipping place detection.',
                        );
                        break;
                    case 'noNewPlaces':
                        progressNotice.setMessage('No new places detected.');
                        break;
                    case 'done':
                        progressNotice.setMessage(
                            `Annotated ${result.annotatedCount} place${result.annotatedCount === 1 ? '' : 's'} in ${file.name}.`,
                        );
                        break;
                    case 'cancelled':
                        progressNotice.setMessage(
                            `Cancelled. Annotated ${result.annotatedCount} place${result.annotatedCount === 1 ? '' : 's'} in ${file.name}.`,
                        );
                        break;
                }
            } finally {
                window.setTimeout(
                    () => progressNotice.hide(),
                    NOTICE_HIDE_DELAY_MS,
                );
            }
        },
    };
}

function collectMarkdownFiles(parent: TFolder): TFile[] {
    const out: TFile[] = [];
    Vault.recurseChildren(parent, (child) => {
        if (child instanceof TFile && child.extension === 'md') {
            out.push(child);
        }
    });
    return out;
}

/**
 * Folder command: recursively detect places in every markdown file under
 * the active note's parent folder (or the vault root if the note lives at
 * the top level).
 *
 * UX guards:
 *   1. Pending-confirm window: if the user invokes the command and the
 *      folder contains more than `placeDetectionFolderWarnThreshold`
 *      markdown files, a Notice asks for a re-invocation within
 *      `FOLDER_CONFIRM_WINDOW_MS` to actually start. The second invocation
 *      must match the original file count, otherwise it's treated as a
 *      fresh first-invocation (avoids confirming a now-stale batch).
 *   2. Running flag: a second invocation while a folder run is in flight
 *      surfaces an "Already running" Notice instead of starting in
 *      parallel. The notice points the user at the Stop button on the
 *      progress notice.
 *
 * Cancellation goes through the Stop button on the persistent progress
 * Notice, which flips a folder-scoped cancel token observed between files.
 */
export function makeFolderCommand(plugin: MapViewPlugin): Command {
    return {
        id: 'detect-places-in-folder',
        name: 'Detect places in folder of active note',
        icon: 'folder-search',
        callback: async () => {
            const app: App = plugin.app;
            const activeFile = app.workspace.getActiveFile();
            if (!activeFile) {
                new Notice('No active note');
                return;
            }

            const parent: TFolder = activeFile.parent ?? app.vault.getRoot();
            const files = collectMarkdownFiles(parent);

            // Re-invocation within the confirm window with a matching count
            // means "yes, proceed with the big batch". Otherwise we fall
            // through to the threshold check below (which may itself set
            // a new pending state).
            const pending = plugin._placeDetectionPendingConfirm;
            const now = Date.now();
            const hasValidConfirm =
                pending !== undefined &&
                pending.count === files.length &&
                now - pending.timestamp <= FOLDER_CONFIRM_WINDOW_MS;
            if (hasValidConfirm) {
                plugin._placeDetectionPendingConfirm = undefined;
            } else if (pending !== undefined) {
                // Stale pending (different count or expired) — clear it so
                // the threshold path below establishes a fresh window.
                plugin._placeDetectionPendingConfirm = undefined;
            }

            if (plugin._placeDetectionFolderRunning) {
                new Notice(
                    'Already running. Click Stop in the progress notification to cancel.',
                );
                return;
            }

            if (
                !hasValidConfirm &&
                files.length > plugin.settings.placeDetectionFolderWarnThreshold
            ) {
                new Notice(
                    `${files.length} markdown files found under ${parent.path || '/'}. Re-run within 5 seconds to confirm.`,
                    0,
                );
                plugin._placeDetectionPendingConfirm = {
                    count: files.length,
                    timestamp: now,
                };
                return;
            }

            await ensurePlaceDetectionState(plugin);

            if (!checkOsmUserConfigured(plugin)) {
                new Notice(
                    'Place detection with OSM requires an osmUser contact email in settings — set one, or switch the provider to Photon.',
                );
                return;
            }

            plugin._placeDetectionFolderRunning = true;
            const cancelToken = { cancelled: false };
            plugin._placeDetectionCancelToken = cancelToken;

            const notice = new Notice('', 0);
            // Obsidian's default `messageEl` lays children out inline, which
            // clips the Stop button below the single-line progress text.
            // Forcing a flex column stacks the progress text and button so
            // both remain visible.
            notice.messageEl.style.cssText =
                'display: flex; flex-direction: column; gap: 6px;';
            notice.messageEl.empty();
            const progressEl = notice.messageEl.createSpan({
                text: `Processing 0/${files.length}`,
            });
            const stopBtn = notice.messageEl.createEl('button', {
                text: 'Stop',
            });
            stopBtn.style.cssText =
                'padding: 2px 12px; cursor: pointer; align-self: flex-start;';
            stopBtn.addEventListener('click', () => {
                plugin._placeDetectionCancelToken!.cancelled = true;
                stopBtn.disabled = true;
                stopBtn.textContent = 'Stopping…';
            });

            let processed = 0;
            let totalAnnotated = 0;
            let cancelled = false;
            try {
                for (const file of files) {
                    if (cancelToken.cancelled) {
                        cancelled = true;
                        break;
                    }

                    progressEl.textContent = `Processing ${processed + 1}/${files.length}: ${file.name}`;

                    try {
                        const result = await processFileForPlaceDetection(
                            file,
                            plugin,
                            { cancelToken },
                        );
                        if (
                            result.status === 'done' ||
                            result.status === 'cancelled'
                        ) {
                            totalAnnotated += result.annotatedCount;
                        }
                        if (result.status === 'cancelled') {
                            cancelled = true;
                            break;
                        }
                    } catch (err) {
                        // Per-file failure should not abort the whole
                        // folder run; surface to console and continue so
                        // the user gets as much done as possible.
                        console.error(
                            `[map-view] place detection failed for ${file.path}:`,
                            err,
                        );
                    }

                    processed += 1;
                    progressEl.textContent = `Processing ${processed}/${files.length}`;
                }

                if (cancelled) {
                    progressEl.textContent = `Cancelled. Annotated ${totalAnnotated} place${totalAnnotated === 1 ? '' : 's'} across ${processed} file${processed === 1 ? '' : 's'}.`;
                } else {
                    progressEl.textContent = `Done. Annotated ${totalAnnotated} place${totalAnnotated === 1 ? '' : 's'} across ${files.length} file${files.length === 1 ? '' : 's'}.`;
                }
                stopBtn.disabled = true;
                stopBtn.textContent = cancelled ? 'Stopped' : 'Done';
            } finally {
                plugin._placeDetectionFolderRunning = false;
                window.setTimeout(() => notice.hide(), NOTICE_HIDE_DELAY_MS);
            }
        },
    };
}

export function countMarkdownFiles(parent: TFolder, app: App): TFile[] {
    const files: TFile[] = [];
    Vault.recurseChildren(parent, (file) => {
        if (file instanceof TFile && file.extension === 'md') {
            files.push(file);
        }
    });
    return files;
}

export async function confirmIfLargeFolder(
    plugin: MapViewPlugin,
    count: number,
    parentPath: string,
): Promise<boolean> {
    if (count <= plugin.settings.placeDetectionFolderWarnThreshold) return true;
    new Notice(
        `${count} markdown files found under ${parentPath || 'vault root'}. Re-run command within 5 seconds to confirm.`,
        0,
    );
    plugin._placeDetectionPendingConfirm = { count, timestamp: Date.now() };
    setTimeout(() => {
        plugin._placeDetectionPendingConfirm = undefined;
    }, 5000);
    return false;
}

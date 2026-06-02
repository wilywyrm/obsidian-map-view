# feat(place-detection): detect and annotate place names in notes

## Summary

This PR adds an experimental Place Detection feature to Map View. Two new commands scan a note (or a folder of notes) for plain-text place names, geocode them via Nominatim or Photon, and rewrite them as `[Name, Address](geo:lat,lng)` inline links that Map View can render immediately. The feature is opt-in by nature: nothing runs unless you invoke a command. Full documentation is at [docs/place-detection.md](../docs/place-detection.md).

## Motivation

Trip planning notes, travel journals, and research notes often contain dozens of place names written as plain text. Turning each one into a geolink by hand is tedious: search the place, copy coordinates, format the link, repeat. Map View already renders geolinks beautifully once they exist; this feature closes the gap between "I wrote a note" and "I can see it on the map."

## What's new

### Commands

Two commands are always registered in the Obsidian command palette. No settings toggle is required to make them appear.

- **"Place Detection: Annotate active note"** — processes the currently open note and rewrites detected place names inline.
- **"Place Detection: Annotate all notes in folder"** — processes every Markdown file in the folder of the active note. A confirmation dialog appears when the folder contains more than `placeDetectionFolderWarnThreshold` files (default 10).

### Manual annotation syntax

You can pre-annotate a link before running the command, or override how a specific place is geocoded:

| Syntax                                        | Meaning                                              |
| --------------------------------------------- | ---------------------------------------------------- |
| `[Name](geo:)`                                | Empty URI — link name is used as the geocoding query |
| `[Name](geo:free-form query)`                 | URI value is used as the query instead of the name   |
| `[Name](geo:?q=query&cc=jp&nocascade&vb=...)` | Full URI parameter form                              |

### Folder context cascade

A `_placecontext.md` file in any folder sets a geocoding bias (country, viewbox, free-form query) for every note in that folder and its subfolders. Notes can also set `placeContext` in their own frontmatter to override the folder context. Contexts from parent folders are concatenated outward-to-inward, so a note in `Journal/2024/Paris/` inherits the chain `Europe → France → Paris, France` automatically.

Context-aware geocoding: when a `_placecontext.md` file contains a plain string like `Tokyo, Japan`, the plugin automatically geocodes that string to derive Tokyo's bounding box, which is then used as a geographic constraint on all place searches in that folder. No manual coordinate entry needed. If you specify an explicit `viewbox` in structured context, it is used directly with `bounded=1` (hard exclusion of results outside the box).

### Geocode cache and rate-limit queue

1 req/sec rate-limit queue + 7-day persistent cache. All geocoding results are cached on disk for 7 days. Requests are queued at 1 req/sec to comply with Nominatim's usage policy. The cache survives plugin restarts and is shared across both commands.

### Geocoding providers

- **OpenStreetMap / Nominatim** — reuses the existing `GeoSearcher` infrastructure already in Map View.
- **Photon** (new) — fetched via Obsidian's `requestUrl` API, no additional dependency.

### NLP detection with emphasis-span boost

Place names are detected in two passes using `compromise.js`:

- **Pass A** — `#Place` tags: cities, countries, regions, landmarks. Confidence: 0.7 alone, 1.0 inside a structural emphasis span.
- **Pass B** — `#ProperNoun+` sequences not already captured in Pass A. This catches romanized Japanese place names (Shinjuku, Kyoto) and other proper-noun place names that compromise doesn't classify as `#Place`. Confidence: 0.4 alone (filtered), 0.7 inside emphasis (geocoded).

Structural patterns — bold text, list items, and Markdown links — act as _emphasis signals_ rather than place detectors. Only places identified by the NLP detector within these emphasis regions are extracted, getting a +0.3 confidence boost. So `- Shibuya` in a list yields a confident detection (Pass B 0.4 + list emphasis 0.3 = 0.7), while `- the cafe` does not (compromise fails to tag it as a proper noun). Heading text (`# Title`, `## Section`) is excluded entirely and never extracted as a place name.

Places whose detection confidence falls below `placeDetectionMinConfidence` (default 0.7) are not geocoded at all. Manual `[Name](geo:)` annotations always bypass this threshold and are always geocoded.

## What's NOT new

No existing behavior changes. The inline location parser (`matchInlineLocation`), the frontmatter parser, the GeoJSON/GPX/KML pipeline, the query engine, and all existing commands are untouched. This is purely additive.

## New dependency

`compromise@^14.15.1` (~344 KB minified, MIT license). All NLP runs locally in the plugin process. No data leaves the device for NLP; only the geocoding queries go over the network.

## Nominatim ToS disclosure

This feature can send requests to Nominatim, which is a free public service run by the OpenStreetMap Foundation. Their [usage policy](https://operations.osmfoundation.org/policies/nominatim/) requires:

- A valid `User-Agent` or contact identifier on every request. Map View enforces this: the **osmUser** field in settings is required before any Nominatim request is sent.
- No more than 1 request per second. Map View enforces this with a FIFO rate-limit queue.
- Results must be cached. Map View caches geocoding results for 7 days.
- Bulk geocoding of large datasets is not permitted. The folder command shows a pre-flight warning when more than `placeDetectionFolderWarnThreshold` files (default 10) would be processed, and requires explicit confirmation.

If you use the Photon provider instead, Nominatim's policy does not apply, though Photon's own fair-use expectations still do.

## Known limitations

These are real limitations in v1, not planned features:

- **Plain prose without structural emphasis.** Places detected only by the NLP engine (compromise) in plain prose without bold, list, or link emphasis are filtered out by the confidence threshold. Use `[Name](geo:)` manual annotation or put place names in a list or bold for reliable detection of ambiguous English words like "Bath", "Nice", or "Reading".
- **Address output is English-only** in v1. The geocoder returns whatever Nominatim or Photon provides, which defaults to English display names. Multi-language `Accept-Language` support is planned as a follow-up.
- **CJK characters are not supported** by the NLP detector. Romanized Japanese (Shinjuku, Asakusa) works via the `#ProperNoun+` pass; kanji/kana do not.
- **No auto-detection on file open.** The commands are always manual. There's no background watcher that annotates notes as you type or open them.

## Testing

Automated tests are in:

- `tests/placeDetection.test.ts` — 112 test cases covering NLP detection, structural detection, manual annotation, folder context cascade, geocode cache, rate-limit queue, idempotency, uncertainty scoring, and address formatting.
- `tests/regex.test.ts` — additions for the new `geo:` URI patterns introduced by manual annotation syntax.

Run with `npm test`.

## Manual verification

Sample vault fixtures are in `tests/fixtures/placeDetection/`. Load the folder as an Obsidian vault, run both commands, and verify that:

1. Plain place names in `trip-notes.md` are annotated correctly.
2. Re-running the command on an already-annotated note makes no changes.
3. `❓` markers appear on ambiguous matches (e.g. "Springfield").
4. The folder command shows a confirmation dialog when the fixture folder exceeds the threshold.

## Migration / breaking changes

None. This feature is purely additive. Existing notes, settings, and map views are unaffected. Users who never invoke the new commands will see no difference.

## Roadmap / follow-up

Items intentionally deferred from this PR:

- Multi-language address output via `Accept-Language` header.
- `wink-nlp` as an optional higher-accuracy NLP fallback.
- Dry-run mode: show a diff of proposed annotations before writing.
- Recursive subfolder option for the folder command.

## Architecture

All new code lives in `src/placeDetection/` (14 files). The only existing files touched are:

| File                 | Change                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/main.ts`        | Registers the two new commands                                                                          |
| `src/settings.ts`    | Adds `PlaceDetectionSettings` fields                                                                    |
| `src/settingsTab.ts` | Adds a Place Detection section (vanilla JS, not Svelte 5, consistent with the rest of the settings tab) |
| `src/regex.ts`       | Adds patterns for `geo:` manual annotation URIs                                                         |

The `GeoSearcher` class is reused as-is for the OSM provider. The `plugin.settings` reactive proxy is preserved: all new settings fields are plain values on the existing settings object, so Svelte components that read settings continue to work without changes.

## Screenshots

![Active-note command](https://user-images.githubusercontent.com/.../active-note.gif)

_(Replace placeholder with actual screenshot before merging.)_

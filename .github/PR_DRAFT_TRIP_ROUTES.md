# feat(trip-routes): maproute blocks, EditorSuggest autocomplete, and sidecar GeoJSON storage

## 1. Summary

This PR introduces declarative multi-stop route planning directly inside Obsidian notes. Users write a fenced `maproute` code block listing named waypoints, trigger "Fetch routes" from the command palette, and the plugin resolves each waypoint against existing map markers, calls GraphHopper for pairwise segments, and renders the full polyline chain on the map. The fetched geometry is stored as a sidecar GeoJSON file adjacent to the note, so subsequent opens skip the network call entirely.

The feature also ships an `EditorSuggest` autocomplete that fires inside `maproute` blocks and offers `[Marker Name]` completions drawn from the active vault index. Full usage documentation lives in `docs/maproute.md`, which covers block syntax, sidecar file conventions, credit consumption estimates, and known limitations.

## 2. Motivation

Before this PR, routing between two points required right-clicking each pair of markers through the map UI, one pair at a time. There was no way to declare a multi-stop itinerary in a note and have the plugin resolve it automatically. Travelers, field researchers, and anyone planning trips with more than two stops had to repeat the same manual gesture for every segment, with no persistent record of the computed geometry.

The new `maproute` block makes routing declarative. A five-stop trip is four lines of text. The sidecar GeoJSON means the geometry survives vault sync and offline use. Edge promotion means the routed polyline appears on the map alongside wiki-link straight lines, with per-view visibility control.

## 3. Architecture

- **New `src/mapRoute/` module** containing 12 TypeScript files: block parser, waypoint resolver, GraphHopper fetcher, sidecar reader/writer, edge promotion registry, autocomplete provider, command registration, and supporting types.
- **Code-block processor** registered in `src/main.ts` via `registerMarkdownCodeBlockProcessor('maproute', ...)`, which hands off to the parser and triggers the resolver/fetcher pipeline on first render.
- **`EditorSuggest` autocomplete** for `[Marker Name]` endpoints, active in both Source Mode and Live Preview. Completions are drawn from the vault's marker index and ranked by recency.
- **Sidecar GeoJSON** reuses the existing inline-geojson rendering pipeline (`geojsonLayer.ts`). The sidecar file is named `<note-basename>.maproute.geojson` and placed in the same folder as the note. The renderer treats it identically to any other GeoJSON source.
- **Edge promotion** via `EdgePromotionRegistry` in `mapContainer.ts:buildPolylines()`. Promoted edges replace the straight wiki-link polyline for the same pair when the routed geometry is available and the view's promotion state is not `hidden`.

## 4. Decisions (M1-M7)

- **M1 — Sidecar positional adjacency:** The sidecar GeoJSON file must follow the `maproute` block with no blank line between them. This keeps the association unambiguous without requiring front-matter metadata or a separate index file.
- **M2 — Per-view three-state edge promotion:** Each map view tracks promotion state as one of `routed`, `hidden`, or `unpromoted` for every edge. This lets users suppress a routed polyline in one view without affecting others.
- **M3 — `EditorSuggest` scope confirmed:** The autocomplete provider works in both Source Mode and Live Preview. This was verified during implementation; no mode-specific workarounds are needed.
- **M4 — `profile:` line silently ignored in v1:** The block parser accepts a `profile:` line for forward compatibility but does not act on it. The foot profile is hardcoded for all requests in v1.
- **M5 — Distance in km only:** Distance labels on polyline tooltips show kilometres. There is no units toggle in v1. This keeps the tooltip rendering simple and avoids a settings surface that would need internationalisation.
- **M6 — Single chain per block:** Each `maproute` block must contain exactly one contiguous path. The parser emits a notice reading "Each maproute must contain exactly one contiguous path" if it detects a discontinuity or multiple disconnected segments.
- **M7 — Marker rename is a known limitation:** If a marker is renamed after a `maproute` block references it, the block will fail to resolve the old name. The recommended workaround is Find & Replace in the note. Automatic rename tracking is deferred to a future release.

## 5. GraphHopper Terms of Service

Fetched route geometry is stored locally in the user's vault as client-side cache, which is explicitly permitted under GraphHopper's Terms of Service §5.2 ("The results may be temporarily cached on the client side"). Routes are not redistributed. A 10-stop trip costs ~9 credits (1 per pairwise segment); the free tier of 500 credits/day supports ~55 such trips.

## 6. Backward Compatibility

- Wiki-link straight polylines are preserved for all marker pairs not declared in a `maproute` block. Existing notes with no `maproute` blocks behave identically to before.
- `routing.ts` and `floatingPath.ts` are untouched. The new module does not modify or wrap either file.
- The place-detection feature is unaffected. No changes were made to place detection logic, settings, or UI.

## 7. Testing

The baseline suite of 382 tests continues to pass. This PR adds 60 or more new tests covering the block parser (valid syntax, malformed input, single-chain enforcement), waypoint resolver (exact match, fuzzy match, missing marker), sidecar reader and writer (round-trip fidelity, missing file handling), GraphHopper fetcher (mocked responses, credit accounting, error paths), and the autocomplete trigger regex.

Agent-executed QA scenarios were run per task, including a five-stop trip fetch, an offline re-open from sidecar, and a promotion toggle across two open map views.

## 8. Out of Scope for v1

- Per-segment profile syntax (e.g. `-bike->` between waypoints)
- Bike and car routing profiles
- Multi-chain syntax inside a single block
- Transit and GTFS routing
- Route editing via map drag
- Persistent credit counter in the status bar
- CodeMirror arrow decorations on `maproute` block lines

## 9. Future (v2 Candidates)

- **Per-segment profile:** Allow syntax like `A -bike-> B -foot-> C` to mix profiles within one chain.
- **Bike and car profiles:** Expose GraphHopper's `bike` and `car` profiles once the `profile:` line is wired up.
- **Units toggle:** Add a plugin setting to switch distance labels between km and miles.

## 10. Screenshots / GIF

(PR author to add screenshots before review)

## 11. Checklist

- [ ] All tests pass
- [ ] docs/maproute.md added
- [ ] CHANGELOG updated
- [ ] No new npm dependencies
- [ ] No breaking changes to existing features

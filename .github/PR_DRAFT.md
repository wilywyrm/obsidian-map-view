# Add `geoContext` frontmatter bias, `insert-geolink` selection wrap, and geosearch lazy-init fix

## Summary

Three small, independent improvements to the existing geocoding flow:

1. **`fix(geosearch)`**: `GeoSearcher` no longer permanently breaks when the OSM email is set after the plugin first constructed the search provider.
2. **`feat(geolink)`**: The "Add inline geolocation link" command now wraps any selected text as `[selected](geo:)`, preserving it and triggering the existing autocomplete on the selection.
3. **`feat(geocontext)`**: A new optional `geoContext` frontmatter field biases the existing `LocationSuggest` autocomplete and the "Convert to geolocation (geosearch)" context menu toward a per-note geographic region.

No new dependencies. No new settings. No UI surface area added beyond a single frontmatter field convention.

## Changes

### `fix(geosearch)`: Lazy-build search provider so settings changes are picked up

Before this change, `GeoSearcher`'s constructor eagerly built the leaflet-geosearch provider. `LocationSuggest.init()` runs lazily on the first `onTrigger` keystroke and caches the searcher forever — so if the user typed in any note before configuring `osmUser`, the constructor short-circuited (no email → `Notice` + early return), leaving `searchProvider` permanently `null`. Subsequently setting the email in settings had no effect because the searcher was already cached. Running the "Convert to geolocation (geosearch)" context menu then crashed with `Cannot read properties of null (reading 'search')`.

The fix defers provider construction into a private `buildSearchProvider()` method called lazily from `search()` whenever `searchProvider` is `null`. Settings changes made after `GeoSearcher` was first constructed are now picked up on the next search.

**Files**: `src/geosearch.ts`

### `feat(geolink)`: Wrap selection in 'Add inline geolocation link' command

The existing `insert-geolink` palette command (`Add inline geolocation link`) was destructive on a selection — running it with text selected overwrote the selection with an empty `[](geo:)`. After the change, if there is a selection, the command wraps it as `[selected](geo:)` and positions the cursor inside `[selected|]` so `LocationSuggest`'s existing autocomplete fires automatically using the selection as the search query. No-selection behavior is preserved.

This makes it ergonomic to mark place names in prose for geocoding — select the name, hit the command (or a hotkey), then pick a candidate from the autocomplete.

**Files**: `src/main.ts`

### `feat(geocontext)`: Bias geocoding by note's `geoContext` frontmatter field

Adds a per-note geographic context hint via a `geoContext` frontmatter field. When set, both `LocationSuggest`'s autocomplete and the "Convert to geolocation (geosearch)" context menu append the context string to the geocoding query, biasing Nominatim toward results relevant to the note's region.

Example: a note about a Tokyo trip with frontmatter:

```yaml
---
geoContext: Tokyo, Japan
---
```

Typing `[Sushi Tomoaki](geo:tomo` in that note will geocode `Tomoaki, Tokyo, Japan` instead of bare `Tomoaki`, so results cluster in the right region rather than scattering across the world.

The new `utils.applyGeoContextBias()` helper reads the field via `metadataCache.getFileCache(file)?.frontmatter` and appends it to the query string. No-op if the field is unset, empty, or not a string. No plugin settings are added — the field is fully discoverable via frontmatter conventions and can be combined with Obsidian's frontmatter templating.

**Files**: `src/utils.ts`, `src/locationSuggest.ts`

## Motivation

Working with the existing geocoding flows in a multi-region context (a vault with trip notes for Tokyo, Paris, NYC) makes the Nominatim ambiguity problem painful: "Sushi Tomoaki" or "Café Central" can match dozens of places worldwide, and the autocomplete dropdown is filled with irrelevant ones. The `geoContext` field is a minimal, opt-in mechanism to give the geocoder per-note context without adding any plugin-level configuration.

The `insert-geolink` selection-wrap removes friction when annotating prose — instead of typing `[]()` syntax around an existing word, select-and-hotkey.

The geosearch lazy-init fix unblocks the existing "Convert to geolocation (geosearch)" context menu for any user who configured `osmUser` after the plugin first triggered the search infrastructure.

## Testing

```bash
npm test          # 353 / 353 pass
npm run stylecheck # prettier clean
npm run build      # rollup builds cleanly
```

Manual:

- Right-click selected text → "Convert to geolocation (geosearch)" → opens autocomplete and replaces with `[selected](geo:lat,lng)` once a candidate is picked. Previously crashed if `osmUser` was set after plugin load.
- Select "Tokyo Station" → run "Add inline geolocation link" command → becomes `[Tokyo Station](geo:)` with cursor inside brackets, autocomplete dropdown shows up to 5 Nominatim candidates for "Tokyo Station".
- Add `geoContext: Tokyo, Japan` to a note's frontmatter → autocomplete queries are biased: searching for "Akihabara" returns Tokyo's Akihabara first instead of geographic noise.

## Compatibility

- No changes to any existing settings keys.
- No changes to any existing API surface.
- `geoContext` is opt-in — existing vaults without the field behave identically.
- `insert-geolink` with no selection behaves identically to before.
- `GeoSearcher`'s public API surface is unchanged (`search()` signature preserved).

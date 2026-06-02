# Place Detection (Experimental)

Place Detection scans your notes for plain-text place names and converts them into inline geolocation links. It uses a geocoding provider to look up coordinates, writes the results back into your notes, and marks uncertain matches so you can review them.

## What it does

Place Detection finds unlinked place names in your note content and replaces them with `[Name, Full Address](geo:lat,lng)` inline links that Map View can render on the map. Detection uses an NLP engine (compromise.js) to identify proper place names; structural patterns like bold text, list items, and Markdown links act as emphasis signals that boost detection confidence. Matches that fall below a confidence threshold are not geocoded at all, and matches whose geocoding candidates are geographically spread get a `❓` suffix so you know to double-check them. Already-annotated links are left untouched, so re-running the command is always safe.

## Enabling the commands

The two Place Detection commands are always available in the Obsidian command palette. There's no toggle to flip. The only prerequisite is that you've configured a geocoding provider in **Settings → Map View → Place Detection**.

If you choose the OpenStreetMap/Nominatim provider, you must also fill in the **osmUser** field (your app name or contact email). Nominatim's usage policy requires this for every request.

## Commands

Two commands are available:

**"Place Detection: Annotate active note"** processes the currently open note. Use this for one-off annotation or when you want to review results immediately.

**"Place Detection: Annotate all notes in folder"** processes every Markdown file in the folder of the active note. If the folder contains more than `placeDetectionFolderWarnThreshold` files (default 10), a confirmation dialog appears before any changes are made.

![Active-note command](/img/place-detection.png)

## Annotation format

Place Detection rewrites plain place names into inline geolocation links. The full address from the geocoder becomes the link text, and the coordinates go in the `geo:` URI.

```markdown
<!-- Before -->

Day 1: Eiffel Tower, Café de Flore, Louvre.

<!-- After -->

Day 1: [Eiffel Tower, 5 Av. Anatole France, Paris, France](geo:48.85,2.29), [Café de Flore, 172 Bd Saint-Germain, Paris, France](geo:48.85,2.33), [Louvre, Rue de Rivoli, Paris, France](geo:48.86,2.34).
```

Heading text (`# Title`, `## Section`) is never extracted as a place name, regardless of what it contains.

When a match is uncertain, the link gets a `❓` suffix. Uncertainty is measured by how geographically spread the geocoding candidates are: if the bounding box of all returned candidates exceeds `placeDetectionMaxSpreadKm2`, the name is considered ambiguous. A tight cluster (all results in the same neighborhood) indicates confident identification; dispersed candidates (spread across different cities or countries) indicate the name is ambiguous.

```markdown
[Springfield, Illinois, USA](geo:39.80,−89.64)❓
```

Click the link to open it on the map and verify the location. Once you're happy, delete the `❓` manually.

## Manual annotation syntax

You can pre-annotate places yourself before running the command, or override how a specific place is geocoded. Place Detection recognises three forms:

| Syntax                              | Meaning                                                |
| ----------------------------------- | ------------------------------------------------------ |
| `[Name](geo:)`                      | Empty URI — name is used as the geocoding query        |
| `[Name](geo:free-form query)`       | The URI value is used as the query instead of the name |
| `[Name](geo:?q=query&cc=jp&vb=...)` | Full URI parameter form                                |

**Decision tree:**

1. URI is empty (`geo:`) → query = link name
2. URI has a plain value with no `?` (`geo:some place`) → query = that value
3. URI starts with `?` (`geo:?q=...`) → parsed as URI parameters

**Supported URI parameters:**

```
geo:?q=search+query
     &cc=jp,fr          (ISO 3166-1 alpha-2 country codes, comma-separated)
     &vb=minLon,minLat,maxLon,maxLat   (viewbox bias)
     &nocascade         (skip folder context cascade for this link)
```

All parameters are optional. You can combine them freely:

```markdown
[Shinjuku Station](geo:?q=Shinjuku+Station&cc=jp)
[Arc de Triomphe](geo:?nocascade)
```

## Folder context cascade

Place Detection can bias geocoding toward a geographic region without you having to annotate every single link. You do this with **folder context files** and **note frontmatter**.

### `_placecontext.md`

Drop a file named `_placecontext.md` into any folder. Its content (or a `placeContext` frontmatter field) sets the geocoding context for every note in that folder and all subfolders, unless overridden closer to the note.

When you set a plain string like `Tokyo, Japan`, the plugin automatically geocodes that string to obtain the region's bounding box, which is then used as a geographic constraint on all place searches in that folder. You don't need to provide coordinates manually. If you specify an explicit `viewbox` in structured context, it is used directly with `bounded=1` (hard exclusion of results outside the box).

The context value can be a plain string (treated as a free-form query) or a YAML object with explicit fields:

```yaml
---
placeContext:
    query: 'Paris, France'
    countrycodes: 'fr'
    viewbox: '2.22,48.81,2.47,48.91'
---
```

Or as a plain string in the file body:

```
Paris, France
```

### 3-level folder example

```
Journal/
  _placecontext.md        ← "Europe"
  2024/
    _placecontext.md      ← "France"
    Paris/
      _placecontext.md    ← "Paris, France"
      day-1.md            ← inherits "Paris, France"
      day-2.md            ← inherits "Paris, France"
    Lyon/
      day-1.md            ← inherits "France"
```

### Cascade concatenation

Contexts from parent folders are concatenated with the child context, from outermost to innermost. For `Journal/2024/Paris/day-1.md` the effective context is:

```
Europe > France > Paris, France
```

The innermost context wins for `countrycodes` and `viewbox` if those are set as structured fields. The concatenated string is passed as additional context to the geocoder.

### Note-level override

A note can also set its own context via frontmatter, which takes precedence over any `_placecontext.md` in the same folder:

```yaml
---
placeContext: 'Kyoto, Japan'
---
```

## Per-annotation context override

Sometimes a note lives in a folder with a regional context, but one specific place in that note is somewhere else entirely. Add `?nocascade` to that link's URI to skip the folder context for that geocoding call:

```markdown
<!-- Note is in Journal/2024/Paris/ but this place is in Tokyo -->

[Shibuya Crossing](geo:?nocascade)
```

Without `nocascade`, the Paris folder context would bias the geocoder toward France and likely return a wrong result. With it, the query goes out without any regional bias.

## Settings

All settings live under **Settings → Map View → Place Detection**.

| Setting                             | Default                      | Description                                                                                                                                                |
| ----------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `placeDetectionProvider`            | `'osm'`                      | Geocoding backend. `'osm'` uses Nominatim; `'photon'` uses Photon/Komoot.                                                                                  |
| `placeDetectionPhotonUrl`           | `'https://photon.komoot.io'` | Base URL for the Photon provider. Change this to use a self-hosted instance.                                                                               |
| `placeDetectionMinConfidence`       | `0.7`                        | Detection confidence required before geocoding is attempted. Raise this to reduce false positives; lower it to detect more places at the cost of accuracy. |
| `placeDetectionMaxSpreadKm2`        | `100`                        | If the bounding box of all geocoding candidates exceeds this area (km²), the result gets a `❓`. 100 km² is roughly a 10×10 km urban area.                 |
| `placeDetectionCacheTtlDays`        | `7`                          | How many days a geocoding result is cached locally. Cached results skip the network entirely.                                                              |
| `placeDetectionFolderWarnThreshold` | `10`                         | Number of Markdown files in a folder that triggers a confirmation dialog before the folder command runs.                                                   |
| `placeDetectionMaxNoteChars`        | `100000`                     | Notes larger than this character count are skipped. Prevents accidental processing of very large files.                                                    |

## Geocoding providers

### OpenStreetMap / Nominatim

The default provider. Good global coverage, free to use, and returns structured address data. Requires an `osmUser` value (your app name or contact email) in settings. Rate-limited to 1 request per second by the usage policy.

### Photon / Komoot

An alternative provider built on OpenStreetMap data. No `osmUser` requirement. The public instance at `photon.komoot.io` is suitable for personal use. You can point `placeDetectionPhotonUrl` at a self-hosted Photon instance for heavier workloads.

**Tradeoffs:**

|                  | Nominatim | Photon |
| ---------------- | --------- | ------ |
| osmUser required | Yes       | No     |
| Rate limit       | 1 req/sec | Varies |
| Address detail   | High      | Medium |
| Self-hostable    | Yes       | Yes    |

## Nominatim ToS

If you use the OpenStreetMap/Nominatim provider, you must comply with the [Nominatim Usage Policy](https://operations.osmfoundation.org/policies/nominatim/).

Key requirements as they apply to Place Detection:

- **1 request per second maximum.** Place Detection enforces this automatically with a built-in delay between requests.
- **osmUser is mandatory.** The field must contain a valid app name or contact email. Requests without it will be rejected by the server.
- **7-day cache.** Results are cached locally for 7 days by default (`placeDetectionCacheTtlDays`). Cached results don't count against the rate limit.
- **Pre-flight warning for large folders.** When a folder contains more than `placeDetectionFolderWarnThreshold` files (default 10), Place Detection shows a confirmation dialog listing the estimated request count before proceeding.

Do not use the public Nominatim instance for bulk or automated workflows beyond personal note annotation. If you need higher throughput, run a local Nominatim instance or switch to Photon.

## Limitations

- **Plain prose without structural emphasis.** Places detected only by the NLP engine in plain prose (no bold, list, or link emphasis) are filtered out by the confidence threshold. Use `[Name](geo:)` manual annotation or put place names in a list or bold for reliable detection of ambiguous English words like "Bath", "Nice", or "Reading".
- **English-only address output.** Geocoded addresses are returned in English regardless of the place's local language. This is a limitation of the Nominatim and Photon APIs.
- **CJK place names.** Chinese, Japanese, and Korean place names are not reliably detected by the current heuristics. Pre-annotate them manually or use the `[Name](geo:?q=...)` form.
- **Folder operations on large folders.** Processing more than `placeDetectionFolderWarnThreshold` files at once triggers a confirmation dialog. There's no background/async mode; Obsidian may feel unresponsive during a large run.
- **No auto-detect on file open.** Place Detection only runs when you explicitly invoke a command. It does not scan notes automatically as you open or edit them.

## Idempotency & re-running

Place Detection is safe to run multiple times on the same note or folder.

- Links that already have coordinates (`geo:lat,lng`) are skipped entirely.
- Links in the `[Name](geo:)` or `[Name](geo:free-form)` pre-geocoding forms are re-processed on each run until they receive coordinates. This lets you pre-annotate a batch of places and run the command later when you have network access.
- The `❓` suffix is preserved across re-runs. Removing it manually signals that you've verified the match.

If you want to force a re-geocode of an already-annotated link, delete the coordinates from the URI (leaving `geo:` or `geo:your query`) and run the command again.

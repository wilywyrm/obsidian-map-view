# Trip Routes

Trip Routes lets you define a multi-stop journey directly in a note and fetch a real walking route for each leg. Write a `maproute` code block, run **Fetch routes**, and Map View draws the full path on the map, stores it locally in your vault, and keeps it in sync as you edit.

![](/img/maproute.png)

## Quick Start

1. Open any note and add a fenced code block with the language tag `maproute`.
2. List your stops using the bracket-name syntax, one arrow per line:

    ````
    ```maproute
    [Eiffel Tower] --> [Louvre Museum]
    [Louvre Museum] --> [Notre-Dame Cathedral]
    tag:day1
    ```
    ````

3. Open the command palette (`Ctrl/Cmd+P`) and run **Map View: Fetch routes for current file**.
4. Map View contacts the GraphHopper API, draws the route on the map, and writes a sidecar GeoJSON block immediately below your `maproute` block.

That's it. The route persists across Obsidian restarts without any further API calls.

## Syntax

A `maproute` block contains one contiguous chain of segments plus optional tag lines.

```
[Marker Name] --> [Marker Name]
[Marker Name] --> [Marker Name]
tag:tagname
```

**Rules:**

- Each line is either a segment (`[A] --> [B]`) or a tag declaration (`tag:foo`).
- Marker names must match an existing marker in your vault (see [Marker Resolution](#marker-resolution)).
- The chain must be contiguous: the destination of one segment must be the source of the next.
- One chain per block. Split multi-day trips across multiple blocks if needed.
- There is no per-segment routing mode. All segments in a block share the same routing profile.

## Marker Resolution

When Map View resolves a name like `[Louvre Museum]`, it searches vault-wide for a marker whose display name matches exactly.

- **Exact match first.** If one marker has that name, it's used.
- **Lexicographic tiebreak.** If multiple markers share the same name, Map View picks the one whose source file path comes first alphabetically.
- **Ambiguity notice.** When a tiebreak is applied, Map View shows a notice in the status bar so you know which marker was chosen. Rename one of the conflicting markers to remove the ambiguity.

Markers can come from any supported source: note frontmatter `location:` fields, inline `[name](geo:lat,lng)` links, or GeoJSON layers.

## Sidecar Storage

After a successful fetch, Map View writes a `maproute-sidecar` GeoJSON block directly below your `maproute` block:

````
```maproute-sidecar
%% maproute-sidecar: {"userModified": false, ...geojson...}
```
````

Key details:

- **Positional adjacency.** The sidecar block must immediately follow the `maproute` block with no blank lines between them. If you move the `maproute` block, move the sidecar with it.
- **`userModified` protection.** If you manually edit the sidecar GeoJSON and set `"userModified": true`, Map View will never overwrite it during a fetch. This lets you hand-tune a route without losing your changes.
- **Local cache.** Storing routes in your vault is explicitly permitted under GraphHopper's Terms of Service §5.2, which allows client-side caching of route responses.
- The sidecar is plain text in your vault. It travels with your note in version control, sync, or export.

## Fetching Routes

**Command palette:** Run **Map View: Fetch routes for current file** to fetch all `maproute` blocks in the active note.

**Per-file lock.** Only one fetch runs per file at a time. If you trigger the command while a fetch is already in progress, the second call is ignored.

**HTTP 429 handling.** If GraphHopper returns a rate-limit response (HTTP 429), Map View pauses and retries after a short back-off. A notice appears in the status bar while waiting.

> **Notice:** The free GraphHopper tier allows approximately 500 route requests per day. Each segment in a `maproute` block counts as one request. A block with three segments uses three credits.

## Edge Promotion

Map View normally draws a straight polyline between two markers that are linked in your notes (wiki-links). When you declare a `[A] --> [B]` pair in a `maproute` block and fetch the route, that pair is **promoted**: the straight polyline is replaced by the real road-following route geometry.

- Promotion is per-view. Each open map container independently decides whether to show the promoted route or the original straight edge.
- The map toolbar offers a three-state toggle: **off** (straight edges only), **routes** (promoted routes only), **both** (overlay both).
- Removing the `maproute` block or its sidecar reverts the edge back to a straight polyline on the next map refresh.

## Distance Display

Hover over any fetched route segment on the map to see a tooltip with the distance for that leg.

- Distances are shown in kilometres for legs over 1 km, and in metres for shorter legs.
- The tooltip also shows the estimated walking time based on GraphHopper's foot profile.
- In v1, distance display is available for foot routing only. Other profiles will show distance but not time estimates.

## Filtering

Trip routes participate in the same tag and query system as all other Map View layers.

- **Block-level tags.** A `tag:day1` line inside a `maproute` block tags every segment in that block. Use this to show or hide entire legs with a query like `tag:day1`.
- **Page-level inheritance.** If the note containing the `maproute` block has frontmatter tags, those tags are inherited by all route segments in the file. A note tagged `#paris-trip` makes all its routes matchable with `tag:paris-trip`.
- **Display rules.** You can style routes with display rules just like any other path layer. Match on `tag:day1` to colour Monday's walk differently from Tuesday's.

## Marker Rename

**Known limitation:** Obsidian's built-in rename refactor updates wiki-links throughout your vault, but it does not update marker names inside `maproute` blocks.

If you rename a marker (by renaming its source note or changing its display name), you must update every `maproute` block that references it manually.

The quickest way is **Find & Replace** (`Ctrl/Cmd+H`) scoped to the affected files. Search for the old name in bracket syntax, e.g. `[Old Name]`, and replace with `[New Name]`.

A future version may hook into Obsidian's rename event to handle this automatically.

## Limitations

- **Foot routing only in v1.** The `maproute` feature currently uses the `foot` profile regardless of your global routing settings. Bike and car profiles are planned for a later release.
- **Single chain per block.** Each `maproute` block must contain exactly one contiguous path. Branching or disconnected segments are not supported. Use multiple blocks for multi-branch itineraries.
- **GraphHopper free tier.** The free plan allows approximately 500 route requests per day across all features (point-to-point routing and trip routes share the same quota). Heavy use of multi-stop trips can exhaust the daily limit quickly.
- **No offline routing.** Trip routes require a live GraphHopper API call. Once fetched and cached in the sidecar, the route displays offline, but re-fetching requires connectivity.

## GraphHopper API Setup

Trip Routes uses the same GraphHopper API key as the rest of Map View's routing features. If you've already configured routing, no additional setup is needed.

If you haven't set up GraphHopper yet:

1. Sign up at [graphhopper.com/dashboard/signup](https://graphhopper.com/dashboard/signup).
2. Obtain an API key from your dashboard.
3. Enter it in **Map View Settings → Routing → GraphHopper API key**.

See [Routing](routing.md) for full configuration details, including routing profiles and extra parameters.

## Troubleshooting

**"Each maproute must contain exactly one contiguous path"**
Your block has either a gap in the chain (segment B's destination doesn't match segment C's source) or multiple disconnected chains. Check that every destination marker matches the next source marker exactly, including capitalisation.

**"Marker X not found"**
No marker in your vault matches the name `X`. Check for typos, or confirm the note containing that marker is in your vault and has a valid `location:` field or inline geo-link.

**"Rate limit reached"**
You've hit the GraphHopper free tier limit of ~500 requests per day. Map View will retry automatically after the back-off window. If you need more capacity, upgrade your GraphHopper plan or wait until the quota resets at midnight UTC.

**Route not updating after editing the block**
If the sidecar has `"userModified": true`, Map View won't overwrite it. Either remove that flag or delete the sidecar block entirely, then run **Fetch routes** again.

**Sidecar block disappeared**
The sidecar must immediately follow the `maproute` block. If you inserted a blank line or moved content between them, Map View can't find the sidecar and treats the block as unfetched. Re-run **Fetch routes** to regenerate it.

/**
 * Regex patterns scoped to the trip-routes module.
 * Mirrors conventions from src/regex.ts.
 *
 * Case-sensitivity: maproute block fence is case-SENSITIVE — only ```maproute (lowercase)
 * is recognized. Mixed-case variants invite typo confusion.
 */

const r = String.raw;

// Shared character class content for tag characters: unicode letters, numbers,
// emoji (including variation selectors like U+FE0F), and punctuation allowed in tags.
const TAG_CHARS = r`\p{L}\p{N}\p{Extended_Pictographic}\p{So}\uFE00-\uFE0F_\/\-`;
// A complete tag pattern used inside larger regexes (no '#', no wildcard)
const INLINE_TAG_PATTERN = r`tag:[${TAG_CHARS}]+(?:[\s,.]+|$)`;

/**
 * Matches a complete ```maproute ... ``` fenced code block.
 *
 * Named capture groups:
 *   content — the block body (everything between the fences)
 *   tags    — optional "tag:foo tag:bar" line immediately after the closing ```
 *
 * Match: "```maproute\n[A] --> [B]\n```\ntag:day1"
 * No match: "```MapRoute\n...\n```" (uppercase rejected)
 */
export const MAPROUTE_BLOCK_PATTERN = new RegExp(
    '```maproute\\n(?<content>[^`]*)```[ \\t]*\\n?(?<tags>(' +
        INLINE_TAG_PATTERN +
        ')*)',
    'gu',
);

/**
 * Matches the --> arrow delimiter between bracket-name endpoints.
 * Only the exact two-dash form is valid.
 *
 * Match:  " --> "   (with surrounding whitespace)
 * Match:  "-->"     (no spaces)
 * No match: "->"  "=>" "==>"  (single or double equals)
 */
export const MAPROUTE_ARROW_PATTERN = /\s*-->\s*/gu;

/**
 * Matches a single [Marker Name] bracket reference.
 * Named capture group: name — the text inside the brackets (trimmed).
 *
 * Match:  "[Eiffel Tower]"        → name = "Eiffel Tower"
 * Match:  "[Café de Flore]"       → name = "Café de Flore"
 * Match:  "[A][B]"                → two separate matches: name="A", name="B"
 * No match: "[]"  (empty brackets rejected)
 * No match: "[[wikilink]]" (nested brackets rejected — [ and ] not allowed in name)
 */
export const BRACKET_NAME_PATTERN = /\[(?<name>[^\[\]\n]+)\]/gu;

/**
 * Matches invalid per-segment profile arrow variants that should be rejected.
 * These look like "-foot->", "-bike->", "--label->", etc.
 *
 * Match:  "[A] -foot-> [B]"
 * Match:  "[A] -bike-> [B]"
 * Match:  "[A] --label-> [B]"
 * No match: "[A] --> [B]"  (valid form)
 */
export const INVALID_ARROW_VARIANT_PATTERN = /-\w+->/u;

/**
 * Matches a "profile: <value>" line in the block body.
 * In v1 this line is silently ignored (M4 decision) but detected for logging.
 *
 * Match:  "profile: foot"
 * Match:  "profile: bike"
 * No match: "  profile: foot"  (leading whitespace — not trimmed at match site)
 */
export const PROFILE_LINE_PATTERN = /^profile:\s*\w+\s*$/u;

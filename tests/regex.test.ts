import { describe, it, expect } from 'vitest';
import * as regex from 'src/regex';

describe('INLINE_LOCATION_WITH_TAGS', () => {
    it('extracts name, lat, lng, and tags', () => {
        const input = '[Café](geo:32.1,35.2) tag:trip tag:food';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITH_TAGS)];
        expect(matches).toHaveLength(1);
        const m = matches[0];
        expect(m.groups?.name).toBe('Café');
        expect(m.groups?.lat).toBe('32.1');
        expect(m.groups?.lng).toBe('35.2');
        expect(m.groups?.tags).toContain('tag:trip');
        expect(m.groups?.tags).toContain('tag:food');
    });

    it('handles missing tags (tags group is empty)', () => {
        const input = '[Place](geo:32.1,35.2)';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITH_TAGS)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tags).toBe('');
    });

    it('extracts Hebrew name and tag', () => {
        const input = '[מקום](geo:32.1,35.2) tag:טיול';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITH_TAGS)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.name).toBe('מקום');
        expect(matches[0].groups?.tags).toContain('tag:טיול');
    });

    it('extracts emoji name', () => {
        // Note: INLINE_LOCATION_WITH_TAGS allows any chars in name (uses [^\]]*?)
        const input = '[🏕️](geo:32.1,35.2) tag:trip';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITH_TAGS)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.name).toBe('🏕️');
    });
});

describe('INLINE_LOCATION_WITHOUT_TAGS', () => {
    it('extracts name, lat, lng', () => {
        const input = '[Name](geo:32.1,35.2)';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITHOUT_TAGS)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.name).toBe('Name');
        expect(matches[0].groups?.lat).toBe('32.1');
        expect(matches[0].groups?.lng).toBe('35.2');
    });
});

describe('INLINE_LOCATION_OLD_SYNTAX', () => {
    it('extracts lat and lng from backtick syntax', () => {
        const input = '`location: [32.1, 35.2]`';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_OLD_SYNTAX)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.lat).toBe('32.1');
        expect(matches[0].groups?.lng).toBe('35.2');
    });

    it('extracts lat and lng without brackets', () => {
        const input = '`location: 32.1, 35.2`';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_OLD_SYNTAX)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.lat).toBe('32.1');
        expect(matches[0].groups?.lng).toBe('35.2');
    });
});

describe('FRONT_MATTER_LOCATION', () => {
    it('extracts lat and lng from array format', () => {
        const input = '---\nlocation: [32.1,35.2]\n---';
        const match = input.match(regex.FRONT_MATTER_LOCATION);
        expect(match).toBeTruthy();
        expect(match!.groups?.lat).toBe('32.1');
        expect(match!.groups?.lng).toBe('35.2');
    });
});

describe('FRONT_MATTER_LOCATION_V2', () => {
    it('extracts lat and lng from comma-separated format', () => {
        const input = '---\nlocation: 32.1,35.2\n---';
        const match = input.match(regex.FRONT_MATTER_LOCATION_V2);
        expect(match).toBeTruthy();
        expect(match!.groups?.lat).toBe('32.1');
        expect(match!.groups?.lng).toBe('35.2');
    });

    it('extracts lat and lng from quoted format', () => {
        const input = '---\nlocation: "32.1,35.2"\n---';
        const match = input.match(regex.FRONT_MATTER_LOCATION_V2);
        expect(match).toBeTruthy();
        expect(match!.groups?.lat).toBe('32.1');
        expect(match!.groups?.lng).toBe('35.2');
    });
});

describe('FRONT_MATTER_LOCATION_V3', () => {
    it('extracts lat and lng from list format', () => {
        const input = '---\nlocation:\n - "32.1,35.2"\n---';
        const match = input.match(regex.FRONT_MATTER_LOCATION_V3);
        expect(match).toBeTruthy();
        expect(match!.groups?.lat).toBe('32.1');
        expect(match!.groups?.lng).toBe('35.2');
    });
});

describe('COORDINATES', () => {
    it('extracts lat and lng named groups', () => {
        const match = '+40.123, -70.456'.match(regex.COORDINATES);
        expect(match).toBeTruthy();
        expect(match!.groups?.lat).toBe('+40.123');
        expect(match!.groups?.lng).toBe('-70.456');
    });

    it('extracts lat and lng without signs', () => {
        const match = '32.1, 35.2'.match(regex.COORDINATES);
        expect(match).toBeTruthy();
        expect(match!.groups?.lat).toBe('32.1');
        expect(match!.groups?.lng).toBe('35.2');
    });
});

describe('TAG_NAME_WITH_HEADER', () => {
    it('captures a simple ASCII tag', () => {
        const input = 'tag:#my-tag';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#my-tag');
    });

    it('captures Hebrew tag', () => {
        const input = 'tag:#טיול';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#טיול');
    });

    it('captures Japanese tag', () => {
        const input = 'tag:#旅行';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#旅行');
    });

    it('captures emoji tag', () => {
        const input = 'tag:#🌍';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#🌍');
    });

    it('captures emoji tag with variation selector (e.g. ☕️)', () => {
        // ☕️ = U+2615 + U+FE0F (variation selector-16)
        const input = 'tag:#☕️';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#☕️');
    });

    it('captures emoji tag with variation selector (e.g. ⚽️)', () => {
        const input = 'tag:#⚽️';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#⚽️');
    });

    it('captures accented tag', () => {
        const input = 'tag:#café';
        const matches = [...input.matchAll(regex.TAG_NAME_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#café');
    });
});

describe('TAG_NAME_WITH_HEADER_AND_WILDCARD', () => {
    it('captures a tag with wildcard', () => {
        const input = 'tag:#trip*';
        const matches = [
            ...input.matchAll(regex.TAG_NAME_WITH_HEADER_AND_WILDCARD),
        ];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#trip*');
    });

    it('captures emoji tag with variation selector', () => {
        const input = 'tag:#☕️';
        const matches = [
            ...input.matchAll(regex.TAG_NAME_WITH_HEADER_AND_WILDCARD),
        ];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('#☕️');
    });
});

describe('PATH_QUERY_WITH_HEADER', () => {
    it('captures a quoted path', () => {
        const input = 'path:"My Folder/sub"';
        const matches = [...input.matchAll(regex.PATH_QUERY_WITH_HEADER)];
        expect(matches).toHaveLength(1);
        expect(matches[0][1]).toBe('My Folder/sub');
    });
});

describe('INLINE_TAG_IN_NOTE', () => {
    it('captures an ASCII tag without #', () => {
        const input = 'tag:trip';
        const matches = [...input.matchAll(regex.INLINE_TAG_IN_NOTE)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tag).toBe('trip');
    });

    it('captures a Japanese tag', () => {
        const input = 'tag:旅行';
        const matches = [...input.matchAll(regex.INLINE_TAG_IN_NOTE)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tag).toBe('旅行');
    });

    it('captures an emoji tag (no variation selector)', () => {
        const input = 'tag:🌍';
        const matches = [...input.matchAll(regex.INLINE_TAG_IN_NOTE)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tag).toBe('🌍');
    });

    it('captures an emoji tag with variation selector (e.g. ☕️)', () => {
        const input = 'tag:☕️';
        const matches = [...input.matchAll(regex.INLINE_TAG_IN_NOTE)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tag).toBe('☕️');
    });
});

describe('INLINE_LOCATION_WITH_TAGS emoji tags', () => {
    it('extracts emoji tag without variation selector', () => {
        const input = '[Café](geo:32.1,35.2) tag:🌍';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITH_TAGS)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tags).toContain('tag:🌍');
    });

    it('extracts emoji tag with variation selector (e.g. ☕️)', () => {
        const input = '[Café](geo:32.1,35.2) tag:☕️';
        const matches = [...input.matchAll(regex.INLINE_LOCATION_WITH_TAGS)];
        expect(matches).toHaveLength(1);
        expect(matches[0].groups?.tags).toContain('tag:☕️');
    });
});

describe('place detection regex', () => {
    describe('INLINE_LOCATION_WITH_OPTIONAL_QUESTION', () => {
        it('matches plain geo link without question mark', () => {
            const input = '[Café](geo:32.1,35.2)';
            const matches = [
                ...input.matchAll(regex.INLINE_LOCATION_WITH_OPTIONAL_QUESTION),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.name).toBe('Café');
            expect(matches[0].groups?.lat).toBe('32.1');
            expect(matches[0].groups?.lng).toBe('35.2');
            expect(matches[0].groups?.uncertain).toBeUndefined();
        });

        it('matches geo link with trailing question mark emoji', () => {
            const input = '[Café](geo:32.1,35.2) ❓';
            const matches = [
                ...input.matchAll(regex.INLINE_LOCATION_WITH_OPTIONAL_QUESTION),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.uncertain).toBe('❓');
        });

        it('matches geo link with whitespace and question mark', () => {
            const input = '[Place](geo:40.7,-74.0)  ❓';
            const matches = [
                ...input.matchAll(regex.INLINE_LOCATION_WITH_OPTIONAL_QUESTION),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.name).toBe('Place');
            expect(matches[0].groups?.uncertain).toBe('❓');
        });

        it('does not match garbled input', () => {
            const input = '[Name](geo:invalid,data)';
            const matches = [
                ...input.matchAll(regex.INLINE_LOCATION_WITH_OPTIONAL_QUESTION),
            ];
            expect(matches).toHaveLength(0);
        });
    });

    describe('WIKILINK_PATTERN', () => {
        it('matches simple wikilink', () => {
            const input = '[[Note Name]]';
            const matches = [...input.matchAll(regex.WIKILINK_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.content).toBe('Note Name');
        });

        it('matches wikilink with alias', () => {
            const input = '[[Note Name|Display Text]]';
            const matches = [...input.matchAll(regex.WIKILINK_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.content).toBe('Note Name|Display Text');
        });

        it('does not match single bracket', () => {
            const input = '[Single Bracket]';
            const matches = [...input.matchAll(regex.WIKILINK_PATTERN)];
            expect(matches).toHaveLength(0);
        });
    });

    describe('INLINE_CODE_PATTERN', () => {
        it('matches single backtick code', () => {
            const input = 'Use `const x = 5` in code';
            const matches = [...input.matchAll(regex.INLINE_CODE_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.code).toBe('const x = 5');
        });

        it('matches content between single backticks even in double backtick context', () => {
            const input = '``code``';
            const matches = [...input.matchAll(regex.INLINE_CODE_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.code).toBe('code');
        });
    });

    describe('FENCED_CODE_BLOCK_PATTERN', () => {
        it('matches simple fenced code block', () => {
            const input = '```\ncode here\n```';
            const matches = [
                ...input.matchAll(regex.FENCED_CODE_BLOCK_PATTERN),
            ];
            expect(matches).toHaveLength(1);
        });

        it('matches fenced code block with language tag', () => {
            const input = '```javascript\nconst x = 5;\n```';
            const matches = [
                ...input.matchAll(regex.FENCED_CODE_BLOCK_PATTERN),
            ];
            expect(matches).toHaveLength(1);
        });

        it('matches multiline fenced code block', () => {
            const input = '```\nline 1\nline 2\nline 3\n```';
            const matches = [
                ...input.matchAll(regex.FENCED_CODE_BLOCK_PATTERN),
            ];
            expect(matches).toHaveLength(1);
        });
    });

    describe('URL_PATTERN', () => {
        it('matches https URL', () => {
            const input = 'Visit https://example.com for more info';
            const matches = [...input.matchAll(regex.URL_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][0]).toBe('https://example.com');
        });

        it('matches http URL', () => {
            const input = 'Go to http://example.com now';
            const matches = [...input.matchAll(regex.URL_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][0]).toBe('http://example.com');
        });

        it('matches www URL', () => {
            const input = 'Check www.example.com today';
            const matches = [...input.matchAll(regex.URL_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][0]).toBe('www.example.com');
        });
    });

    describe('FRONTMATTER_BLOCK_PATTERN', () => {
        it('matches frontmatter block at start of note', () => {
            const input = '---\ntitle: My Note\ntags: trip\n---\nContent here';
            const matches = [
                ...input.matchAll(regex.FRONTMATTER_BLOCK_PATTERN),
            ];
            expect(matches).toHaveLength(1);
        });

        it('matches frontmatter block even in middle of note (gm flag matches line start)', () => {
            const input =
                'Some content\n---\ntitle: My Note\n---\nMore content';
            const matches = [
                ...input.matchAll(regex.FRONTMATTER_BLOCK_PATTERN),
            ];
            expect(matches).toHaveLength(1);
        });
    });

    describe('LIST_ITEM_PATTERN', () => {
        it('matches list item with dash', () => {
            const input = '- Item one';
            const matches = [...input.matchAll(regex.LIST_ITEM_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][2]).toBe('Item one');
        });

        it('matches list item with asterisk', () => {
            const input = '* Item two';
            const matches = [...input.matchAll(regex.LIST_ITEM_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][2]).toBe('Item two');
        });

        it('matches list item with plus', () => {
            const input = '+ Item three';
            const matches = [...input.matchAll(regex.LIST_ITEM_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][2]).toBe('Item three');
        });
    });

    describe('BOLD_PATTERN', () => {
        it('matches bold text with double asterisks', () => {
            const input = 'This is **bold text** here';
            const matches = [...input.matchAll(regex.BOLD_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][1]).toBe('bold text');
        });

        it('matches bold text with double underscores', () => {
            const input = 'This is __bold text__ here';
            const matches = [...input.matchAll(regex.BOLD_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][2]).toBe('bold text');
        });
    });

    describe('MARKDOWN_LINK_PATTERN', () => {
        it('matches plain markdown link', () => {
            const input = '[Link Text](https://example.com)';
            const matches = [...input.matchAll(regex.MARKDOWN_LINK_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][1]).toBe('Link Text');
            expect(matches[0][2]).toBe('https://example.com');
        });

        it('matches markdown link with geo protocol', () => {
            const input = '[Place](geo:32.1,35.2)';
            const matches = [...input.matchAll(regex.MARKDOWN_LINK_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][1]).toBe('Place');
            expect(matches[0][2]).toBe('geo:32.1,35.2');
        });
    });

    describe('VISIT_PROSE_PATTERN', () => {
        it('matches visit prose with multiple places', () => {
            const input = 'We visited Paris, London, and Rome last summer';
            const matches = [...input.matchAll(regex.VISIT_PROSE_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.places).toBeTruthy();
        });

        it('does not match casual use of visit', () => {
            const input = 'The visit was nice and relaxing';
            const matches = [...input.matchAll(regex.VISIT_PROSE_PATTERN)];
            expect(matches).toHaveLength(0);
        });
    });

    describe('MANUAL_GEOCODE_PLACEHOLDER_PATTERN', () => {
        it('matches empty geo placeholder', () => {
            const input = '[Place Name](geo:)';
            const matches = [
                ...input.matchAll(regex.MANUAL_GEOCODE_PLACEHOLDER_PATTERN),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.name).toBe('Place Name');
            expect(matches[0].groups?.value).toBe('');
        });

        it('matches geo placeholder with free-form query', () => {
            const input = '[Eiffel Tower](geo:Paris, France)';
            const matches = [
                ...input.matchAll(regex.MANUAL_GEOCODE_PLACEHOLDER_PATTERN),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.name).toBe('Eiffel Tower');
            expect(matches[0].groups?.value).toBe('Paris, France');
        });

        it('matches geo placeholder with URI parameters', () => {
            const input = '[Museum](geo:?q=art+museum&lat=40.7)';
            const matches = [
                ...input.matchAll(regex.MANUAL_GEOCODE_PLACEHOLDER_PATTERN),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.name).toBe('Museum');
            expect(matches[0].groups?.value).toBe('?q=art+museum&lat=40.7');
        });

        it('matches already-geocoded link (pattern matches, consumer filters)', () => {
            const input = '[Place](geo:48.85,2.29)';
            const matches = [
                ...input.matchAll(regex.MANUAL_GEOCODE_PLACEHOLDER_PATTERN),
            ];
            expect(matches).toHaveLength(1);
            expect(matches[0].groups?.value).toBe('48.85,2.29');
        });
    });

    describe('HEADING_PATTERN', () => {
        it('matches markdown heading with single hash', () => {
            const input = '# Day 1: Tokyo';
            const matches = [...input.matchAll(regex.HEADING_PATTERN)];
            expect(matches).toHaveLength(1);
            expect(matches[0][0]).toBe('# Day 1: Tokyo');
        });

        it('does not match bold text (bold is not excluded)', () => {
            const input = '**Paris**';
            const matches = [...input.matchAll(regex.HEADING_PATTERN)];
            expect(matches).toHaveLength(0);
        });
    });
});

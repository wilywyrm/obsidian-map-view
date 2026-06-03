import {
    type App,
    type Editor,
    type EditorPosition,
    EditorSuggest,
    type EditorSuggestContext,
    type EditorSuggestTriggerInfo,
    type TFile,
} from 'obsidian';
import type { MarkerNameIndex } from 'src/mapRoute/markerNameIndex';

/** Suggestion info returned by getSuggestions */
export interface MarkerSuggestInfo {
    /** The marker name to insert */
    name: string;
    /** How many markers share this name (> 1 = will use lex tiebreak) */
    markerCount: number;
    /** Sample file path for disambiguation hint */
    samplePath: string;
    context: EditorSuggestContext;
}

/**
 * EditorSuggest for autocompleting [Marker Name] endpoints inside ```maproute``` blocks.
 *
 * M3 locking: EditorSuggest works in both Source Mode AND Live Preview.
 * Trigger: cursor is inside [ ] brackets AND inside a ```maproute``` fenced block.
 */
export class MapRouteSuggest extends EditorSuggest<MarkerSuggestInfo> {
    private index: MarkerNameIndex;

    constructor(app: App, index: MarkerNameIndex) {
        super(app);
        this.index = index;
    }

    /**
     * Determine whether to show suggestions.
     * Only fires if:
     *  1. Cursor is inside an open [ bracket (not yet closed on the same line)
     *  2. The cursor is within a ```maproute ... ``` fenced block
     */
    onTrigger(
        cursor: EditorPosition,
        editor: Editor,
        _file: TFile,
    ): EditorSuggestTriggerInfo | null {
        const currentLine = editor.getLine(cursor.line);

        // 1. Find the opening [ before the cursor on the current line
        const textBeforeCursor = currentLine.slice(0, cursor.ch);
        const lastOpenBracket = textBeforeCursor.lastIndexOf('[');
        if (lastOpenBracket < 0) return null;

        // Ensure there's no closing ] between the [ and the cursor
        const betweenBracketAndCursor = textBeforeCursor.slice(
            lastOpenBracket + 1,
        );
        if (betweenBracketAndCursor.includes(']')) return null;

        // Don't trigger inside [[ (wiki-link)
        if (
            lastOpenBracket > 0 &&
            textBeforeCursor[lastOpenBracket - 1] === '['
        )
            return null;

        // 2. Scan backward (up to 50 lines) to find ```maproute opener
        const maxLookback = Math.max(0, cursor.line - 50);
        let inMaprouteBlock = false;
        for (let lineIdx = cursor.line - 1; lineIdx >= maxLookback; lineIdx--) {
            const line = editor.getLine(lineIdx).trim();
            if (line === '```maproute') {
                inMaprouteBlock = true;
                break;
            }
            // Hit a different code fence — stop scanning
            if (line.startsWith('```') && line !== '```') break;
            // Hit a closing fence — means we're not inside a block
            if (line === '```') break;
        }

        if (!inMaprouteBlock) return null;

        // Cursor is inside [ ] inside a maproute block — return trigger info
        const query = betweenBracketAndCursor; // text after [ and before cursor
        return {
            start: { line: cursor.line, ch: lastOpenBracket + 1 },
            end: { line: cursor.line, ch: cursor.ch },
            query,
        };
    }

    getSuggestions(context: EditorSuggestContext): MarkerSuggestInfo[] {
        const query = context.query.toLowerCase();
        const names = this.index.allNames();
        return names
            .filter((name) => name.toLowerCase().includes(query))
            .slice(0, 20) // cap at 20 suggestions for performance
            .map((name) => {
                const markers = this.index.lookup(name);
                return {
                    name,
                    markerCount: markers.length,
                    samplePath: markers[0]?.file.path ?? '',
                    context,
                };
            });
    }

    renderSuggestion(value: MarkerSuggestInfo, el: HTMLElement): void {
        el.createEl('div', { text: value.name, cls: 'maproute-suggest-name' });
        if (value.markerCount > 1) {
            el.createEl('small', {
                text: `(${value.markerCount} markers — using ${value.samplePath})`,
                cls: 'maproute-suggest-hint',
            });
        }
    }

    selectSuggestion(
        value: MarkerSuggestInfo,
        _evt: MouseEvent | KeyboardEvent,
    ): void {
        const editor = value.context.editor;
        const cursor = editor.getCursor();
        const currentLine = editor.getLine(cursor.line);
        const textBeforeCursor = currentLine.slice(0, cursor.ch);
        const lastOpenBracket = textBeforeCursor.lastIndexOf('[');

        // Replace the text between [ and cursor with the selected name
        // The [ itself is NOT replaced (cursor is after [, before the name)
        editor.replaceRange(
            value.name,
            { line: cursor.line, ch: lastOpenBracket + 1 },
            { line: cursor.line, ch: cursor.ch },
        );

        // Move cursor to just after the inserted name (before any existing ] )
        editor.setCursor({
            line: cursor.line,
            ch: lastOpenBracket + 1 + value.name.length,
        });
    }
}

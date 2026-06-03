import type { TFile } from 'obsidian';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import type { FileMarker } from 'src/fileMarker';

/**
 * Branded string for a marker name reference typed in a maproute block
 */
export type BracketName = string & { readonly __brand: 'BracketName' };

/**
 * A single A→B hop within a maproute chain
 */
export interface Segment {
    from: BracketName;
    to: BracketName;
    /** True when from === to (self-loop); should be skipped at fetch time */
    selfLoop?: boolean;
}

/**
 * One chain (e.g. "[A] --> [B] --> [C]") plus its optional fetched geojson.
 * If `inlineGeojson` is set, it lives on the line immediately below `rawLine`
 * inside the maproute block body.
 */
export interface ChainInfo {
    /** The original chain line text, e.g. "[A] --> [B] --> [C] :::#ff0000" (trimEnd, not trimStart) */
    rawLine: string;
    /** Parsed A→B hops for this chain */
    segments: Segment[];
    /** Parsed inline FeatureCollection from the JSON line immediately below this chain, or null */
    inlineGeojson: SidecarFeatureCollection | null;
    /** 0-based line index of this chain's line within the block body */
    lineIndexInBody: number;
    /** Mermaid-style `:::color` suffix on the chain line, parsed for path styling. */
    style?: { color: string };
}

/**
 * The fully parsed state of one maproute fenced code block
 */
export interface MapRouteBlock {
    chains: ChainInfo[];
    tags: string[];
    /** Raw "profile: bike" line if present (silently ignored in v1) */
    rawProfileLine: string | null;
    sourceFile: TFile;
    lineStart: number;
    lineEnd: number;
    /** Positional identifier: "${sourceFile.path}:${lineStart}" (M1=positional) */
    blockId: string;
    parseErrors: string[];
}

/**
 * A Segment with both endpoints resolved to actual FileMarker objects
 */
export interface ResolvedSegment {
    from: FileMarker;
    to: FileMarker;
}

/**
 * Properties stored on each Feature inside the sidecar GeoJSON
 */
export interface SidecarFeatureProperties {
    from: string;
    to: string;
    profile: 'foot';
    distanceMeters: number;
    timeMinutes: number;
    /** ISO-8601 timestamp of when this segment was fetched */
    fetchedAt: string;
    /** Set to true by the user to protect this Feature from being overwritten on re-fetch */
    userModified: boolean;
}

/**
 * A GeoJSON Feature representing one routed segment
 */
export type SidecarFeature = Feature<LineString, SidecarFeatureProperties>;

/**
 * The FeatureCollection written as the sidecar block
 */
export interface SidecarFeatureCollection extends FeatureCollection<
    LineString,
    SidecarFeatureProperties
> {
    properties?: { userModified: boolean };
}

/**
 * Result of resolving a bracket-name against the MarkerNameIndex
 */
export interface MarkerNameResolution {
    /** null when name not found in vault */
    marker: FileMarker | null;
    /** true when multiple markers share the same name with different coordinates */
    ambiguous: boolean;
    /** files containing the losing candidates when ambiguous */
    others: TFile[];
}

/**
 * Result returned by fetchSegmentsSequentially
 */
export interface FetchResult {
    fetched: SidecarFeature[];
    skipped: Array<{
        segment: Segment;
        reason:
            | 'missing-marker'
            | 'self-loop'
            | 'rate-limit'
            | 'api-error'
            | 'aborted';
    }>;
}

/**
 * The only routing profile supported in v1
 */
export type MapRouteProfile = 'foot';

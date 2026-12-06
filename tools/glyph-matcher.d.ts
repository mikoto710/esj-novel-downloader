export interface GlyphProfile {
    font: string;
    aliases: readonly string[];
    unitsPerEm: number;
    weight: number;
    outlines: Readonly<Record<string, string>>;
    normalized?: Readonly<Record<string, string>>;
    landmarks: Readonly<Record<string, readonly (readonly [string, readonly number[]])[]>>;
}

export function matchGlyphs(
    fontBytes: Uint8Array,
    characters: string,
    profiles: readonly GlyphProfile[]
): Promise<Record<string, string | null> | null>;

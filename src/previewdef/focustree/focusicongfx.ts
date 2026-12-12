import { uniq } from 'lodash';
import { mapWithConcurrency } from '../../util/common';

const assetLookupConcurrency = 8;

export interface FocusIconGfxResolver {
    resolveIndexedFiles(gfxNames: readonly string[]): Promise<ReadonlyMap<string, string>>;
    listInterfaceGfxFiles(): Promise<string[]>;
    readSpriteNames(gfxFile: string): Promise<string[]>;
    readSpriteTextureFiles?(gfxFile: string, names: ReadonlySet<string>): Promise<Record<string, string | undefined>>;
    readTextureExpiryToken?(textureFile: string): Promise<string>;
    priorityGfxFiles?: readonly string[];
    fallbackScanLimit?: number;
    throwIfCancelled?(): void;
}

export interface FocusIconAssetResolution {
    gfxFiles: string[];
    gfxFileByIconName: Record<string, string>;
    textureFiles: string[];
    textureFileByIconName: Record<string, string>;
    textureExpiryTokenByIconName: Record<string, string>;
    unresolvedIconNames: string[];
    styleSignature: string;
}

export type FocusIconGfxAssets = FocusIconAssetResolution;

export class FocusAssetResolver {
    constructor(private readonly resolver: FocusIconGfxResolver) {}

    public resolve(assetKeys: readonly (string | undefined)[]): Promise<FocusIconAssetResolution> {
        return resolveFocusIconGfxAssets([...assetKeys], this.resolver);
    }
}

export async function resolveFocusIconGfxFiles(
    iconNames: (string | undefined)[],
    resolver: FocusIconGfxResolver,
): Promise<string[]> {
    return (await resolveFocusIconGfxAssets(iconNames, resolver)).gfxFiles;
}

export function createEmptyFocusIconAssetResolution(): FocusIconAssetResolution {
    return createFocusIconAssetResolution({
        gfxFiles: [],
        gfxFileByIconName: {},
        textureFiles: [],
        textureFileByIconName: {},
        textureExpiryTokenByIconName: {},
        unresolvedIconNames: [],
    });
}

export async function resolveFocusIconGfxAssets(
    iconNames: (string | undefined)[],
    resolver: FocusIconGfxResolver,
): Promise<FocusIconAssetResolution> {
    const uniqueIconNames = uniq(iconNames.filter(isResolvableFocusIconName));
    const resolvedFiles = new Set<string>();
    const unresolvedNames = new Set<string>(uniqueIconNames);
    const resolvedIconNamesByFile = new Map<string, Set<string>>();
    const gfxFileByIconName = new Map<string, string>();
    const scannedGfxFiles = new Set<string>();

    const addResolvedIcon = (gfxFile: string, iconName: string) => {
        resolvedFiles.add(gfxFile);
        gfxFileByIconName.set(iconName, gfxFile);
        const iconNamesForFile = resolvedIconNamesByFile.get(gfxFile) ?? new Set<string>();
        iconNamesForFile.add(iconName);
        resolvedIconNamesByFile.set(gfxFile, iconNamesForFile);
    };

    const scanGfxFile = async (gfxFile: string): Promise<void> => {
        resolver.throwIfCancelled?.();
        if (unresolvedNames.size === 0) {
            return;
        }

        const normalizedGfxFile = normalizeGfxFileKey(gfxFile);
        if (scannedGfxFiles.has(normalizedGfxFile)) {
            return;
        }

        scannedGfxFiles.add(normalizedGfxFile);
        let spriteNames: Set<string>;
        try {
            spriteNames = new Set(await resolver.readSpriteNames(gfxFile));
        } catch {
            resolver.throwIfCancelled?.();
            return;
        }
        resolver.throwIfCancelled?.();

        for (const unresolvedName of unresolvedNames) {
            if (spriteNames.has(unresolvedName)) {
                unresolvedNames.delete(unresolvedName);
                addResolvedIcon(gfxFile, unresolvedName);
            }
        }
    };

    for (const gfxFile of resolver.priorityGfxFiles ?? []) {
        await scanGfxFile(gfxFile);
    }

    if (unresolvedNames.size > 0) {
        resolver.throwIfCancelled?.();
        const indexedFiles = await resolver.resolveIndexedFiles([...unresolvedNames]);
        resolver.throwIfCancelled?.();
        for (const iconName of unresolvedNames) {
            const indexedFile = indexedFiles.get(iconName);
            if (indexedFile) {
                unresolvedNames.delete(iconName);
                addResolvedIcon(indexedFile, iconName);
            }
        }
    }

    // Zero disables fallback scans entirely; even enumerating the catalog can be expensive.
    if (unresolvedNames.size > 0 && resolver.fallbackScanLimit !== 0) {
        resolver.throwIfCancelled?.();
        const fallbackGfxFiles = prioritizeFallbackGfxFiles(
            await resolver.listInterfaceGfxFiles(),
            resolver.priorityGfxFiles ?? [],
            resolver.fallbackScanLimit,
        );
        for (const gfxFile of fallbackGfxFiles) {
            if (unresolvedNames.size === 0) {
                break;
            }
            await scanGfxFile(gfxFile);
        }
    }

    resolver.throwIfCancelled?.();
    const textureResolution = await resolveTextureFiles(resolvedIconNamesByFile, resolver);
    resolver.throwIfCancelled?.();
    return createFocusIconAssetResolution({
        gfxFiles: Array.from(resolvedFiles),
        gfxFileByIconName: Object.fromEntries(gfxFileByIconName),
        textureFiles: textureResolution.textureFiles,
        textureFileByIconName: textureResolution.textureFileByIconName,
        textureExpiryTokenByIconName: textureResolution.textureExpiryTokenByIconName,
        unresolvedIconNames: Array.from(unresolvedNames),
    });
}

function isResolvableFocusIconName(iconName: string | undefined): iconName is string {
    return !!iconName && iconName.trim().toUpperCase() !== 'GFX';
}

function prioritizeFallbackGfxFiles(
    gfxFiles: readonly string[],
    priorityGfxFiles: readonly string[],
    fallbackScanLimit: number | undefined,
): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    const add = (gfxFile: string) => {
        const key = normalizeGfxFileKey(gfxFile);
        if (seen.has(key)) {
            return;
        }

        seen.add(key);
        result.push(gfxFile);
    };

    priorityGfxFiles.forEach(add);
    let fallbackScanCount = 0;
    for (const gfxFile of gfxFiles) {
        if (fallbackScanLimit !== undefined && fallbackScanCount >= fallbackScanLimit) {
            break;
        }

        const before = result.length;
        add(gfxFile);
        if (result.length > before) {
            fallbackScanCount += 1;
        }
    }

    return result;
}

function normalizeGfxFileKey(gfxFile: string): string {
    return gfxFile.replace(/\\+/g, '/').toLowerCase();
}

async function resolveTextureFiles(
    resolvedIconNamesByFile: Map<string, Set<string>>,
    resolver: FocusIconGfxResolver,
): Promise<{
    textureFiles: string[];
    textureFileByIconName: Record<string, string>;
    textureExpiryTokenByIconName: Record<string, string>;
}> {
    if (!resolver.readSpriteTextureFiles) {
        return {
            textureFiles: [],
            textureFileByIconName: {},
            textureExpiryTokenByIconName: {},
        };
    }

    const textureFileByIconName = new Map<string, string>();
    const textureExpiryTokenByIconName = new Map<string, string>();
    const files = Array.from(resolvedIconNamesByFile);
    const sprites = await mapWithConcurrency(files, assetLookupConcurrency, async ([gfxFile, names]) => {
        resolver.throwIfCancelled?.();
        try {
            return await resolver.readSpriteTextureFiles!(gfxFile, names);
        } catch {
            resolver.throwIfCancelled?.();
            return undefined;
        }
    });

    // Merge in request order even when GFX reads complete out of order.
    for (const [index, byName] of sprites.entries()) {
        resolver.throwIfCancelled?.();
        if (!byName) { continue; }
        const [, iconNames] = files[index];
        for (const iconName of iconNames) {
            const texture = byName[iconName];
            if (typeof texture !== 'string' || !texture) { continue; }
            textureFileByIconName.set(iconName, texture.replace(/\\+/g, '/'));
        }
    }

    const textureFiles = [...new Set(textureFileByIconName.values())];
    if (resolver.readTextureExpiryToken) {
        const tokens = new Map(await mapWithConcurrency(textureFiles, assetLookupConcurrency, async file => {
            resolver.throwIfCancelled?.();
            let token: string;
            try {
                token = await resolver.readTextureExpiryToken!(file);
            } catch {
                token = '';
            }
            resolver.throwIfCancelled?.();
            return [file, token] as const;
        }));
        for (const [icon, texture] of textureFileByIconName) {
            textureExpiryTokenByIconName.set(icon, tokens.get(texture)!);
        }
    }

    return {
        textureFiles,
        textureFileByIconName: Object.fromEntries(textureFileByIconName),
        textureExpiryTokenByIconName: Object.fromEntries(textureExpiryTokenByIconName),
    };
}

function createFocusIconAssetResolution(
    resolution: Omit<FocusIconAssetResolution, 'styleSignature'>,
): FocusIconAssetResolution {
    return {
        ...resolution,
        styleSignature: JSON.stringify({
            gfxFileByIconName: sortedEntries(resolution.gfxFileByIconName),
            textureFileByIconName: sortedEntries(resolution.textureFileByIconName),
            textureExpiryTokenByIconName: sortedEntries(resolution.textureExpiryTokenByIconName),
            unresolvedIconNames: [...resolution.unresolvedIconNames].sort(),
        }),
    };
}

function sortedEntries(value: Record<string, string>): Array<[string, string]> {
    return Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
}

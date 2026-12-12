import { ContentLoader, LoadResultOD, Dependency, LoaderSession, mergeInLoadResult } from "../../util/loader/loader";
import {
    createFocusTreeSourceSnapshot,
    FocusTree,
    FocusTreeSourceSnapshot,
    getFocusTreeFromSourceSnapshot,
    getGfxNameForSearchFilter,
} from './schema';
import { parseHoi4File } from "../../hoiformat/hoiparser";
import { localize } from "../../util/i18n";
import { uniq, flatten } from "lodash";
import { getGfxContainerFilesByName } from "../../util/gfxindex";
import { isSharedFocusIndexEnabled } from "../../util/featureflags";
import { findFileByFocusKey, isSharedFocusIndexReady, tryFindFileByFocusKey } from "../../util/sharedFocusIndex";
import {
    addInlayGfxWarnings,
    getCachedInterfaceGfxFiles,
    getCachedInterfaceGfxSpriteNames,
    FocusInlayFileLoader,
    loadFocusInlayWindows,
    normalizeFocusInlayFile,
    resolveInlayGfxFiles,
    resolveInlayGuiWindows,
    resolveInlaysForTree,
} from "./inlay";
import { sortFocusWarnings } from "./focuslint";
import { FocusSpacingLoader } from "./focusspacing";
import { NumberPosition } from "../../util/common";
import { createEmptyFocusIconAssetResolution, FocusIconAssetResolution, resolveFocusIconGfxAssets } from "./focusicongfx";
import { getSpriteTextureFilesByGfxFile } from "../../util/image/imagecache";
import { addMissingFocusIconWarnings } from "./focusiconwarnings";
import { hoiFileExpiryToken } from "../../util/fileloader";
import { GuiFileLoader } from '../gui/loader';
import { findFocusWindow, FocusPresentation, FocusTitleStyleLoader, parseFocusTitleStyles } from './presentation';
import { measureSync } from '../../util/perf';

export interface FocusTreeLoaderResult {
    focusTrees: FocusTree[];
    gfxFiles: string[];
    focusIconGfxFileByName: Record<string, string>;
    focusIconAssetResolution: FocusIconAssetResolution;
    focusSpacing?: NumberPosition;
    deferredAssetLoad?: boolean;
    /** Undefined retains the unscoped API; an empty list prepares structure only. */
    assetTreeIds?: string[];
    presentation?: FocusPresentation;
    /** Explicit inlay dependency paths are forwarded through imported focus trees. */
    inlayFiles?: string[];
}

export type FocusTreeAssetLoadMode = 'full' | 'deferred';

export interface FocusTreeAssetScope {
    treeId?: string;
    treeIds?: readonly string[];
    /** Resolve icon assets only for these focuses; all tree structure and GUI templates remain. */
    focusIds?: readonly string[];
}

const focusesGFX = 'interface/goals.gfx';
const focusTreeGuiFile = 'interface/nationalfocusview.gui';

interface FocusTreeSourceSnapshotCache {
    key?: string;
    content?: string;
    snapshot?: FocusTreeSourceSnapshot;
}

/** Icon GFX resolution for one set of icon names; cleared when assets or presentation change. */
interface FocusIconAssetCache {
    revision?: number;
    key?: string;
    resolution?: FocusIconAssetResolution;
}

function collectPresentationSprites(presentation: FocusPresentation | undefined): string[] {
    if (!presentation) { return []; }
    const names = presentation.styles.map(style => style.unavailable!).filter(Boolean);
    if (presentation.item) { names.push('GFX_focus_unavailable'); }
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') { return; }
        for (const [key, child] of Object.entries(value)) {
            if ((key === 'spritetype' || key === 'quadtexturesprite') && typeof child === 'string') { names.push(child); }
            else if (child && typeof child === 'object') { visit(child); }
        }
    };
    visit(presentation.item);
    visit(presentation.continuous);
    return names;
}

export class FocusTreeLoader extends ContentLoader<FocusTreeLoaderResult> {
    constructor(
        file: string,
        contentProvider?: () => Promise<string>,
        private assetLoadMode: FocusTreeAssetLoadMode = 'full',
        private readonly sourceSnapshotCache: FocusTreeSourceSnapshotCache = {},
        private readonly sourceSnapshotKey?: string,
        private readonly priorityIconNames: string[] = [],
        private readonly iconAssetCache: FocusIconAssetCache = {},
        private readonly assetScope?: FocusTreeAssetScope,
    ) {
        super(file, contentProvider);
    }

    public createSnapshotLoader(
        contentProvider: () => Promise<string>,
        assetLoadMode: FocusTreeAssetLoadMode = this.assetLoadMode,
        sourceSnapshotKey?: string,
        assetScope?: FocusTreeAssetScope,
    ): FocusTreeLoader {
        const loader = new FocusTreeLoader(
            this.file,
            contentProvider,
            assetLoadMode,
            this.sourceSnapshotCache,
            sourceSnapshotKey,
            this.priorityIconNames,
            this.iconAssetCache,
            assetScope,
        );
        this.copyDependencyLoadersTo(loader);
        return loader;
    }

    public adoptDependencyLoadersFrom(source: FocusTreeLoader): void {
        this.replaceDependencyLoadersFrom(source);
    }

    public clearSourceSnapshot(): void {
        this.sourceSnapshotCache.key = undefined;
        this.sourceSnapshotCache.content = undefined;
        this.sourceSnapshotCache.snapshot = undefined;
    }

    public clearIconAssetResolution(): void {
        this.iconAssetCache.revision = (this.iconAssetCache.revision ?? 0) + 1;
        this.iconAssetCache.key = undefined;
        this.iconAssetCache.resolution = undefined;
    }

    public setPriorityIconNames(iconNames: readonly string[]): void {
        const unique = new Set(iconNames);
        this.priorityIconNames.length = 0;
        for (const name of unique) {
            if (name) { this.priorityIconNames.push(name); }
        }
    }

    protected async postLoad(content: string | undefined, dependencies: Dependency[], error: any, session: LoaderSession): Promise<LoadResultOD<FocusTreeLoaderResult>> {
        if (error || (content === undefined)) {
            throw error;
        }

        const deferAssetLoad = this.assetLoadMode === 'deferred';

        session.throwIfCancelled();
        const cachedSnapshot = this.sourceSnapshotCache.key === this.sourceSnapshotKey
            && this.sourceSnapshotCache.content === content
            ? this.sourceSnapshotCache.snapshot
            : undefined;
        const sourceSnapshot = cachedSnapshot ?? measureSync('focustree.sourceSnapshot', {
            file: this.file,
            cacheHit: false,
        }, () => {
            const node = parseHoi4File(content, localize('infile', 'In file {0}:\n', this.file));
            return createFocusTreeSourceSnapshot(node, this.file);
        });
        if (!cachedSnapshot) {
            this.sourceSnapshotCache.key = this.sourceSnapshotKey;
            this.sourceSnapshotCache.content = content;
            this.sourceSnapshotCache.snapshot = sourceSnapshot;
        }
        const parsedNode = sourceSnapshot.node;
        session.throwIfCancelled();
        const file = sourceSnapshot.file;

        const deferredSharedFocusIds = new Set<string>();
        if (isSharedFocusIndexEnabled()) {
            const dependencyPaths = new Set(dependencies.map(d => d.path));
            // A deferred load uses whatever a ready index layer already knows, e.g. a complete
            // workspace layer while global layers still build. A key is reported missing only
            // once every layer is ready; until then it is deferred to the full load.
            const canReportMissingSharedFocus = !deferAssetLoad || isSharedFocusIndexReady();
            for (const focusTree of file.focus_tree) {
                for (const sharedFocus of focusTree.shared_focus) {
                    session.throwIfCancelled();
                    if (!sharedFocus) {
                        continue;
                    }
                    const filePath = deferAssetLoad
                        ? tryFindFileByFocusKey(sharedFocus)
                        : await findFileByFocusKey(sharedFocus);
                    if (deferAssetLoad && filePath === undefined && !canReportMissingSharedFocus) {
                        deferredSharedFocusIds.add(sharedFocus);
                        continue;
                    }
                    if (filePath && !dependencyPaths.has(filePath)) {
                        dependencyPaths.add(filePath);
                        dependencies.push({ type: 'focus', path: filePath });
                    }
                }
            }
        }

        const focusTreeDependencies = dependencies.filter(d => d.type === 'focus').map(d => d.path);
        const focusTreeDependencyLoaderType = deferAssetLoad ? DeferredFocusTreeLoader
            : this.assetScope ? StructuralFocusTreeLoader : FullFocusTreeDependencyLoader;
        const focusTreeDepFiles = await this.loaderDependencies.loadMultiple(focusTreeDependencies, session, focusTreeDependencyLoaderType);
        session.throwIfCancelled();
        const focusGuiDependencies = uniq([focusTreeGuiFile, ...dependencies.filter(d => d.type === 'gui').map(d => d.path)]);
        const focusSpacingDepFiles = await this.loaderDependencies.loadMultiple(focusGuiDependencies, session, FocusSpacingLoader);
        session.throwIfCancelled();
        const focusSpacing = focusSpacingDepFiles.map(file => file.result.focusSpacing).find(spacing => spacing !== undefined);
        const presentationGuiFiles = deferAssetLoad || this.assetScope?.treeId === '' ? [] : await this.loaderDependencies.loadMultiple(
            focusGuiDependencies, session, GuiFileLoader);
        const styleFiles = deferAssetLoad ? [] : await this.loaderDependencies.loadMultiple(
            ['common/national_focus/00_titlebar_styles.txt'], session, FocusTitleStyleLoader);
        const windows = presentationGuiFiles.flatMap(f => f.result.guiFiles).flatMap(f => f.data.guitypes)
            .flatMap(gui => [...gui.containerwindowtype, ...gui.windowtype]);
        const presentation: FocusPresentation | undefined = deferAssetLoad ? undefined : {
            item: findFocusWindow(windows, 'national_focus_item'),
            continuous: findFocusWindow(windows, 'continuous_focus_window'),
            styles: [...parseFocusTitleStyles(parsedNode), ...focusTreeDepFiles.flatMap(f => f.result.presentation?.styles ?? []),
                ...styleFiles.flatMap(f => f.result)],
        };
        session.throwIfCancelled();

        const importedFocusTrees = focusTreeDepFiles.flatMap(f => f.result.focusTrees);

        const focusTrees = getFocusTreeFromSourceSnapshot(sourceSnapshot, importedFocusTrees);
        if (deferredSharedFocusIds.size > 0) {
            for (const focusTree of focusTrees) {
                focusTree.warnings = focusTree.warnings.filter(warning =>
                    warning.code !== 'shared-focus-target-missing' || !deferredSharedFocusIds.has(warning.source));
            }
        }
        focusTrees.push(...importedFocusTrees.filter(tree => tree.kind === 'joint' && !focusTrees.some(localTree => localTree.id === tree.id)));

        const selectedAssetTree = focusTrees.find(tree => tree.id === this.assetScope?.treeId) ?? focusTrees[0];
        const assetTreeIds = this.assetScope?.treeIds;
        const assetTrees = !this.assetScope ? focusTrees : this.assetScope.treeId === '' ? []
            : assetTreeIds ? focusTrees.filter(tree => tree === selectedAssetTree || assetTreeIds.includes(tree.id))
            : selectedAssetTree ? [selectedAssetTree] : [];
        const explicitInlayFiles = uniq([
            ...focusTreeDepFiles.flatMap(dependency => dependency.result.inlayFiles ?? []),
            ...dependencies.filter(dependency => dependency.type === 'focus_inlay_window').map(dependency => dependency.path),
        ].map(normalizeFocusInlayFile));
        const hasInlayRefs = !deferAssetLoad && focusTrees.some(focusTree => focusTree.inlayWindowRefs.length > 0);
        let loadedInlayFiles: string[] = explicitInlayFiles;
        if (!hasInlayRefs) {
            for (const focusTree of focusTrees) {
                session.throwIfCancelled();
                focusTree.inlayWindows = [];
                focusTree.inlayConditionExprs = [];
                focusTree.warnings = sortFocusWarnings(focusTree.warnings);
            }
        } else {
            const inlayDepFiles = await this.loaderDependencies.loadMultiple(explicitInlayFiles, session, FocusInlayFileLoader);
            session.throwIfCancelled();
            const loadedInlays = await loadFocusInlayWindows(inlayDepFiles.map(dependency => dependency.result), session);
            session.throwIfCancelled();
            loadedInlayFiles = uniq([...explicitInlayFiles, ...loadedInlays.files]);
            for (const focusTree of focusTrees) {
                session.throwIfCancelled();
                const resolved = resolveInlaysForTree(focusTree.inlayWindowRefs, loadedInlays.inlays);
                focusTree.inlayWindows = resolved.inlayWindows;
                focusTree.inlayConditionExprs = resolved.inlayConditionExprs;
                if (focusTree.inlayWindowRefs.length > 0) {
                    focusTree.warnings.push(...loadedInlays.warnings);
                }
                focusTree.warnings.push(...resolved.warnings);
                focusTree.warnings = sortFocusWarnings(focusTree.warnings);
            }
        }

        const allInlays = assetTrees.flatMap(ft => ft.inlayWindows);
        const guiResolution = deferAssetLoad
            ? { guiFiles: [], gfxFiles: [], dependencies: [], warnings: [] as ReturnType<typeof sortFocusWarnings> }
            : await resolveInlayGuiWindows(allInlays, session);
        session.throwIfCancelled();
        if (!deferAssetLoad) {
            for (const focusTree of assetTrees) {
                session.throwIfCancelled();
                focusTree.warnings.push(...guiResolution.warnings.filter(w => focusTree.inlayWindows.some(inlay => inlay.id === w.source)));
                focusTree.warnings = sortFocusWarnings(focusTree.warnings);
            }
        }

        const inlayGfxResolution = deferAssetLoad
            ? { resolvedFiles: [] }
            : await resolveInlayGfxFiles(allInlays);
        session.throwIfCancelled();
        if (!deferAssetLoad) {
            for (const focusTree of assetTrees) {
                session.throwIfCancelled();
                addInlayGfxWarnings(focusTree.inlayWindows, focusTree.warnings);
                focusTree.warnings = sortFocusWarnings(focusTree.warnings);
            }
        }

        const assetFocusIds = this.assetScope?.focusIds && new Set(this.assetScope.focusIds);
        const focusIconNames = deferAssetLoad
            ? []
            : assetTrees
                .flatMap(ft => Object.values(ft.focuses))
                .filter(focus => !assetFocusIds || assetFocusIds.has(focus.id))
                .flatMap(focus => [
                    ...focus.icon.map(icon => icon.icon),
                    focus.overlay,
                    ...focus.searchFilters.map(getGfxNameForSearchFilter),
                ])
                .concat(assetTrees.flatMap(tree => (tree.searchFilters ?? []).map(filter => `GFX_${filter}`)))
                .filter((icon): icon is string => icon !== undefined);
        const uniqueInlayFiles = Array.from(new Set([
            ...loadedInlayFiles,
            ...allInlays.map(inlay => inlay.file),
        ]));
        const explicitGfxDependencies = uniq([
            ...presentationGuiFiles.flatMap(f => f.result.gfxFiles),
            ...guiResolution.gfxFiles,
            ...dependencies.filter(d => d.type === 'gfx').map(d => d.path),
            ...flatten(focusTreeDepFiles.map(f => f.result.gfxFiles)),
        ]);
        const remainingIconNames = new Set(focusIconNames);
        const iconAssetNames: string[] = [];
        for (const name of this.priorityIconNames) {
            if (remainingIconNames.delete(name)) { iconAssetNames.push(name); }
        }
        for (const name of remainingIconNames) { iconAssetNames.push(name); }
        for (const name of collectPresentationSprites(presentation)) { iconAssetNames.push(name); }
        // Edits rarely change which icons a file uses; reuse the last resolution of the same set.
        const iconAssetKey = deferAssetLoad || assetTrees.length === 0
            ? undefined
            : JSON.stringify([Array.from(new Set(iconAssetNames)).sort(), explicitGfxDependencies]);
        const iconAssetRevision = this.iconAssetCache.revision;
        const cachedIconGfxAssets = iconAssetKey !== undefined && this.iconAssetCache.key === iconAssetKey
            ? this.iconAssetCache.resolution
            : undefined;
        const iconGfxAssets = deferAssetLoad || assetTrees.length === 0
            ? createEmptyFocusIconAssetResolution()
            : cachedIconGfxAssets ?? await resolveFocusIconGfxAssets(iconAssetNames, {
                resolveIndexedFiles: getGfxContainerFilesByName,
                listInterfaceGfxFiles: async () => orderFocusIconFallbackGfxFiles(await getCachedInterfaceGfxFiles()),
                readSpriteNames: getCachedInterfaceGfxSpriteNames,
                readSpriteTextureFiles: getSpriteTextureFilesByGfxFile,
                readTextureExpiryToken: hoiFileExpiryToken,
                priorityGfxFiles: explicitGfxDependencies,
                fallbackScanLimit: 0,
                throwIfCancelled: () => session.throwIfCancelled(),
            });
        session.throwIfCancelled();
        if (iconAssetKey !== undefined && !cachedIconGfxAssets && this.iconAssetCache.revision === iconAssetRevision) {
            this.iconAssetCache.key = iconAssetKey;
            this.iconAssetCache.resolution = iconGfxAssets;
        }
        session.throwIfCancelled();

        const gfxDependencies = [
            ...explicitGfxDependencies,
            ...iconGfxAssets.gfxFiles,
            ...inlayGfxResolution.resolvedFiles,
        ];
        const textureDependencies = iconGfxAssets.textureFiles;
        if (!deferAssetLoad && iconGfxAssets.unresolvedIconNames.length > 0) {
            addMissingFocusIconWarnings(assetTrees, iconGfxAssets.unresolvedIconNames);
        }

        return {
            result: {
                focusTrees,
                gfxFiles: uniq([...gfxDependencies, focusesGFX]),
                focusIconGfxFileByName: iconGfxAssets.gfxFileByIconName,
                focusIconAssetResolution: iconGfxAssets,
                focusSpacing,
                deferredAssetLoad: deferAssetLoad,
                assetTreeIds: this.assetScope ? [
                    ...assetTrees.filter(tree => tree === selectedAssetTree),
                    ...assetTrees.filter(tree => tree !== selectedAssetTree),
                ].map(tree => tree.id) : undefined,
                presentation,
                inlayFiles: explicitInlayFiles,
            },
            dependencies: uniq([
                this.file,
                focusesGFX,
                focusTreeGuiFile,
                ...focusGuiDependencies,
                ...gfxDependencies,
                ...guiResolution.guiFiles,
                ...guiResolution.dependencies,
                ...textureDependencies,
                ...uniqueInlayFiles,
                ...focusTreeDependencies,
                ...mergeInLoadResult(focusSpacingDepFiles, 'dependencies'),
                ...mergeInLoadResult(presentationGuiFiles, 'dependencies'),
                ...mergeInLoadResult(styleFiles, 'dependencies'),
                ...mergeInLoadResult(focusTreeDepFiles, 'dependencies')
            ]),
        };
    }

    public toString() {
        return `[FocusTreeLoader ${this.file}]`;
    }
}

class FullFocusTreeDependencyLoader extends FocusTreeLoader {
    constructor(file: string) {
        super(file);
    }
}

/** Imported trees supply all source data, but only their consumer prepares render assets. */
class StructuralFocusTreeLoader extends FocusTreeLoader {
    constructor(file: string) {
        super(file, undefined, 'full', {}, undefined, [], {}, { treeId: '' });
    }
}

class DeferredFocusTreeLoader extends FocusTreeLoader {
    constructor(file: string) {
        super(file, undefined, 'deferred');
    }
}

function orderFocusIconFallbackGfxFiles(gfxFiles: string[]): string[] {
    const score = (file: string): number => {
        const lower = file.toLowerCase();
        if (lower === focusesGFX) {
            return 0;
        }
        if (lower.includes('/goals') || lower.includes('\\goals') || lower.includes('goals')) {
            return 1;
        }
        if (lower.includes('focus') || lower.includes('nationalfocus')) {
            return 2;
        }
        return 3;
    };

    return [...gfxFiles].sort((left, right) => {
        const scoreDelta = score(left) - score(right);
        return scoreDelta || left.localeCompare(right);
    });
}

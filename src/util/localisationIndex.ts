import * as vscode from 'vscode';
import { mapWithConcurrency } from './common';
import { isLocalisationIndexEnabled } from './featureflags';
import { listFilesFromModOrHOI4, readFileFromModOrHOI4 } from './fileloader';
import { localize } from './i18n';
import { Logger } from './logger';
import { YAMLException } from 'js-yaml';
import { IndexService } from '../services/indexService';
import { isLocalisationIndexSnapshot, isWorkspaceLocalisationSnapshot } from '../services/indexSnapshotValidation';
import { getConfiguration } from './vsccommon';
import { parseLocalisationFileContent } from './localisationparser';
import { LatestUpdateCoordinator } from './latestUpdate';
import { registerWorkspaceIndexWatcher } from './workspaceIndexWatcher';
import {
    lookupTranslation, mergeLocalisationIndexes, rebuildLocalisationIndexFromFileIndexes,
    resolveTranslation, WorkspaceLocalisationIndex,
} from './localisationIndexState';
import type { LocalisationData } from './localisationIndexState';
import { notifyWorkspaceLocalisationIndexCommitted } from './localisationIndexEvents';

export { parseLocalisationFile, parseLocalisationFileContent, preprocessYamlContent } from './localisationparser';

export { mergeLocalisationIndexes, rebuildLocalisationIndexFromFileIndexes, WorkspaceLocalisationIndex };

type LocalisationIndexSnapshot = { index: LocalisationData } | { fileIndexes: Record<string, LocalisationData> };

interface ResolveLocalisedTextOptions {
    allowAvailableWorkspaceLanguageFallback?: boolean;
}

const supportedLocalisationLangPattern = 'l_english|l_braz_por|l_german|l_french|l_spanish|l_korean|l_polish|l_russian|l_japanese|l_simp_chinese';
const localisationIndexFilePattern = new RegExp(`(?:^|[ _-])(${supportedLocalisationLangPattern})\\.yml$`, 'i');
const localisationIndexBuildConcurrency = 8;

let globalLocalisationIndex: LocalisationData = {};
let workspaceLocalisation = new WorkspaceLocalisationIndex();
const workspaceLocalisationUpdates = new LatestUpdateCoordinator<string>();
const pendingWorkspaceLocalisationChanges = new Map<string, vscode.Uri>();
const localisationIndexService = new IndexService<LocalisationIndexSnapshot>({
    global: {
        cache: {
            folder: 'localisation', extension: '.yml', layer: 'global', preserveFileOrder: true,
            get includeFile() {
                return createGlobalLocalisationFileFilter(getConfiguration().previewLocalisation);
            },
        },
        validateCacheSnapshot: isLocalisationIndexSnapshot,
        build: (estimatedSize, signal) => buildGlobalLocalisationIndex(estimatedSize, signal),
        commit: publishLocalisationIndex,
        reset: () => {
            globalLocalisationIndex = {};
        },
        statusMessage: 'Building Localisation index...',
        telemetryEvent: 'localisationIndex',
    },
    workspace: {
        cache: {
            folder: 'localisation', extension: '.yml', layer: 'workspace', preserveFileOrder: true,
            includeFile: isLocalisationIndexFilePath,
        },
        validateCacheSnapshot: isWorkspaceLocalisationSnapshot,
        build: (estimatedSize, signal) => buildWorkspaceLocalisationIndex(estimatedSize, signal),
        commit: publishLocalisationIndex,
        reset: () => {
            workspaceLocalisationUpdates.invalidateAll();
            workspaceLocalisation = new WorkspaceLocalisationIndex();
        },
        statusMessage: 'Building workspace Localisation index...',
        telemetryEvent: 'localisationIndex.workspace',
    },
});

function publishLocalisationIndex(snapshot: LocalisationIndexSnapshot): void {
    if ('fileIndexes' in snapshot) {
        workspaceLocalisationUpdates.invalidateAll();
        workspaceLocalisation = new WorkspaceLocalisationIndex(snapshot.fileIndexes);
        const changedFiles = Array.from(pendingWorkspaceLocalisationChanges.values());
        pendingWorkspaceLocalisationChanges.clear();
        notifyWorkspaceLocalisationIndexCommitted(changedFiles);
    } else {
        globalLocalisationIndex = snapshot.index;
    }
}

// Mapping of language ISO codes to yml file language suffixes
const localeMapping: Record<string, string> = {
    'en': 'l_english',
    'pt-br': 'l_braz_por',
    'de': 'l_german',
    'fr': 'l_french',
    'es': 'l_spanish',
    'ko': 'l_korean',
    'pl': 'l_polish',
    'ru': 'l_russian',
    'ja': 'l_japanese',
    'zh-cn': 'l_simp_chinese',
};

function languageKey(language: string): string {
    return localeMapping[language.toLowerCase()] || 'l_english';
}

// Mapping of language profiles to language ISO codes
const localeISOMapping: Record<string, string> = {
    ['Brazilian Portuguese']: 'pt-br',
    English: 'en',
    French: 'fr',
    German: 'de',
    Korean: 'ko',
    Japanese: 'ja',
    Polish: 'pl',
    Russian: 'ru',
    ['Simplified Chinese']: 'zh-cn',
    Spanish: 'es',
};

export function registerLocalisationIndex(): vscode.Disposable {
    if (!isLocalisationIndexEnabled()) { return vscode.Disposable.from(); }
    return registerWorkspaceIndexWatcher({
        service: localisationIndexService,
        updates: workspaceLocalisationUpdates,
        folder: 'localisation',
        extension: '.yml',
        includeFile: isLocalisationIndexFilePath,
        typingDelay: 1000,
        languageDependent: true,
        onChange: (relative, file) => {
            if (localisationIndexService.isActive('workspace')) {
                pendingWorkspaceLocalisationChanges.set(relative, file);
            }
        },
        load: (relative, signal) => readLocalisationItems(relative, { mod: true, hoi4: false, dlc: false }, undefined, signal),
        commit: (relative, fileIndex, file) => {
            workspaceLocalisation.replace(relative, fileIndex);
            pendingWorkspaceLocalisationChanges.delete(relative);
            notifyWorkspaceLocalisationIndexCommitted([file]);
        },
    });
}

export async function getLocalisedTextQuick(localisationKey: string | undefined): Promise<string | undefined> {
    const previewLocalisation = getConfiguration().previewLocalisation;
    if (previewLocalisation) {
        return getLocalisedText(localisationKey, localeISOMapping[previewLocalisation] ?? vscode.env.language, {
            allowAvailableWorkspaceLanguageFallback: false,
        });
    }
    return getLocalisedText(localisationKey, vscode.env.language);
}

export function getLocalisedTextQuickIfReady(localisationKey: string | undefined): string | undefined {
    return createLocalisedTextQuickIfReadyResolver()(localisationKey);
}

export function createLocalisedTextQuickIfReadyResolver(
    getCurrentConfiguration: typeof getConfiguration = getConfiguration,
): (localisationKey: string | undefined) => string | undefined {
    const configuration = getCurrentConfiguration();
    if (!isLocalisationIndexEnabled(configuration.featureFlags)) {
        return localisationKey => localisationKey;
    }

    const previewLocalisation = configuration.previewLocalisation;
    const language = languageKey((previewLocalisation && localeISOMapping[previewLocalisation]) || vscode.env.language);
    return localisationKey => resolveTranslation(
        localisationKey, language, globalLocalisationIndex, workspaceLocalisation.index, !previewLocalisation,
    );
}

export async function getLocalisedText(
    localisationKey: string | undefined,
    language: string,
    options?: ResolveLocalisedTextOptions,
): Promise<string | undefined> {
    if (!localisationKey || !isLocalisationIndexEnabled()) {
        return localisationKey;
    }

    if (!localisationIndexService.isReady('workspace')) { await localisationIndexService.ensure('workspace'); }
    const langKey = languageKey(language);
    const match = lookupTranslation(workspaceLocalisation.index, langKey, localisationKey);
    if (match !== undefined) { return match; }
    if (!localisationIndexService.isReady('global')) { await localisationIndexService.warm(['workspace', 'global']); }

    return resolveTranslation(localisationKey, langKey, globalLocalisationIndex, workspaceLocalisation.index,
        options?.allowAvailableWorkspaceLanguageFallback);
}

export function getLocalisedTextIfReady(
    localisationKey: string | undefined,
    language: string,
    options?: ResolveLocalisedTextOptions,
): string | undefined {
    if (!localisationKey || !isLocalisationIndexEnabled()) {
        return localisationKey;
    }

    return resolveLocalisedTextFromIndex(localisationKey, language, globalLocalisationIndex, workspaceLocalisation.index, options);
}

export function resolveLocalisedTextFromIndex(
    localisationKey: string | undefined,
    language: string,
    globalIndex: LocalisationData,
    workspaceIndex: LocalisationData,
    options?: ResolveLocalisedTextOptions,
): string | undefined {
    return resolveTranslation(localisationKey, languageKey(language), globalIndex, workspaceIndex,
        options?.allowAvailableWorkspaceLanguageFallback);
}

async function buildGlobalLocalisationIndex(estimatedSize: [number], signal?: AbortSignal): Promise<LocalisationIndexSnapshot> {
    const includeFile = createGlobalLocalisationFileFilter(getConfiguration().previewLocalisation);
    const baseOptions = { mod: false, hoi4: true, dlc: false, recursively: true };
    const dlcOptions = { mod: false, hoi4: false, dlc: true, recursively: true };
    const [baseFiles, dlcFiles] = await Promise.all([
        listFilesFromModOrHOI4('localisation', baseOptions),
        listFilesFromModOrHOI4('localisation', dlcOptions),
    ]);
    const loadFileIndexes = (files: string[], options: typeof baseOptions) => mapWithConcurrency(
        files.filter(includeFile),
        localisationIndexBuildConcurrency,
        async f => {
            signal?.throwIfAborted();
            return readLocalisationItems('localisation/' + f, options, estimatedSize, signal);
        },
    );
    const [baseFileIndexes, dlcFileIndexes] = await Promise.all([
        loadFileIndexes(baseFiles, baseOptions),
        loadFileIndexes(dlcFiles, dlcOptions),
    ]);
    const rebuilt = mergeLocalisationIndexes([...baseFileIndexes, ...dlcFileIndexes]);
    return { index: rebuilt };
}

async function buildWorkspaceLocalisationIndex(estimatedSize: [number], signal?: AbortSignal): Promise<LocalisationIndexSnapshot> {
    const options = { mod: true, hoi4: false, dlc: false, recursively: true };
    const localisationFiles = (await listFilesFromModOrHOI4('localisation', options))
        .filter(isLocalisationIndexFilePath);
    const fileIndexes = await mapWithConcurrency(localisationFiles, localisationIndexBuildConcurrency, async f => {
        signal?.throwIfAborted();
        const relativePath = 'localisation/' + f;
        const fileIndex = await readLocalisationItems(relativePath, options, estimatedSize, signal);
        return [relativePath, fileIndex] as const;
    });
    // The merged view is derived at publication, so the worker clones each translation once.
    return { fileIndexes: Object.fromEntries(fileIndexes) };
}

export function prewarmLocalisationIndex(): Promise<void> {
    return whenLocalisationIndexReady({ showStatusBar: false });
}

export function isLocalisationIndexReady(): boolean {
    return !isLocalisationIndexEnabled()
        || (localisationIndexService.isReady('global') && localisationIndexService.isReady('workspace'));
}

export async function whenLocalisationIndexReady(options?: { showStatusBar?: boolean }): Promise<void> {
    if (!isLocalisationIndexEnabled()) {
        return;
    }

    await localisationIndexService.warm(['global', 'workspace'], options);
}

async function readLocalisationItems(localisationFile: string, options: {
    mod?: boolean,
    hoi4?: boolean,
    dlc?: boolean
}, estimatedSize?: [number], signal?: AbortSignal): Promise<LocalisationData> {
    try {
        const [fileBuffer] = await readFileFromModOrHOI4(localisationFile, { ...options, priority: 'background' });
        signal?.throwIfAborted();
        const localisations = parseLocalisationFileContent(fileBuffer.toString());
        if (estimatedSize) { estimatedSize[0] += fileBuffer.length; }
        return localisations;
    } catch (e) {
        signal?.throwIfAborted();
        console.error(e);

        const baseMessage = options.hoi4
            ? localize('localisationIndex.vanilla', '[Vanilla]')
            : localize('localisationIndex.mod', '[mod]');

        const failureMessage = localize('localisationIndex.parseFailure', 'parsing failed! Please check if the file has issues!');

        if (e instanceof YAMLException) {
            Logger.error(`${baseMessage} ${localisationFile} ${failureMessage}\n${e.message}`);
        } else {
            Logger.error(`${baseMessage} ${localisationFile} ${failureMessage}`);
        }
        return {};
    }
}

export function isLocalisationIndexFilePath(filePath: string): boolean {
    return localisationIndexFilePattern.test(filePath);
}

export function createGlobalLocalisationFileFilter(
    previewLocalisation: string | undefined,
    environmentLanguage: string = vscode.env.language,
): (filePath: string) => boolean {
    const language = (previewLocalisation && localeISOMapping[previewLocalisation]) || environmentLanguage;
    const langKey = languageKey(language);
    // Workspace indexes retain every supported language for the available-language fallback.
    return filePath => {
        if (!isLocalisationIndexFilePath(filePath)) {
            return false;
        }
        const fileLangKey = getLocalisationIndexLangKeyFromPath(filePath);
        return fileLangKey === 'l_english' || fileLangKey === langKey;
    };
}

export function getLocalisationIndexLangKeyFromPath(filePath: string): string {
    const match = filePath.match(localisationIndexFilePattern);
    return match ? match[1].toLowerCase() : 'l_english';
}

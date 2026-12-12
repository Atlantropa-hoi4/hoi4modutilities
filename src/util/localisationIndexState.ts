import type { ParsedLocalisationData } from './localisationparser';
import { setTranslation } from './localisationparser';

export type LocalisationData = ParsedLocalisationData;
type FileIndexes = Record<string, LocalisationData>;
const maxOverrideProbes = 1_000_000;

export function lookupTranslation(index: LocalisationData, language: string, key: string): string | undefined {
    const entries = index[language];
    return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

export function resolveTranslation(
    key: string | undefined, language: string, global: LocalisationData, workspace: LocalisationData,
    allowAvailableWorkspaceLanguageFallback = true,
): string | undefined {
    if (!key) { return key; }
    const preferred = lookupTranslation(workspace, language, key) ?? lookupTranslation(global, language, key);
    if (preferred !== undefined) { return preferred; }
    if (language !== 'l_english') {
        const english = lookupTranslation(workspace, 'l_english', key) ?? lookupTranslation(global, 'l_english', key);
        if (english !== undefined) { return english; }
    }
    if (!allowAvailableWorkspaceLanguageFallback) { return key; }

    // Preserve alphabetical fallback without sorting all languages for every missing map label.
    let first: string | undefined;
    let result = key;
    for (const candidate in workspace) {
        if (candidate === language || candidate === 'l_english' || (first !== undefined && candidate >= first)
            || !Object.hasOwn(workspace, candidate)) { continue; }
        const value = lookupTranslation(workspace, candidate, key);
        if (value !== undefined) {
            first = candidate;
            result = value;
        }
    }
    return result;
}

function mergeEntries(target: Record<string, string>, entries: Record<string, string>, duplicates?: Set<string>): void {
    // Enumerate large dictionaries directly. Only names on the prototype need an ownership check.
    const prototype = Object.getPrototypeOf(entries);
    for (const key in entries) {
        if (prototype && key in prototype && !Object.hasOwn(entries, key)) { continue; }
        if (duplicates && Object.hasOwn(target, key)) { duplicates.add(key); }
        setTranslation(target, key, entries[key]);
    }
}

export function mergeLocalisationIndexes(indexes: readonly LocalisationData[]): LocalisationData {
    const result: LocalisationData = {};
    for (const fileIndex of indexes) {
        for (const [langKey, entries] of Object.entries(fileIndex)) {
            const merged = result[langKey] ??= {};
            mergeEntries(merged, entries);
        }
    }
    return result;
}

export function rebuildLocalisationIndexFromFileIndexes(fileIndexes: FileIndexes): LocalisationData {
    return mergeLocalisationIndexes(Object.values(fileIndexes));
}

/** Preserve fileloader order, including when a file is recreated after an atomic save. */
export class WorkspaceLocalisationIndex {
    public readonly index: LocalisationData = {};
    // Most keys have one owner. Only overlapping definitions require a precedence check.
    private readonly duplicates = new Map<string, Set<string>>();

    constructor(private readonly files: FileIndexes = {}) {
        for (const file of Object.values(files)) {
            for (const [language, entries] of Object.entries(file)) {
                const merged = this.index[language] ??= {};
                mergeEntries(merged, entries, this.duplicatesFor(language));
            }
        }
    }

    public replace(file: string, next: LocalisationData = {}): void {
        const previous = this.files[file] ?? {};
        this.files[file] = next;
        for (const language of new Set([...Object.keys(previous), ...Object.keys(next)])) {
            const before = previous[language] ?? {};
            const after = next[language] ?? {};
            const merged = this.index[language] ??= {};
            const duplicates = this.duplicatesFor(language);
            const resolve = new Set<string>();
            for (const key of Object.keys(before)) {
                if (Object.hasOwn(after, key)) { continue; }
                if (duplicates.has(key)) { resolve.add(key); }
                else { delete merged[key]; }
            }
            for (const key of Object.keys(after)) {
                if (Object.hasOwn(before, key)) {
                    if (before[key] === after[key]) { continue; }
                } else if (Object.hasOwn(merged, key)) {
                    duplicates.add(key);
                }
                if (duplicates.has(key)) { resolve.add(key); }
                else { setTranslation(merged, key, after[key]); }
            }

            if (!resolve.size && next[language]) { continue; }
            const sources = Object.values(this.files).map(source => source[language]).filter(Boolean);
            if (!sources.length) {
                delete this.index[language];
                this.duplicates.delete(language);
            } else {
                this.resolveOverrides(language, sources, resolve);
            }
        }
    }

    private duplicatesFor(language: string): Set<string> {
        let result = this.duplicates.get(language);
        if (!result) {
            result = new Set<string>();
            this.duplicates.set(language, result);
        }
        return result;
    }

    private resolveOverrides(language: string, sources: Record<string, string>[], keys: Set<string>): void {
        const merged = this.index[language];
        const duplicates = this.duplicatesFor(language);
        // Bound the cost of a bulk rewrite of an override file.
        if (keys.size * sources.length > maxOverrideProbes) {
            const rebuilt: Record<string, string> = {};
            duplicates.clear();
            for (const source of sources) { mergeEntries(rebuilt, source, duplicates); }
            this.index[language] = rebuilt;
            return;
        }
        for (const key of keys) {
            let count = 0;
            for (let i = sources.length - 1; i >= 0; i--) {
                if (!Object.hasOwn(sources[i], key)) { continue; }
                if (++count === 2) { break; }
                setTranslation(merged, key, sources[i][key]);
            }
            if (count === 0) { delete merged[key]; }
            if (count < 2) { duplicates.delete(key); }
        }
    }
}

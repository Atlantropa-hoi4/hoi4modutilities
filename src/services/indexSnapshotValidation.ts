import type { IndexedFile } from '../util/fileIndex';
import type { ScriptIndexSnapshot } from '../util/scriptIndexState';
import { isIndexSnapshot } from './indexSerializationProtocol';

function isIndexRecordOf<T>(
    value: unknown,
    validateEntry: (entry: unknown) => entry is T,
    validateKey?: (key: string) => boolean,
): value is Record<string, T> {
    if (!isIndexSnapshot(value)) { return false; }
    for (const key in value) {
        if (!Object.hasOwn(value, key)) { continue; }
        if ((validateKey && !validateKey(key)) || !validateEntry(value[key])) { return false; }
    }
    return true;
}

/** Cache paths must have the same root and normalised separators as the file listing. */
function isIndexFilePath(file: unknown, folder: string, extension: string): file is string {
    return typeof file === 'string' && file.startsWith(folder + '/') && file.toLowerCase().endsWith(extension)
        && !file.includes('\\') && !file.includes('\0') && !/\/\.{0,2}\//.test(file);
}

function isString(value: unknown): value is string {
    return typeof value === 'string';
}

export function isStringIndexRecord(value: unknown): value is Record<string, string> {
    return isIndexRecordOf(value, isString);
}

function isLocalisationData(value: unknown): value is Record<string, Record<string, string>> {
    return isIndexRecordOf(value, isStringIndexRecord, key => key.startsWith('l_'));
}

export function isLocalisationIndexSnapshot(value: unknown): value is {
    index: Record<string, Record<string, string>>;
} {
    return isIndexSnapshot(value) && isLocalisationData(value.index) && !Object.hasOwn(value, 'fileIndexes');
}

export function isWorkspaceLocalisationSnapshot(value: unknown): value is {
    fileIndexes: Record<string, Record<string, Record<string, string>>>;
} {
    return isIndexSnapshot(value) && !Object.hasOwn(value, 'index')
        && isIndexRecordOf(value.fileIndexes, isLocalisationData, file => isIndexFilePath(file, 'localisation', '.yml'));
}

interface FileSource { folder: string; extension: string }

function validFiles(files: unknown, source: FileSource, validRow: (row: Record<string, unknown>) => boolean): boolean {
    if (!Array.isArray(files)) { return false; }
    const seen = new Set<string>();
    for (const row of files) {
        if (!isIndexSnapshot(row) || !isIndexFilePath(row.file, source.folder, source.extension)
            || seen.has(row.file) || !validRow(row)) { return false; }
        seen.add(row.file);
    }
    return true;
}

export function isScriptIndexSnapshot(value: unknown, source: FileSource): value is ScriptIndexSnapshot {
    const validRow = (row: Record<string, unknown>) => Array.isArray(row.entries) && row.entries.every(isString);
    return isIndexSnapshot(value) && validFiles(value.files, source, validRow)
        && (value.dlcFiles === undefined || validFiles(value.dlcFiles, source, validRow));
}

export function isIndexedFileList<T>(files: unknown, source: FileSource, validateItem: (item: unknown) => item is T): files is IndexedFile<T>[] {
    return validFiles(files, source, row => typeof row.token === 'string' && row.token.length > 0
        && Array.isArray(row.items) && row.items.every(validateItem));
}

export function isEventIndexSnapshot(value: unknown): value is { files: IndexedFile<string>[] } {
    return isIndexSnapshot(value) && isIndexedFileList(value.files, { folder: 'events', extension: '.txt' }, isString);
}

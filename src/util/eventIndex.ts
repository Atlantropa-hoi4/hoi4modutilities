import { IndexService } from '../services/indexService';
import { isEventIndexSnapshot } from '../services/indexSnapshotValidation';
import { getFilePathFromMod } from './fileloader';
import { FileIndexBuilder } from './fileIndex';
import type { IndexedFile } from './fileIndex';
import { parseHoi4File } from '../hoiformat/hoiparser';
import { extractEventIds } from '../previewdef/event/schema';
import { mapWithConcurrency } from './common';
import * as vscode from 'vscode';
import { getSelectedModSourceGeneration } from './modfile';
import { registerIndexInvalidationWatcher } from './workspaceIndexWatcher';

let indexedFiles: Record<string, string> = Object.create(null);
let sourceGeneration = -1;
const builder = new FileIndexBuilder<string>(
    { folder: 'events', extension: '.txt', layer: 'all' },
    content => extractEventIds(parseHoi4File(content, '', { keepTokens: false })),
);
const service = new IndexService<{ files: IndexedFile<string>[] }>({
    events: {
        cache: builder.cache,
        validateCacheSnapshot: isEventIndexSnapshot,
        statusMessage: 'Building event index...',
        telemetryEvent: 'eventIndex',
        reset: () => { indexedFiles = Object.create(null); },
        commit: snapshot => {
            const index: Record<string, string> = Object.create(null);
            for (const row of snapshot.files) {
                for (const id of row.items) { index[id] ??= row.file; }
            }
            indexedFiles = index;
            builder.remember(snapshot.files);
        },
        build: async (size, signal, sources) => {
            const files = await builder.build(size, signal, sources);
            signal.throwIfAborted();
            await orderEventFiles(files, signal);
            return { files };
        },
    },
});

async function orderEventFiles(files: IndexedFile<string>[], signal: AbortSignal): Promise<void> {
    // Mod precedence matters only for IDs with definitions in different files.
    const first = new Map<string, string>();
    const conflicts = new Set<string>();
    for (const { file, items } of files) {
        for (const id of items) {
            const previous = first.get(id);
            if (!previous) { first.set(id, file); }
            else if (previous !== file) { conflicts.add(previous).add(file); }
        }
    }
    if (!conflicts.size) { return; }
    const mods = new Set<string>();
    await mapWithConcurrency([...conflicts], 8, async file => {
        signal.throwIfAborted();
        if (await getFilePathFromMod(file)) { mods.add(file); }
    });
    signal.throwIfAborted();
    files.sort((a, b) => Number(mods.has(b.file)) - Number(mods.has(a.file)) || a.file.localeCompare(b.file));
}

export async function findEventFiles(ids: string[]): Promise<string[]> {
    if (!ids.length) { return []; }
    const generation = getSelectedModSourceGeneration();
    if (sourceGeneration !== generation) { service.invalidate('events'); sourceGeneration = generation; }
    await service.ensure('events');
    return [...new Set(ids.map(id => indexedFiles[id]).filter(file => typeof file === 'string'))];
}

export function invalidateEventIndex(): void { service.invalidate('events'); }

export function registerEventIndex(): vscode.Disposable {
    return vscode.Disposable.from(
        registerIndexInvalidationWatcher('events', '.txt', invalidateEventIndex),
        { dispose: () => {
            invalidateEventIndex();
            builder.remember([]);
        } },
    );
}

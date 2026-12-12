import * as vscode from 'vscode';
import { IndexService } from '../services/indexService';
import { isIndexSnapshot } from '../services/indexSerializationProtocol';
import { isIndexedFileList } from '../services/indexSnapshotValidation';
import { GuiFile, guiFileSchema, ContainerWindowType } from '../hoiformat/gui';
import { parseHoi4File, resolveScriptVariables } from '../hoiformat/hoiparser';
import { convertNodeToJson, HOIPartial } from '../hoiformat/schema';
import { FileIndexBuilder } from './fileIndex';
import type { IndexedFile } from './fileIndex';
import { getSelectedModSourceGeneration } from './modfile';
import { registerIndexInvalidationWatcher } from './workspaceIndexWatcher';

export type GuiIndexItemType = 'containerwindow' | 'window' | 'scrollbar' | 'extendedscrollbar' | 'position';

export interface GuiIndexItem {
    name: string;
    type: GuiIndexItemType;
}

export interface GuiIndexSnapshot {
    version: 2;
    files: IndexedFile<GuiIndexItem>[];
}

let indexedFiles = new Map<string, Array<{ type: GuiIndexItemType; file: string; order: number }>>();
const builder = new FileIndexBuilder<GuiIndexItem>(
    { folder: 'interface', extension: '.gui', layer: 'all', preserveFileOrder: true },
    content => collectGuiIndexItems(convertNodeToJson<GuiFile>(
        resolveScriptVariables(parseHoi4File(content.replace(/^\uFEFF/, ''), '', { keepTokens: false })), guiFileSchema)),
);
let sourceGeneration = -1;
const service = new IndexService<GuiIndexSnapshot>({
    gui: {
        cache: builder.cache,
        validateCacheSnapshot: isGuiIndexSnapshot,
        statusMessage: 'Building GUI index...',
        telemetryEvent: 'guiIndex',
        reset: () => { indexedFiles.clear(); },
        commit: snapshot => {
            const index: typeof indexedFiles = new Map();
            snapshot.files.forEach((row, order) => {
                for (const item of row.items) {
                    const entries = index.get(item.name) ?? [];
                    if (!entries.some(entry => entry.type === item.type)) {
                        entries.push({ type: item.type, file: row.file, order });
                        index.set(item.name, entries);
                    }
                }
            });
            indexedFiles = index;
            builder.remember(snapshot.files);
        },
        build: async (size, signal, sources) => ({ version: 2, files: await builder.build(size, signal, sources) }),
    },
});

export function isGuiIndexSnapshot(value: unknown): value is GuiIndexSnapshot {
    return isIndexSnapshot(value) && value.version === 2
        && isIndexedFileList(value.files, builder.cache, (item): item is GuiIndexItem => isIndexSnapshot(item)
            && typeof item.name === 'string' && ['containerwindow', 'window', 'scrollbar', 'extendedscrollbar', 'position'].includes(item.type as string));
}

export function collectGuiIndexItems(gui: HOIPartial<GuiFile>): GuiIndexItem[] {
    const items: GuiIndexItem[] = [];
    const collectWindows = (window: HOIPartial<ContainerWindowType>, type: 'containerwindow' | 'window') => {
        if (window.name) { items.push({ name: window.name, type }); }
        for (const child of window.containerwindowtype) { collectWindows(child, 'containerwindow'); }
        for (const child of window.windowtype) { collectWindows(child, 'window'); }
    };
    for (const group of gui.guitypes) {
        for (const window of group.containerwindowtype) { collectWindows(window, 'containerwindow'); }
        for (const window of group.windowtype) { collectWindows(window, 'window'); }
        for (const scrollbar of group.scrollbartype) {
            if (scrollbar.name) { items.push({ name: scrollbar.name, type: 'scrollbar' }); }
        }
        for (const scrollbar of group.extendedscrollbartype) {
            if (scrollbar.name) { items.push({ name: scrollbar.name, type: 'extendedscrollbar' }); }
        }
        for (const position of group.positiontype ?? []) {
            if (position.name) { items.push({ name: position.name, type: 'position' }); }
        }
    }
    return items;
}

export async function findGuiFiles(
    names: Iterable<string>,
    types: readonly GuiIndexItemType[] = ['containerwindow', 'window'],
): Promise<string[]> {
    const remaining = new Set(names);
    if (remaining.size === 0) { return []; }
    const generation = getSelectedModSourceGeneration();
    if (sourceGeneration !== generation) {
        invalidateGuiIndex();
        sourceGeneration = generation;
    }
    await service.ensure('gui');
    const result = new Map<string, number>();
    for (const name of remaining) {
        const match = indexedFiles.get(name)?.find(item => types.includes(item.type));
        if (match) { result.set(match.file, match.order); }
    }
    return [...result].sort((a, b) => a[1] - b[1]).map(([file]) => file);
}

export function invalidateGuiIndex(): void {
    service.invalidate('gui');
}

export function registerGuiIndex(): vscode.Disposable {
    return vscode.Disposable.from(
        registerIndexInvalidationWatcher('interface', '.gui', invalidateGuiIndex),
        new vscode.Disposable(() => {
            service.dispose();
            builder.remember([]);
        }),
    );
}

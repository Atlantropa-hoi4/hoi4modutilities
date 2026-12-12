import type * as vscode from 'vscode';
import { forceError, UserError } from './common';
import { error } from './debug';
import { isGfxIndexEnabled } from './featureflags';
import { ScriptIndex } from './scriptIndex';

const gfxIndex = new ScriptIndex({
    kind: 'gfx-index',
    folder: 'interface',
    extension: '.gfx',
    precedence: 'last',
    enabled: isGfxIndexEnabled,
    typingDelay: 50,
    statusMessage: 'Building GFX index...',
    workspaceStatusMessage: 'Building workspace GFX index...',
    telemetryEvent: 'gfxIndex',
    onError: reason => error(new UserError(forceError(reason).toString())),
});

export function registerGfxIndex(): vscode.Disposable {
    return gfxIndex.register();
}

export function getGfxContainerFile(gfxName: string | undefined): Promise<string | undefined> {
    return gfxIndex.find(gfxName);
}

export function tryGetGfxContainerFile(gfxName: string | undefined): string | undefined {
    return gfxIndex.tryFind(gfxName);
}

export function getGfxContainerFilesByName(gfxNames: readonly (string | undefined)[]): Promise<ReadonlyMap<string, string>> {
    return gfxIndex.findFilesByName(gfxNames);
}

export async function getGfxContainerFiles(gfxNames: readonly (string | undefined)[]): Promise<string[]> {
    const files = await getGfxContainerFilesByName(gfxNames);
    return [...new Set(files.values())];
}

export function getIndexedGfxNames(): Promise<string[]> {
    return gfxIndex.names();
}

export function prewarmGfxIndex(): Promise<void> {
    return gfxIndex.prewarm();
}

export function isGfxIndexReady(): boolean {
    return gfxIndex.isReady();
}

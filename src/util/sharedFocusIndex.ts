import type * as vscode from 'vscode';
import { isSharedFocusIndexEnabled } from './featureflags';
import { localize } from './i18n';
import { Logger } from './logger';
import { ScriptIndex } from './scriptIndex';

const sharedFocusIndex = new ScriptIndex({
    kind: 'focus-index',
    folder: 'common/national_focus',
    extension: '.txt',
    precedence: 'first',
    enabled: isSharedFocusIndexEnabled,
    typingDelay: 1000,
    statusMessage: 'Building Shared Focus index...',
    workspaceStatusMessage: 'Building workspace Focus index...',
    telemetryEvent: 'sharedFocusIndex',
    onError: (reason, file, vanilla) => {
        const layer = vanilla
            ? localize('sharedFocusIndex.vanilla', '[Vanilla]')
            : localize('sharedFocusIndex.mod', '[Mod]');
        const message = localize('sharedFocusIndex.parseFailure', 'Parsing failed! Please check if the file has issues!');
        Logger.error(`${layer} ${file} ${message}\n${reason instanceof Error ? reason.stack : reason}`);
    },
});

export function registerSharedFocusIndex(): vscode.Disposable {
    return sharedFocusIndex.register();
}

export function prewarmSharedFocusIndex(): Promise<void> {
    return sharedFocusIndex.prewarm();
}

export function isSharedFocusIndexReady(): boolean {
    return sharedFocusIndex.isReady();
}

export function tryFindFileByFocusKey(key: string): string | undefined {
    return sharedFocusIndex.tryFind(key);
}

export function findFileByFocusKey(key: string): Promise<string | undefined> {
    return sharedFocusIndex.find(key);
}

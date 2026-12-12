import * as vscode from 'vscode';
import { ConfigurationKey } from '../constants';
import type { IndexService } from '../services/indexService';
import { UpdateScheduler } from '../services/updateScheduler';
import { createConcurrencyLimiter } from './common';
import { error } from './debug';
import { getFilePathFromMod, getSelectedModRootFolders, refreshFileContentSource } from './fileloader';
import { LatestGeneration, LatestUpdateCoordinator } from './latestUpdate';
import { onDidChangeSelectedModSource } from './modfile';
import { getRelativePathWithinRoot } from './nodecommon';
import { isSameUri } from './vsccommon';

interface IndexSources {
    folder: string;
    extension: string;
    includeFile?(relative: string): boolean;
    languageDependent?: boolean;
}

interface WorkspaceIndexOptions<T> extends IndexSources {
    service: Pick<IndexService<unknown>, 'isReady' | 'rebuildIfActive' | 'cancelPendingSave'>;
    updates: LatestUpdateCoordinator<string>;
    typingDelay: number;
    onChange?(relative: string, file: vscode.Uri): void;
    load(relative: string, signal: AbortSignal): Promise<T>;
    commit(relative: string, value: T | undefined, file: vscode.Uri): void;
}

interface IndexFileWatcher extends IndexSources {
    watchOpen?: boolean;
    filesChanged(changes: ReadonlyMap<string, vscode.Uri>, typing: boolean): void;
    rootsChanged(): void;
    gameChanged(): void;
}

/** Combined indexes stay lazy and only rebuild at the next lookup. */
export function registerIndexInvalidationWatcher(folder: string, extension: string, invalidate: () => void): vscode.Disposable {
    return watchIndexFiles({
        folder, extension, watchOpen: true,
        filesChanged: invalidate, rootsChanged: invalidate, gameChanged: invalidate,
    });
}

/** Keep document, workspace and external mod events on the same per-file revision. */
export function registerWorkspaceIndexWatcher<T>(options: WorkspaceIndexOptions<T>): vscode.Disposable {
    const { service, updates } = options;
    const runUpdate = createConcurrencyLimiter(8);
    let typing = new UpdateScheduler<string>(key => key, error);

    function replace(relative: string, file: vscode.Uri): void {
        if (!service.isReady('workspace')) { return; }
        void updates.update(relative, signal => runUpdate(async () => {
            // Re-resolve deletions too: a lower-priority mod may now supply the file.
            const source = await getFilePathFromMod(relative);
            signal.throwIfAborted();
            return source ? options.load(relative, signal) : undefined;
        }, signal), value => {
            // A detached save may still hold the published snapshot by reference.
            service.cancelPendingSave('workspace');
            options.commit(relative, value, file);
        }).catch(error);
    }

    function filesChanged(changes: ReadonlyMap<string, vscode.Uri>, debounce: boolean): void {
        const ready = service.isReady('workspace');
        for (const [relative, file] of changes) {
            // Do this before the typing delay so a running read cannot publish stale data.
            updates.invalidate(relative);
            typing.cancel(relative);
            options.onChange?.(relative, file);
            if (!ready) { continue; }
            if (debounce) {
                typing.schedule(relative, options.typingDelay, () => replace(relative, file));
            } else {
                replace(relative, file);
            }
        }
        if (!ready) { service.rebuildIfActive('workspace', { showStatusBar: false }); }
    }

    function cancelUpdates(): void {
        typing.dispose();
        updates.invalidateAll();
    }

    const watcher = watchIndexFiles({
        ...options,
        filesChanged,
        rootsChanged: () => {
            cancelUpdates();
            typing = new UpdateScheduler<string>(key => key, error);
            service.rebuildIfActive('workspace', { showStatusBar: false });
        },
        gameChanged: () => service.rebuildIfActive('global', { showStatusBar: false }),
    });
    return vscode.Disposable.from(watcher, new vscode.Disposable(cancelUpdates));
}

function watchIndexFiles(options: IndexFileWatcher): vscode.Disposable {
    const { folder, extension } = options;
    const pattern = folder + '/**/*' + extension;
    const generation = new LatestGeneration();
    const modWatchers: vscode.Disposable[] = [];
    const modRoots: vscode.Uri[] = [];
    let disposed = false;

    function relativePath(file: vscode.Uri, root?: vscode.Uri): string | undefined {
        if (!file.path.toLowerCase().endsWith(extension)) { return undefined; }
        const base = root ?? vscode.workspace.getWorkspaceFolder(file)?.uri;
        const relative = base && getRelativePathWithinRoot(base.path, file.path, folder);
        if (relative || root) { return relative; }
        // An unsaved document from a selected/dependency mod may be outside the workspace.
        for (const modRoot of modRoots) {
            if (modRoot.scheme !== file.scheme || modRoot.authority !== file.authority) { continue; }
            const path = getRelativePathWithinRoot(modRoot.path, file.path, folder);
            if (path) { return path; }
        }
        return undefined;
    }

    function changed(files: readonly vscode.Uri[], typing = false, root?: vscode.Uri): void {
        if (disposed) { return; }
        const changes = new Map<string, vscode.Uri>();
        for (const file of files) {
            const relative = relativePath(file, root);
            if (relative && (!options.includeFile || options.includeFile(relative))) {
                changes.set(relative, file);
            }
        }
        if (!changes.size) { return; }
        refreshFileContentSource();
        options.filesChanged(changes, typing);
    }

    function watch(glob: vscode.GlobPattern, root?: vscode.Uri, isCurrent?: () => boolean): vscode.Disposable {
        const watcher = vscode.workspace.createFileSystemWatcher(glob);
        const listener = (file: vscode.Uri) => {
            if (!isCurrent || isCurrent()) { changed([file], false, root); }
        };
        return vscode.Disposable.from(watcher, watcher.onDidChange(listener),
            watcher.onDidCreate(listener), watcher.onDidDelete(listener));
    }

    function clearModWatchers(): void {
        modRoots.length = 0;
        for (const watcher of modWatchers.splice(0)) { watcher.dispose(); }
    }

    async function rebuildModWatchers(): Promise<void> {
        const isCurrent = generation.next();
        clearModWatchers();
        try {
            const roots = await getSelectedModRootFolders();
            if (!isCurrent()) { return; }
            for (const root of roots) {
                // A nested mod has its own relative folder layout, even inside a workspace.
                const workspace = vscode.workspace.getWorkspaceFolder(root);
                if (workspace && isSameUri(workspace.uri, root)) { continue; }
                modWatchers.push(watch(new vscode.RelativePattern(root, pattern), root, isCurrent));
                modRoots.push(root);
            }
        } catch (reason) {
            if (isCurrent()) { error(reason); }
        }
    }

    function sourceChanged(): void {
        if (disposed) { return; }
        options.rootsChanged();
        void rebuildModWatchers();
    }

    const registration = vscode.Disposable.from(
        // String globs match absolute paths. RelativePattern already supplies the mod root.
        watch('**/' + pattern),
        ...(options.watchOpen ? [vscode.workspace.onDidOpenTextDocument(document => changed([document.uri]))] : []),
        vscode.workspace.onDidChangeTextDocument(event => {
            if (event.contentChanges.length) { changed([event.document.uri], true); }
        }),
        vscode.workspace.onDidCloseTextDocument(document => changed([document.uri])),
        vscode.workspace.onDidCreateFiles(event => changed(event.files)),
        vscode.workspace.onDidDeleteFiles(event => changed(event.files)),
        vscode.workspace.onDidRenameFiles(event => changed(event.files.flatMap(file => [file.oldUri, file.newUri]))),
        vscode.workspace.onDidChangeWorkspaceFolders(sourceChanged),
        onDidChangeSelectedModSource(sourceChanged),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration(`${ConfigurationKey}.installPath`)
                || event.affectsConfiguration(`${ConfigurationKey}.loadDlcContents`)
                || (options.languageDependent && event.affectsConfiguration(`${ConfigurationKey}.previewLocalisation`))) {
                options.gameChanged();
            }
        }),
        new vscode.Disposable(() => {
            disposed = true;
            generation.invalidate();
            clearModWatchers();
        }),
    );
    void rebuildModWatchers();
    return registration;
}

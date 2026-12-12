import * as vscode from 'vscode';
import { setPreviewOption } from '../util/previewoptions';
import { ensureCopyTargetIsInsideWorkspace } from '../util/previewcopytarget';
import { localize } from '../util/i18n';
import { error, debug } from '../util/debug';
import { dirUri, getDocumentByUri } from '../util/vsccommon';
import { minBy } from 'lodash';
import { getFilePathFromMod, getHoiOpenedFileOriginalUri, readFileFromModOrHOI4 } from '../util/fileloader';
import { mkdirs, writeFile } from '../util/vsccommon';
import { sendByMessage } from '../util/telemetry';
import { forceError } from '../util/common';

export interface PreviewExternalFileChange {
    uri: vscode.Uri;
    changeKind: 'change' | 'create' | 'delete';
}

export interface PreviewDocumentChangeOptions {
    source?: 'document' | 'dependency';
    changedDependencies?: PreviewExternalFileChange[];
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveFocusIdSelection(
    document: vscode.TextDocument,
    start: number | undefined,
    end: number | undefined,
    focusId: string | undefined,
    useStartAsHint: boolean = true,
): vscode.Range | undefined {
    if (focusId) {
        const text = document.getText();
        const escapedFocusId = escapeRegExp(focusId);
        const pattern = new RegExp(`\\bid\\s*=\\s*(?:"${escapedFocusId}"|'${escapedFocusId}'|${escapedFocusId})(?![\\w-])`, 'g');
        const matches: Array<{ index: number; length: number }> = [];
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(text)) !== null) {
            matches.push({ index: match.index, length: match[0].length });
        }

        if (matches.length > 0) {
            const chosen = useStartAsHint && start !== undefined
                ? minBy(matches, m => Math.abs(m.index - start))!
                : matches[0];
            return new vscode.Range(
                document.positionAt(chosen.index),
                document.positionAt(chosen.index + chosen.length),
            );
        }
    }

    if (start === undefined || end === undefined) {
        return undefined;
    }

    return new vscode.Range(document.positionAt(start), document.positionAt(end));
}

function collapseSelectionWhenRequested(range: vscode.Range | undefined, select: boolean | undefined): vscode.Range | undefined {
    if (select !== false || range === undefined) {
        return range;
    }

    return new vscode.Range(range.start, range.start);
}

function shouldUseNavigateStartAsHint(document: vscode.TextDocument, documentVersion: number | undefined): boolean {
    return documentVersion === undefined || documentVersion === document.version;
}

export abstract class PreviewBase {
    private cachedDependencies: string[] | undefined = undefined;
    private contentRenderGeneration = 0;
    private contentRenderQueue: Promise<void> = Promise.resolve();

    private dependencyChangedEmitter = new vscode.EventEmitter<string[]>();
    public onDependencyChanged = this.dependencyChangedEmitter.event;

    private disposeEmitter = new vscode.EventEmitter<undefined>();
    public onDispose = this.disposeEmitter.event;

    private disposed = false;

    constructor(
        readonly uri: vscode.Uri,
        readonly panel: vscode.WebviewPanel,
    ) {
        this.registerEvents(panel);
    }

    public async onDocumentChange(
        document: vscode.TextDocument,
        _options?: PreviewDocumentChangeOptions,
    ): Promise<void> {
        const renderGeneration = ++this.contentRenderGeneration;
        this.contentRenderQueue = this.contentRenderQueue
            .catch(() => undefined)
            .then(async () => {
                if (this.disposed || renderGeneration !== this.contentRenderGeneration) {
                    return;
                }

                try {
                    const content = await this.getContent(document);
                    if (!this.disposed && renderGeneration === this.contentRenderGeneration) {
                        await this.applyContent(content);
                    }
                } catch(e) {
                    error(e);
                }
            });
        await this.contentRenderQueue;
    }

    public getDocumentChangeDebounceMs(_reason?: vscode.TextDocumentChangeReason): number {
        return 250;
    }

    public shouldSerializeRefreshes(): boolean {
        return false;
    }

    public cancelPendingRefresh(): void {
        this.contentRenderGeneration += 1;
    }

    public getDependencyChangeDebounceMs(
        _uri: vscode.Uri,
        _changeKind: 'change' | 'create' | 'delete',
    ): number {
        return 1000;
    }

    public getDependencyDocumentChangeDebounceMs(
        uri: vscode.Uri,
        _reason?: vscode.TextDocumentChangeReason,
    ): number {
        return this.getDependencyChangeDebounceMs(uri, 'change');
    }

    public getDebugState(): unknown {
        return undefined;
    }

    public shouldRefreshOnExternalFileChange(_uri: vscode.Uri, _changeKind: 'change' | 'create' | 'delete'): boolean {
        return false;
    }
    
    public dispose(): void {
        this.dependencyChangedEmitter.dispose();
        this.disposed = true;
        this.disposeEmitter.fire(undefined);
        this.disposeEmitter.dispose();
    }

    public get isDisposed(): boolean {
        return this.disposed;
    }

    public async initializePanelContent(document: vscode.TextDocument): Promise<void> {
        if (this.isDisposed) {
            return;
        }
        this.panel.webview.html = localize('loading', 'Loading...');
        await this.onDocumentChange(document);
    }

    protected registerEvents(panel: vscode.WebviewPanel): void {
        panel.webview.onDidReceiveMessage((msg) => {
            void this.handleMessage(msg);
        });
        
        panel.onDidDispose(() => {
            this.dispose();
        });
    }

    protected async onDidReceiveMessage(_msg: any): Promise<boolean> {
        return false;
    }
    
    protected updateDependencies(dependencies: string[]): void {
        const previous = this.cachedDependencies;
        if (previous?.length === dependencies.length && previous.every((path, index) => path === dependencies[index])) {
            return;
        }
        this.cachedDependencies = dependencies;
        this.dependencyChangedEmitter.fire(dependencies);
        debug('preview.dependencies', { uri: this.uri.toString(), dependencies });
    }

    protected async openOrCopyFile(
        file: string,
        start: number | undefined,
        end: number | undefined,
        focusId?: string,
        select?: boolean,
        documentVersion?: number,
    ): Promise<void> {
        const filePathInMod = await getFilePathFromMod(file);
        if (filePathInMod !== undefined) {
            const filePathInModWithoutOpened = getHoiOpenedFileOriginalUri(filePathInMod);
            const document = getDocumentByUri(filePathInModWithoutOpened) ?? await vscode.workspace.openTextDocument(filePathInModWithoutOpened);
            const resolvedRange = collapseSelectionWhenRequested(
                resolveFocusIdSelection(document, start, end, focusId, shouldUseNavigateStartAsHint(document, documentVersion)),
                select,
            );
            await vscode.window.showTextDocument(document, {
                selection: resolvedRange,
                viewColumn: vscode.ViewColumn.One,
            });
            return;
        }
        
        if (!vscode.workspace.workspaceFolders?.length) {
            await vscode.window.showErrorMessage(localize('preview.mustopenafolder', 'Must open a folder before opening "{0}".', file));
            return;
        }

        let targetFolderUri = vscode.workspace.workspaceFolders[0].uri;
        if (vscode.workspace.workspaceFolders.length > 1) {
            const folder = await vscode.window.showWorkspaceFolderPick({ placeHolder: localize('preview.selectafolder', 'Select a folder to copy "{0}"', file) });
            if (!folder) {
                return;
            }

            targetFolderUri = folder.uri;
        }

        try {
            const targetFolder = targetFolderUri;
            const [buffer] = await readFileFromModOrHOI4(file);
            const targetPath = vscode.Uri.joinPath(targetFolder, file);
            await ensureCopyTargetIsInsideWorkspace(targetPath, targetFolder);
            await mkdirs(dirUri(targetPath));
            await writeFile(targetPath, buffer);

            const document = await vscode.workspace.openTextDocument(targetPath);
            const resolvedRange = collapseSelectionWhenRequested(
                resolveFocusIdSelection(document, start, end, focusId, shouldUseNavigateStartAsHint(document, documentVersion)),
                select,
            );
            await vscode.window.showTextDocument(document, {
                selection: resolvedRange,
                viewColumn: vscode.ViewColumn.One,
            });

        } catch (e) {
            await vscode.window.showErrorMessage(localize('preview.failedtoopen', 'Failed to open file "{0}": {1}.', file, forceError(e).toString()));
        }
    }

    protected async reload(): Promise<void> {
        const document = getDocumentByUri(this.uri);
        if (document === undefined) {
            return;
        }

        await this.onDocumentChange(document);
    }

    protected abstract getContent(document: vscode.TextDocument): Promise<string>;

    protected applyContent(content: string): void | Promise<void> {
        if (!this.isDisposed) {
            this.panel.webview.html = content;
        }
    }

    private async handleMessage(msg: any): Promise<void> {
        try {
            if (await this.onDidReceiveMessage(msg)) {
                return;
            }

            switch (msg.command) {
                case 'navigate':
                    if (msg.start !== undefined || msg.focusId !== undefined) {
                        if (msg.file === undefined) {
                            const document = getDocumentByUri(this.uri);
                            if (document === undefined) {
                                return;
                            }

                            const resolvedRange = collapseSelectionWhenRequested(
                                resolveFocusIdSelection(
                                    document,
                                    msg.start,
                                    msg.end,
                                    msg.focusId,
                                    shouldUseNavigateStartAsHint(document, msg.documentVersion),
                                ),
                                msg.select,
                            );
                            await vscode.window.showTextDocument(this.uri, {
                                selection: resolvedRange,
                                viewColumn: vscode.ViewColumn.One
                            });
                        } else {
                            await this.openOrCopyFile(msg.file, msg.start, msg.end, msg.focusId, msg.select, msg.documentVersion);
                        }
                    }
                    break;
                case 'telemetry':
                    sendByMessage(msg);
                    break;
                case 'setPreviewOption':
                    if (typeof msg.key === 'string') {
                        setPreviewOption(msg.key, msg.value);
                    }
                    break;
                case 'reload':
                    try {
                        await this.reload();
                    } finally {
                        await this.panel.webview.postMessage({ command: 'reloadComplete' });
                    }
                    break;
            }
        } catch (e) {
            error(e);
        }
    }
}

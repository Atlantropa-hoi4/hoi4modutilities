import * as vscode from 'vscode';
import { IndexService } from '../services/indexService';
import { isScriptIndexSnapshot } from '../services/indexSnapshotValidation';
import { mapWithConcurrency } from './common';
import { extractScriptIndex } from './compute/indexextraction';
import type { ScriptIndexInput } from './compute/protocol';
import { listFilesFromModOrHOI4, readFileFromModOrHOI4 } from './fileloader';
import { localize } from './i18n';
import { LatestUpdateCoordinator } from './latestUpdate';
import { measureAsync } from './perf';
import { findIndexedFile, ScriptIndexState } from './scriptIndexState';
import type { ScriptIndexFile, ScriptIndexSnapshot } from './scriptIndexState';
import { registerWorkspaceIndexWatcher } from './workspaceIndexWatcher';

interface ScriptIndexOptions {
    kind: ScriptIndexInput['kind'];
    folder: string;
    extension: string;
    precedence: 'first' | 'last';
    enabled(): boolean;
    typingDelay: number;
    statusMessage: string;
    workspaceStatusMessage: string;
    telemetryEvent: string;
    onError(reason: unknown, file: string, vanilla: boolean): void;
}

const layers = {
    workspace: { mod: true, hoi4: false, dlc: false },
    global: { mod: false, hoi4: true, dlc: false },
    dlc: { mod: false, hoi4: false, dlc: true },
};

export class ScriptIndex {
    private readonly service: IndexService<ScriptIndexSnapshot>;
    private readonly updates = new LatestUpdateCoordinator<string>();
    private workspace?: ScriptIndexState;
    private dlc?: ScriptIndexState;
    private base?: ScriptIndexState;

    constructor(private readonly options: ScriptIndexOptions) {
        const { folder, extension, precedence, telemetryEvent } = options;
        this.service = new IndexService<ScriptIndexSnapshot>({
            global: {
                cache: { folder, extension, layer: 'global', preserveFileOrder: true },
                validateCacheSnapshot: (value): value is ScriptIndexSnapshot =>
                    isScriptIndexSnapshot(value, options) && value.dlcFiles !== undefined,
                build: async (size, signal) => {
                    const [files, dlcFiles] = await Promise.all([
                        this.buildLayer('global', size, signal),
                        this.buildLayer('dlc', size, signal),
                    ]);
                    return { files, dlcFiles };
                },
                commit: snapshot => {
                    this.base = new ScriptIndexState(precedence, snapshot.files);
                    this.dlc = new ScriptIndexState(precedence, snapshot.dlcFiles);
                },
                reset: () => { this.base = this.dlc = undefined; },
                statusMessage: options.statusMessage,
                telemetryEvent,
            },
            workspace: {
                cache: { folder, extension, layer: 'workspace', preserveFileOrder: true },
                validateCacheSnapshot: (value): value is ScriptIndexSnapshot =>
                    isScriptIndexSnapshot(value, options) && value.dlcFiles === undefined,
                build: async (size, signal) => ({ files: await this.buildLayer('workspace', size, signal) }),
                commit: snapshot => {
                    this.updates.invalidateAll();
                    this.workspace = new ScriptIndexState(precedence, snapshot.files);
                },
                reset: () => {
                    this.updates.invalidateAll();
                    this.workspace = undefined;
                },
                statusMessage: options.workspaceStatusMessage,
                telemetryEvent: telemetryEvent + '.workspace',
            },
        });
    }

    public register(): vscode.Disposable {
        if (!this.options.enabled()) { return vscode.Disposable.from(); }
        return registerWorkspaceIndexWatcher({
            service: this.service,
            updates: this.updates,
            folder: this.options.folder,
            extension: this.options.extension,
            typingDelay: this.options.typingDelay,
            load: (file, signal) => this.readEntries(file, 'workspace', undefined, signal),
            commit: (file, entries) => this.workspace?.replace(file, entries ?? []),
        });
    }

    public async prewarm(): Promise<void> {
        if (this.options.enabled()) {
            await this.service.warm(['global', 'workspace'], { showStatusBar: false });
        }
    }

    public isReady(): boolean {
        return !this.options.enabled() || (this.service.isReady('workspace') && this.service.isReady('global'));
    }

    public tryFind(name: string | undefined): string | undefined {
        if (!name || !this.options.enabled()) { return undefined; }
        return this.lookup(name);
    }

    public async find(name: string | undefined): Promise<string | undefined> {
        if (!name || !this.options.enabled()) { return undefined; }
        await this.service.ensure('workspace');
        const file = this.workspace?.get(name);
        if (file !== undefined) { return file; }
        await this.service.warm(['workspace', 'global']);
        return this.lookup(name);
    }

    public async findFilesByName(names: readonly (string | undefined)[]): Promise<ReadonlyMap<string, string>> {
        const files = new Map<string, string>();
        if (!this.options.enabled()) { return files; }
        const unique = [...new Set(names.filter((name): name is string => !!name))];
        if (!unique.length) { return files; }
        await this.service.ensure('workspace');
        if (unique.some(name => !this.workspace?.get(name))) {
            await this.service.warm(['workspace', 'global']);
        }
        for (const name of unique) {
            const file = this.lookup(name);
            if (file !== undefined) { files.set(name, file); }
        }
        return files;
    }

    public async names(): Promise<string[]> {
        if (!this.options.enabled()) { return []; }
        await this.service.warm(['global', 'workspace']);
        const result = new Set<string>();
        for (const index of [this.base, this.dlc, this.workspace]) {
            if (index) {
                for (const name of index.names()) { result.add(name); }
            }
        }
        return [...result];
    }

    private lookup(name: string): string | undefined {
        return findIndexedFile(name, this.workspace, this.dlc, this.base);
    }

    private async buildLayer(layer: keyof typeof layers, size: [number], signal: AbortSignal): Promise<ScriptIndexFile[]> {
        const { folder, extension } = this.options;
        const files = await listFilesFromModOrHOI4(folder, { ...layers[layer], recursively: true });
        signal.throwIfAborted();
        // Merge in fileloader order regardless of which of the eight reads finishes first.
        return mapWithConcurrency(files.filter(file => file.toLowerCase().endsWith(extension)), 8, async relative => {
            const file = folder + '/' + relative;
            return { file, entries: await this.readEntries(file, layer, size, signal) };
        });
    }

    private async readEntries(file: string, layer: keyof typeof layers, size?: [number], signal?: AbortSignal): Promise<string[]> {
        const { kind } = this.options;
        signal?.throwIfAborted();
        try {
            const [buffer, uri] = await measureAsync('index.read', { kind, layer },
                () => readFileFromModOrHOI4(file, { ...layers[layer], priority: 'background' }));
            signal?.throwIfAborted();
            const entries = await extractScriptIndex(kind, buffer, localize('infile', 'In file {0}:\n', uri.toString()), signal);
            signal?.throwIfAborted();
            if (size) { size[0] += buffer.length; }
            return entries;
        } catch (reason) {
            signal?.throwIfAborted();
            this.options.onError(reason, file, layer === 'global');
            return [];
        }
    }
}

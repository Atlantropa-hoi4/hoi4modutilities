import * as assert from 'assert';
import * as path from 'path';
import Module = require('module');
import { LatestUpdateCoordinator } from '../../src/util/latestUpdate';
import { FakeUpdateClock } from './fake-update-clock';

interface MockUri {
    fsPath: string;
    path: string;
    toString(): string;
}

class MockDisposable {
    constructor(private readonly callback: () => void = () => undefined) {}

    public dispose(): void {
        this.callback();
    }

    public static from(...disposables: Array<{ dispose(): void }>): MockDisposable {
        return new MockDisposable(() => disposables.forEach(disposable => disposable.dispose()));
    }
}

class MockRelativePattern {
    constructor(public readonly base: MockUri, public readonly pattern: string) {}
}

class MockFileSystemWatcher {
    public readonly changeListeners: Array<(file: MockUri) => void> = [];
    public readonly createListeners: Array<(file: MockUri) => void> = [];
    public readonly deleteListeners: Array<(file: MockUri) => void> = [];
    public disposed = false;

    constructor(public readonly pattern: unknown) {}

    public onDidChange(listener: (file: MockUri) => void): MockDisposable {
        return this.addListener(this.changeListeners, listener);
    }

    public onDidCreate(listener: (file: MockUri) => void): MockDisposable {
        return this.addListener(this.createListeners, listener);
    }

    public onDidDelete(listener: (file: MockUri) => void): MockDisposable {
        return this.addListener(this.deleteListeners, listener);
    }

    public fireChange(file: MockUri): void {
        [...this.changeListeners].forEach(listener => listener(file));
    }

    public fireCreate(file: MockUri): void {
        [...this.createListeners].forEach(listener => listener(file));
    }

    public fireDelete(file: MockUri): void {
        [...this.deleteListeners].forEach(listener => listener(file));
    }

    public dispose(): void {
        this.disposed = true;
    }

    private addListener(
        listeners: Array<(file: MockUri) => void>,
        listener: (file: MockUri) => void,
    ): MockDisposable {
        listeners.push(listener);
        return new MockDisposable(() => {
            const index = listeners.indexOf(listener);
            if (index >= 0) {
                listeners.splice(index, 1);
            }
        });
    }
}

const workspaceRoot = createUri(path.join('C:', 'workspace'));
const createdWatchers: MockFileSystemWatcher[] = [];
let contentSourceRefreshCount = 0;
let selectedRoots: Promise<MockUri[]> = Promise.resolve([]);
let changeSource: () => void;
let open: (file: MockUri) => void;
let edit: (file: MockUri, contentChanged?: boolean) => void;
let rename: (files: Array<{ oldUri: MockUri; newUri: MockUri }>) => void;
const nodeModule = Module as typeof Module & {
    _load: (request: string, parent: NodeModule | undefined, isMain: boolean) => unknown;
};
const originalLoad = nodeModule._load;

nodeModule._load = function(request: string, parent: NodeModule | undefined, isMain: boolean) {
    if (request === 'vscode') {
        return {
            Disposable: MockDisposable,
            RelativePattern: MockRelativePattern,
            Uri: {
                file: (value: string) => createUri(value),
                parse: (value: string) => createUri(value),
                joinPath: (base: MockUri, ...segments: string[]) => createUri(path.join(base.fsPath, ...segments)),
            },
            env: {
                language: 'en',
            },
            window: {
                setStatusBarMessage: () => undefined,
                createOutputChannel: () => ({
                    appendLine: () => undefined,
                    show: () => undefined,
                }),
            },
            workspace: {
                getConfiguration: () => ({
                    get: <T>(_key: string, defaultValue: T) => defaultValue,
                }),
                getWorkspaceFolder: (file: MockUri) => file === workspaceRoot || isWithinWorkspace(file) ? { uri: workspaceRoot } : undefined,
                onDidChangeWorkspaceFolders: () => new MockDisposable(),
                onDidOpenTextDocument: (listener: (document: unknown) => void) => {
                    open = uri => listener({ uri });
                    return new MockDisposable();
                },
                onDidChangeTextDocument: (listener: (event: unknown) => void) => {
                    edit = (uri, contentChanged = true) => listener({ document: { uri }, contentChanges: contentChanged ? [{}] : [] });
                    return new MockDisposable();
                },
                onDidCloseTextDocument: () => new MockDisposable(),
                onDidCreateFiles: () => new MockDisposable(),
                onDidDeleteFiles: () => new MockDisposable(),
                onDidRenameFiles: (listener: (event: unknown) => void) => {
                    rename = files => listener({ files });
                    return new MockDisposable();
                },
                onDidChangeConfiguration: () => new MockDisposable(),
                createFileSystemWatcher: (pattern: unknown) => {
                    const watcher = new MockFileSystemWatcher(pattern);
                    createdWatchers.push(watcher);
                    return watcher;
                },
            },
        };
    }

    const parentFile = parent?.filename ?? '';
    const isIndexModule = /(?:localisationIndex|sharedFocusIndex|gfxindex|workspaceIndexWatcher|scriptIndex)\.js$/.test(parentFile);
    if (isIndexModule && (request.endsWith('/fileloader') || request.endsWith('\\fileloader'))) {
        return {
            getFilePathFromMod: async (relative: string) => createUri(relative),
            getSelectedModRootFolders: () => selectedRoots,
            listFilesFromModOrHOI4: async () => [],
            readFileFromModOrHOI4: async () => {
                throw new Error('Unexpected file read');
            },
            refreshFileContentSource: () => ++contentSourceRefreshCount,
        };
    }

    if (isIndexModule && (request.endsWith('/modfile') || request.endsWith('\\modfile'))) {
        return {
            onDidChangeSelectedModSource: (listener: () => void) => {
                changeSource = listener;
                return new MockDisposable();
            },
        };
    }

    if (isIndexModule && (request.endsWith('/featureflags') || request.endsWith('\\featureflags'))) {
        return {
            isLocalisationIndexEnabled: () => true,
            isSharedFocusIndexEnabled: () => true,
            isGfxIndexEnabled: () => true,
        };
    }

    return originalLoad.call(this, request, parent, isMain);
};

for (const module of ['workspaceIndexWatcher', 'scriptIndex', 'gfxindex', 'localisationIndex']) {
    delete require.cache[require.resolve('../../src/util/' + module)];
}
delete require.cache[require.resolve('../../src/util/sharedFocusIndex')];
const {
    registerLocalisationIndex,
} = require('../../src/util/localisationIndex') as typeof import('../../src/util/localisationIndex');
const {
    registerSharedFocusIndex,
} = require('../../src/util/sharedFocusIndex') as typeof import('../../src/util/sharedFocusIndex');
const { registerGfxIndex } = require('../../src/util/gfxindex') as typeof import('../../src/util/gfxindex');
const { registerWorkspaceIndexWatcher, registerIndexInvalidationWatcher } =
    require('../../src/util/workspaceIndexWatcher') as typeof import('../../src/util/workspaceIndexWatcher');
nodeModule._load = originalLoad;

describe('workspace index filesystem watchers', () => {
    beforeEach(() => {
        createdWatchers.length = 0;
        contentSourceRefreshCount = 0;
        selectedRoots = Promise.resolve([]);
    });

    it('invalidates combined indexes once per relevant batch, including raw events in dependency mods', async () => {
        const root = createUri(path.join('C:', 'other'));
        selectedRoots = Promise.resolve([workspaceRoot, root]);
        let invalidations = 0;
        const registration = registerIndexInvalidationWatcher('events', '.txt', () => invalidations++);
        try {
            await waitForMicrotasks();
            assert.strictEqual(createdWatchers[0].pattern, '**/events/**/*.txt');
            assert.deepStrictEqual(createdWatchers[1].pattern, new MockRelativePattern(root, 'events/**/*.txt'));
            const event = (name: string) => createUri(path.join(workspaceRoot.path, 'events', name));
            const file = createUri(path.join(root.path, 'events', 'nested', 'dep.txt'));
            edit(createUri(path.join(workspaceRoot.path, 'common', 'national_focus', 'other.txt')));
            edit(event('test.txt'), false);
            edit(event('notes.yml'));
            assert.strictEqual(invalidations, 0);
            open(event('test.txt'));
            rename([{ oldUri: event('test.txt'), newUri: event('renamed.txt') }]);
            createdWatchers[1].fireCreate(file);
            assert.strictEqual(invalidations, 3);
            assert.strictEqual(contentSourceRefreshCount, 3);
            const stale = createdWatchers[1].changeListeners[0];
            changeSource();
            stale(file);
            assert.strictEqual(invalidations, 4);
        } finally {
            registration.dispose();
        }
    });

    it('observes GFX files under interface and drops late mod-root watchers after switching or disposing', async () => {
        let release!: (roots: MockUri[]) => void;
        selectedRoots = new Promise(resolve => { release = resolve; });
        const registration = registerGfxIndex();
        const root = createUri(path.join('C:', 'other'));
        selectedRoots = Promise.resolve([workspaceRoot, root]);
        changeSource();
        await waitForMicrotasks();
        release([createUri(path.join('C:', 'obsolete'))]);
        await waitForMicrotasks();
        assert.strictEqual(createdWatchers.length, 2);
        assert.strictEqual(createdWatchers[0].pattern, '**/interface/**/*.gfx');
        const file = createUri(path.join(root.path, 'interface', 'mod.gfx'));
        const watcher = createdWatchers[1];
        watcher.fireChange(file);
        edit(file);
        assert.strictEqual(contentSourceRefreshCount, 2);
        const late = watcher.changeListeners[0];
        selectedRoots = Promise.resolve([root]);
        changeSource();
        assert.ok(watcher.disposed);
        late(file);
        registration.dispose();
        await waitForMicrotasks();
        assert.strictEqual(createdWatchers.length, 2);
        assert.strictEqual(contentSourceRefreshCount, 2);
    });

    it('invalidates pending reads before typing settles and cancels redundant work on disk events and disposal', async () => {
        const clock = new FakeUpdateClock();
        clock.install();
        const file = createUri(path.join(workspaceRoot.path, 'interface', 'sample.gfx'));
        let release!: (value: string) => void;
        const oldRead = new Promise<string>(resolve => { release = resolve; });
        const commits: string[] = [];
        let loads = 0;
        const registration = registerWorkspaceIndexWatcher({
            folder: 'interface', extension: '.gfx', typingDelay: 50,
            updates: new LatestUpdateCoordinator<string>(),
            service: { isReady: () => true, rebuildIfActive: () => false, cancelPendingSave: () => undefined },
            load: async () => ++loads === 1 ? oldRead : 'current',
            commit: (_, result) => commits.push(result!),
        });
        try {
            const watcher = createdWatchers[0];
            watcher.fireChange(file);
            await clock.advance();
            assert.strictEqual(loads, 1);
            edit(file);
            release('stale');
            await clock.advance(49);
            assert.deepStrictEqual(commits, []);
            watcher.fireChange(file);
            await clock.advance(1);
            assert.deepStrictEqual(commits, ['current']);
            edit(file);
            registration.dispose();
            await clock.advance(100);
            assert.strictEqual(loads, 2);
        } finally {
            registration.dispose();
            clock.restore();
        }
    });

    it('bounds concurrent rename processing and stops queued reads when a mod is replaced', async () => {
        const commits: string[] = [];
        const signals: AbortSignal[] = [];
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const registration = registerWorkspaceIndexWatcher({
            folder: 'interface', extension: '.gfx', typingDelay: 50,
            updates: new LatestUpdateCoordinator<string>(),
            service: { isReady: () => true, rebuildIfActive: () => false, cancelPendingSave: () => undefined },
            load: async (file, signal) => {
                signals.push(signal);
                await gate;
                return file;
            },
            commit: file => commits.push(file),
        });
        try {
            const gfx = (name: string) => createUri(path.join(workspaceRoot.path, 'interface', name + '.gfx'));
            rename(Array.from({ length: 60 }, (_, i) => ({ oldUri: gfx('old' + i), newUri: gfx('new' + i) })));
            await new Promise(resolve => setImmediate(resolve));
            assert.strictEqual(signals.length, 8);
            changeSource();
            assert.ok(signals.every(signal => signal.aborted));
            release();
            await new Promise(resolve => setImmediate(resolve));
            assert.strictEqual(signals.length, 8);
            assert.deepStrictEqual(commits, []);
            createdWatchers[0].fireCreate(gfx('current'));
            await new Promise(resolve => setImmediate(resolve));
            assert.deepStrictEqual(commits, ['interface/current.gfx']);
        } finally {
            release();
            registration.dispose();
        }
    });

    it('coalesces both sides of a rename batch and ignores unrelated extensions', async () => {
        const registration = registerSharedFocusIndex();
        try {
            const focus = (name: string) => createUri(path.join(workspaceRoot.path, 'common', 'national_focus', name));
            rename([{ oldUri: focus('a.txt'), newUri: focus('b.txt') }, { oldUri: focus('b.txt'), newUri: focus('c.txt') }]);
            edit(focus('notes.md'));
            edit(focus('a.txt'), false);
            assert.strictEqual(contentSourceRefreshCount, 1);
        } finally { registration.dispose(); }
    });

    it('tracks raw workspace localisation changes and disposes the watcher', async () => {
        const registration = registerLocalisationIndex();
        await waitForMicrotasks();
        const watcher = createdWatchers.find(candidate => candidate.pattern === '**/localisation/**/*.yml');
        assert.ok(watcher);
        const file = createUri(path.join(workspaceRoot.fsPath, 'localisation', 'test_l_english.yml'));

        watcher.fireChange(file);
        watcher.fireCreate(file);
        watcher.fireDelete(file);
        assert.strictEqual(contentSourceRefreshCount, 3);

        registration.dispose();
        assert.strictEqual(watcher.disposed, true);
        watcher.fireChange(file);
        assert.strictEqual(contentSourceRefreshCount, 3);
    });

    it('tracks raw workspace shared-focus changes and disposes the watcher', async () => {
        const registration = registerSharedFocusIndex();
        await waitForMicrotasks();
        const watcher = createdWatchers.find(candidate => candidate.pattern === '**/common/national_focus/**/*.txt');
        assert.ok(watcher);
        const file = createUri(path.join(workspaceRoot.fsPath, 'common', 'national_focus', 'test.txt'));

        watcher.fireChange(file);
        watcher.fireCreate(file);
        watcher.fireDelete(file);
        assert.strictEqual(contentSourceRefreshCount, 3);

        registration.dispose();
        assert.strictEqual(watcher.disposed, true);
        watcher.fireDelete(file);
        assert.strictEqual(contentSourceRefreshCount, 3);
    });
});

function createUri(value: string): MockUri {
    return {
        fsPath: value,
        path: value,
        toString: () => value,
    };
}

function isWithinWorkspace(file: MockUri): boolean {
    const relative = path.relative(workspaceRoot.fsPath, file.fsPath);
    return relative !== ''
        && !path.isAbsolute(relative)
        && relative !== '..'
        && !relative.startsWith('..' + path.sep);
}

async function waitForMicrotasks(): Promise<void> {
    for (let index = 0; index < 4; index += 1) {
        await Promise.resolve();
    }
}

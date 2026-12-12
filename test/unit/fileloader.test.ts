import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';
import AdmZip = require('adm-zip');
import Module = require('module');
import type { Uri } from 'vscode';
import type * as Perf from '../../src/util/perf';

const nodeModule = Module as typeof Module & { _load: (request: string, parent: NodeModule | undefined, isMain: boolean) => unknown };
const originalLoad = nodeModule._load;
delete require.cache[require.resolve('../../src/util/fileloader')];
delete require.cache[require.resolve('../../src/util/modfile')];
delete require.cache[require.resolve('../../src/util/vsccommon')];
const moduleCacheBeforeMock = new Set(Object.keys(require.cache));
const mockWorkspaceFolders: Array<{ uri: { fsPath: string; path: string; scheme: string; toString: () => string } }> = [];
const mockFiles = new Set<string>();
const mockDirectories = new Set<string>();
const mockReadContents = new Map<string, string>();
const mockReadCounts = new Map<string, number>();
const mockReadGates = new Map<string, Promise<void>>();
const mockReadFailures = new Set<string>();
const mockDirectoryReadCounts = new Map<string, number>();
const mockModifiedTimes = new Map<string, number>();
const mockDirectoryEntries = new Map<string, Array<[string, number]>>();
const mockTextDocuments: Array<{ uri: ReturnType<typeof createMockUri>; version: number; getText: () => string }> = [];
let mockReadDelayMs = 0;
let mockDirectoryReadDelayMs = 0;
let mockConfigurationModFile = '';
let mockConfigurationLoadDlcContents = false;
let mockConfigurationInstallPath = '';

function normalizeMockPath(value: string): string {
    return path.normalize(value).toLowerCase();
}

function createMockUri(value: string, fragment = '') {
    const portablePath = value.replace(/\\/g, '/').replace(/^\.\//, '');
    const uri = portablePath.startsWith('server.hoi4installpath:') ? portablePath : 'file:///' + value;
    return {
        fsPath: value,
        path: value,
        scheme: 'file',
        fragment,
        toString: () => uri + (fragment ? '#' + fragment : ''),
        with: (change: { fragment: string }) => createMockUri(value, change.fragment),
    };
}

nodeModule._load = function(request: string, parent: NodeModule | undefined, isMain: boolean) {
    if (request === 'vscode') {
        return {
            FileType: {
                File: 1,
                Directory: 2,
            },
            Uri: {
                parse: (value: string) => {
                    const fsPath = value.startsWith('file:///') ? value.slice('file:///'.length) : value;
                    return {
                        fsPath,
                        path: fsPath.replace(/^server\.hoi4installpath:/, ''),
                        scheme: value.match(/^([^:]+):/)?.[1] ?? 'file',
                        toString: () => value,
                    };
                },
                file: createMockUri,
                joinPath: (base: { fsPath?: string; path?: string }, ...segments: string[]) =>
                    createMockUri(path.join(base.fsPath ?? base.path ?? '', ...segments)),
            },
            workspace: {
                workspaceFolders: mockWorkspaceFolders,
                textDocuments: mockTextDocuments,
                getConfiguration: () => ({
                    installPath: mockConfigurationInstallPath,
                    loadDlcContents: mockConfigurationLoadDlcContents,
                    modFile: mockConfigurationModFile,
                    featureFlags: [],
                    previewLocalisation: 'English',
                }),
                fs: {
                    stat: async (uri: { fsPath: string }) => {
                        const normalizedPath = normalizeMockPath(uri.fsPath);
                        const type = mockFiles.has(normalizedPath)
                            ? 1
                            : mockDirectories.has(normalizedPath) ? 2 : undefined;
                        if (type === undefined) {
                            throw new Error(`missing ${uri.fsPath}`);
                        }

                        return { type, mtime: mockModifiedTimes.get(normalizedPath) ?? 1 };
                    },
                    readFile: async (uri: { fsPath: string }) => {
                        const normalizedPath = normalizeMockPath(uri.fsPath);
                        const content = mockReadContents.get(normalizedPath) ?? uri.fsPath;
                        mockReadCounts.set(normalizedPath, (mockReadCounts.get(normalizedPath) ?? 0) + 1);
                        const gate = mockReadGates.get(normalizedPath);
                        if (gate) {
                            await gate;
                        }
                        if (mockReadFailures.has(normalizedPath)) {
                            throw new Error(`read failed ${uri.fsPath}`);
                        }
                        if (mockReadDelayMs > 0) {
                            await new Promise(resolve => setTimeout(resolve, mockReadDelayMs));
                        }

                        return Buffer.from(content);
                    },
                    readDirectory: async (uri: { fsPath: string }) => {
                        const normalizedPath = normalizeMockPath(uri.fsPath);
                        const entries = [...(mockDirectoryEntries.get(normalizedPath) ?? [])];
                        mockDirectoryReadCounts.set(
                            normalizedPath,
                            (mockDirectoryReadCounts.get(normalizedPath) ?? 0) + 1,
                        );
                        if (mockDirectoryReadDelayMs > 0) {
                            await new Promise(resolve => setTimeout(resolve, mockDirectoryReadDelayMs));
                        }
                        return entries;
                    },
                },
            },
        };
    }

    return originalLoad.call(this, request, parent, isMain);
};

const {
    clearDlcZipCache,
    createFileLoaderCacheKey,
    createSelectedModSourceCacheKey,
    expiryToken,
    getFilePathFromModOrHOI4,
    getModRootCandidatePaths,
    isPathCoveredByReplacePath,
    listFilesInDlcZipEntries,
    listFilesFromModOrHOI4,
    readFileFromModOrHOI4,
    readFileFromPath,
    refreshFileContentSource,
} = require('../../src/util/fileloader') as typeof import('../../src/util/fileloader');
const {
    refreshSelectedModSource,
} = require('../../src/util/modfile') as typeof import('../../src/util/modfile');
const { getPerfSnapshot, resetPerfMetrics } = require('../../src/util/perf') as typeof Perf;
nodeModule._load = originalLoad;
for (const moduleId of Object.keys(require.cache)) {
    if (!moduleCacheBeforeMock.has(moduleId) && moduleId.includes(`${path.sep}src${path.sep}`)) {
        delete require.cache[moduleId];
    }
}

describe('fileloader mod root helpers', () => {
    beforeEach(() => {
        mockWorkspaceFolders.length = 0;
        mockTextDocuments.length = 0;
        mockFiles.clear();
        mockDirectories.clear();
        mockReadContents.clear();
        mockReadCounts.clear();
        mockReadGates.clear();
        mockReadFailures.clear();
        mockDirectoryReadCounts.clear();
        mockModifiedTimes.clear();
        mockDirectoryEntries.clear();
        mockReadDelayMs = 0;
        mockDirectoryReadDelayMs = 0;
        mockConfigurationModFile = '';
        mockConfigurationLoadDlcContents = false;
        mockConfigurationInstallPath = '';
        clearDlcZipCache();
        resetPerfMetrics();
    });

    it('keeps open-document expiry stable until an unsaved edit changes its version', async () => {
        const root = path.join('C:', 'workspace-open-expiry');
        const relativePath = 'common/dependency.txt';
        const uri = createMockUri(path.join(root, relativePath));
        let text = 'unsaved initial';
        let textReads = 0;
        const document = { uri, version: 1, getText: () => { textReads++; return text; } };
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockFiles.add(normalizeMockPath(uri.fsPath));
        mockTextDocuments.push(document);
        const openedUri = uri.with({ fragment: ':opened' });
        const originalNow = Date.now;
        let now = 1000;
        Date.now = () => now++;

        try {
            const initial = await expiryToken(openedUri as any);
            assert.strictEqual(await expiryToken(openedUri as any), initial);
            assert.strictEqual(textReads, 0);
            const [buffer, resolvedUri] = await readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false });
            assert.strictEqual(buffer.toString(), text);
            assert.strictEqual(resolvedUri.toString(), openedUri.toString());
            assert.strictEqual(mockReadCounts.size, 0);

            text = 'unsaved changed';
            document.version++;
            const edited = await expiryToken(openedUri as any);
            assert.notStrictEqual(edited, initial);
            assert.strictEqual(await expiryToken(openedUri as any), edited);
            assert.strictEqual((await readFileFromPath(openedUri as any))[0].toString(), text);
        } finally {
            Date.now = originalNow;
        }
    });

    it('invalidates open-document expiry on close and reopen at the same URI and version', async () => {
        const uri = createMockUri(path.join('C:', 'workspace-reopened', 'common', 'dependency.txt'));
        const openedUri = uri.with({ fragment: ':opened' });
        mockFiles.add(normalizeMockPath(uri.fsPath));
        mockReadContents.set(normalizeMockPath(uri.fsPath), 'disk contents');
        mockTextDocuments.push({ uri, version: 1, getText: () => 'first unsaved contents' });
        const initial = await expiryToken(openedUri as any);

        mockTextDocuments.length = 0;
        const closed = await expiryToken(openedUri as any);
        assert.notStrictEqual(closed, initial);
        assert.strictEqual(closed, await expiryToken(uri as any));
        const [buffer, resolvedUri] = await readFileFromPath(openedUri as any);
        assert.strictEqual(buffer.toString(), 'disk contents');
        assert.strictEqual(resolvedUri.toString(), uri.toString());

        mockTextDocuments.push({ uri: createMockUri(uri.fsPath), version: 1, getText: () => 'reopened unsaved contents' });
        const reopened = await expiryToken(openedUri as any);
        assert.notStrictEqual(reopened, initial);
        assert.notStrictEqual(reopened, closed);
        assert.strictEqual(await expiryToken(openedUri as any), reopened);
        assert.strictEqual((await readFileFromPath(openedUri as any))[0].toString(), 'reopened unsaved contents');
    });

    it('preserves missing, disk and DLC expiry tokens', async () => {
        const uri = createMockUri(path.join('C:', 'expiry', 'archive.zip'));
        mockFiles.add(normalizeMockPath(uri.fsPath));
        mockModifiedTimes.set(normalizeMockPath(uri.fsPath), 42);

        assert.strictEqual(await expiryToken(undefined), '');
        assert.strictEqual(await expiryToken(uri as any), uri.toString() + '@42');
        assert.strictEqual(await expiryToken(uri.with({ fragment: 'common/example.txt' }) as any), uri.toString() + '@42');
        mockModifiedTimes.set(normalizeMockPath(uri.fsPath), 43);
        assert.strictEqual(await expiryToken(uri as any), uri.toString() + '@43');
    });

    it('uses descriptor.mod parent directory as a mod content root', () => {
        const modRoot = path.join('C:', 'Users', 'Administrator', 'Documents', 'Paradox Interactive', 'Hearts of Iron IV', 'mod', 'Kaiserreich-Meowl');
        const candidates = getModRootCandidatePaths(path.join(modRoot, 'descriptor.mod'), 'mod/Kaiserreich-Meowl');

        assert.strictEqual(candidates[0], modRoot);
    });

    it('can resolve launcher .mod paths relative to the HOI4 user data folder', () => {
        const hoi4UserDir = path.join('C:', 'Users', 'Administrator', 'Documents', 'Paradox Interactive', 'Hearts of Iron IV');
        const launcherModFile = path.join(hoi4UserDir, 'mod', 'Kaiserreich-Meowl.mod');
        const candidates = getModRootCandidatePaths(launcherModFile, 'mod/Kaiserreich-Meowl');

        assert.ok(candidates.includes(path.join(hoi4UserDir, 'mod', 'Kaiserreich-Meowl')));
    });

    it('loads files from launcher-declared dependency mods after the selected mod', async () => {
        const registryRoot = path.join('C:', 'hoi4-user', 'mod');
        const selectedModFile = path.join(registryRoot, 'selected.mod');
        const selectedModRoot = path.join('C:', 'workshop', 'selected-content');
        const dependencyModFile = path.join(registryRoot, 'dependency.mod');
        const dependencyModRoot = path.join('C:', 'workshop', 'dependency-content');
        const relativePath = 'interface/dependency-colors.gfx';
        const dependencyInterfaceRoot = path.join(dependencyModRoot, 'interface');

        mockConfigurationModFile = selectedModFile;
        for (const file of [selectedModFile, dependencyModFile, path.join(dependencyModRoot, relativePath)]) {
            mockFiles.add(normalizeMockPath(file));
        }
        for (const directory of [registryRoot, selectedModRoot, dependencyModRoot, dependencyInterfaceRoot]) {
            mockDirectories.add(normalizeMockPath(directory));
        }
        mockDirectoryEntries.set(normalizeMockPath(registryRoot), [
            ['selected.mod', 1],
            ['dependency.mod', 1],
        ]);
        mockDirectoryEntries.set(normalizeMockPath(dependencyInterfaceRoot), [
            ['dependency-colors.gfx', 1],
        ]);
        mockReadContents.set(normalizeMockPath(selectedModFile), [
            'name = "Selected Mod"',
            `path = "${selectedModRoot.replace(/\\/g, '/')}"`,
            'dependencies = { "External Icons" }',
        ].join('\n'));
        mockReadContents.set(normalizeMockPath(dependencyModFile), [
            'name = "External Icons"',
            `path = "${dependencyModRoot.replace(/\\/g, '/')}"`,
        ].join('\n'));
        mockReadContents.set(normalizeMockPath(path.join(dependencyModRoot, relativePath)), 'dependency-icon');

        const resolved = await readFileFromModOrHOI4(relativePath, { hoi4: false });
        const listed = await listFilesFromModOrHOI4('interface', {
            recursively: true,
            hoi4: false,
            dlc: false,
        });

        assert.strictEqual(resolved[0].toString(), 'dependency-icon');
        assert.strictEqual(resolved[1].fsPath, path.join(dependencyModRoot, relativePath));
        assert.deepStrictEqual(listed, ['dependency-colors.gfx']);
        const backgroundResolved = await readFileFromModOrHOI4(relativePath, { hoi4: false, priority: 'background' });
        assert.strictEqual(backgroundResolved[0].toString(), resolved[0].toString());
        assert.strictEqual(backgroundResolved[1].toString(), resolved[1].toString());
    });

    it('keeps selected mod files ahead of dependency mod files', async () => {
        const registryRoot = path.join('C:', 'hoi4-user', 'mod');
        const selectedModFile = path.join(registryRoot, 'priority-selected.mod');
        const selectedModRoot = path.join(registryRoot, 'priority-selected-content');
        const dependencyModFile = path.join(registryRoot, 'priority-dependency.mod');
        const dependencyModRoot = path.join(registryRoot, 'priority-dependency-content');
        const relativePath = 'interface/focus-icons.gfx';
        const selectedFile = path.join(selectedModRoot, relativePath);
        const dependencyFile = path.join(dependencyModRoot, relativePath);

        mockConfigurationModFile = selectedModFile;
        for (const file of [selectedModFile, dependencyModFile, selectedFile, dependencyFile]) {
            mockFiles.add(normalizeMockPath(file));
        }
        for (const directory of [registryRoot, selectedModRoot, dependencyModRoot]) {
            mockDirectories.add(normalizeMockPath(directory));
        }
        mockDirectoryEntries.set(normalizeMockPath(registryRoot), [
            ['priority-selected.mod', 1],
            ['priority-dependency.mod', 1],
        ]);
        mockReadContents.set(normalizeMockPath(selectedModFile), [
            `path = "${selectedModRoot.replace(/\\/g, '/')}"`,
            'dependencies = { "External Icons" }',
        ].join('\n'));
        mockReadContents.set(normalizeMockPath(dependencyModFile), [
            'name = "External Icons"',
            `path = "${dependencyModRoot.replace(/\\/g, '/')}"`,
        ].join('\n'));
        mockReadContents.set(normalizeMockPath(selectedFile), 'selected');
        mockReadContents.set(normalizeMockPath(dependencyFile), 'dependency');

        const resolved = await readFileFromModOrHOI4(relativePath, { hoi4: false });

        assert.strictEqual(resolved[0].toString(), 'selected');
        assert.strictEqual(resolved[1].fsPath, selectedFile);
        const backgroundResolved = await readFileFromModOrHOI4(relativePath, { hoi4: false, priority: 'background' });
        assert.strictEqual(backgroundResolved[0].toString(), 'selected');
        assert.strictEqual(backgroundResolved[1].fsPath, selectedFile);
    });

    it('reads unsaved selected and dependency GUI documents outside workspace folders', async () => {
        const registryRoot = path.join('C:', 'hoi4-user', 'unsaved-gui-mods');
        const selectedModFile = path.join(registryRoot, 'selected.mod');
        const dependencyModFile = path.join(registryRoot, 'dependency.mod');
        const selectedRoot = path.join('C:', 'external-selected-gui');
        const dependencyRoot = path.join('C:', 'external-dependency-gui');
        mockConfigurationModFile = selectedModFile;
        for (const directory of [registryRoot, selectedRoot, dependencyRoot]) {
            mockDirectories.add(normalizeMockPath(directory));
        }
        for (const file of [selectedModFile, dependencyModFile]) { mockFiles.add(normalizeMockPath(file)); }
        mockDirectoryEntries.set(normalizeMockPath(registryRoot), [['selected.mod', 1], ['dependency.mod', 1]]);
        mockReadContents.set(normalizeMockPath(selectedModFile), [
            'name = "Selected GUI"', `path = "${selectedRoot.replace(/\\/g, '/')}"`, 'dependencies = { "Dependency GUI" }',
        ].join('\n'));
        mockReadContents.set(normalizeMockPath(dependencyModFile), [
            'name = "Dependency GUI"', `path = "${dependencyRoot.replace(/\\/g, '/')}"`,
        ].join('\n'));

        for (const [root, name] of [[selectedRoot, 'selected'], [dependencyRoot, 'dependency']]) {
            const relative = `interface/${name}.gui`;
            const uri = createMockUri(path.join(root, relative));
            mockFiles.add(normalizeMockPath(uri.fsPath));
            mockReadContents.set(normalizeMockPath(uri.fsPath), 'disk GUI');
            const document = { uri, version: 1, getText: () => `unsaved ${name} GUI` };
            mockTextDocuments.push(document);
            const resolved = await getFilePathFromModOrHOI4(relative, { hoi4: false, dlc: false });
            assert.strictEqual(resolved?.fragment, ':opened');
            const firstToken = await expiryToken(resolved);
            assert.strictEqual((await readFileFromModOrHOI4(relative, { hoi4: false, dlc: false }))[0].toString(), document.getText());
            document.version++;
            assert.notStrictEqual(await expiryToken(resolved), firstToken);
            assert.strictEqual(mockReadCounts.get(normalizeMockPath(uri.fsPath)) ?? 0, 0);
        }
    });

    it('treats replace_path entries as covering their descendants', () => {
        assert.strictEqual(isPathCoveredByReplacePath('common', 'common'), true);
        assert.strictEqual(isPathCoveredByReplacePath('common/national_focus', 'common'), true);
        assert.strictEqual(isPathCoveredByReplacePath('common/national_focus/file.txt', 'common/national_focus'), true);
        assert.strictEqual(isPathCoveredByReplacePath('history/countries', 'common'), false);
    });

    it('separates in-flight reads when their configured content source changes', () => {
        const initial = createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: true, dlc: true });

        mockConfigurationInstallPath = 'C:\\hoi4-new';
        assert.notStrictEqual(createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: true, dlc: true }), initial);
        mockConfigurationInstallPath = '';

        mockConfigurationLoadDlcContents = true;
        assert.notStrictEqual(createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: true, dlc: true }), initial);
        mockConfigurationLoadDlcContents = false;

        mockConfigurationModFile = 'C:\\mods\\new.mod';
        assert.notStrictEqual(createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: true, dlc: true }), initial);
        mockConfigurationModFile = '';

        mockWorkspaceFolders.push({ uri: createMockUri('C:\\workspace-new') });
        assert.notStrictEqual(createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: true, dlc: true }), initial);
    });

    it('keeps scheduling priority out of source and resolution identities', () => {
        const options = { mod: true, hoi4: false, dlc: false };
        assert.strictEqual(
            createFileLoaderCacheKey('common/example.txt', { ...options, priority: 'background' }),
            createFileLoaderCacheKey('common/example.txt', { ...options, priority: 'interactive' }),
        );
        assert.strictEqual(
            createFileLoaderCacheKey('common/example.txt', options),
            createFileLoaderCacheKey('common/example.txt', { ...options, priority: 'background' }),
        );
    });

    it('includes the selected-mod source generation in loader and root cache keys', () => {
        const initialLoaderKey = createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: false });
        const firstRootKey = createSelectedModSourceCacheKey('file:///C:/mods/source.mod');

        refreshSelectedModSource();

        assert.notStrictEqual(
            createFileLoaderCacheKey('events/test.txt', { mod: true, hoi4: false }),
            initialLoaderKey,
        );
        assert.notStrictEqual(
            createSelectedModSourceCacheKey('file:///C:/mods/source.mod'),
            firstRootKey,
        );
    });

    it('does not reuse an in-flight file read after the content source generation changes', async () => {
        const root = path.join('C:', 'workspace-content-read');
        const relativePath = 'common/changing.txt';
        const absolutePath = path.join(root, relativePath);
        const normalizedPath = normalizeMockPath(absolutePath);
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockConfigurationModFile = path.join('C:', 'missing.mod');
        mockFiles.add(normalizedPath);
        mockReadContents.set(normalizedPath, 'old');
        mockReadDelayMs = 20;

        const oldRead = readFileFromModOrHOI4(relativePath, { hoi4: false });
        await waitForCount(mockReadCounts, normalizedPath, 1);
        mockReadContents.set(normalizedPath, 'new');
        refreshFileContentSource();
        const newRead = readFileFromModOrHOI4(relativePath, { hoi4: false });

        const [oldResult, newResult] = await Promise.all([oldRead, newRead]);
        assert.strictEqual(oldResult[0].toString(), 'old');
        assert.strictEqual(newResult[0].toString(), 'new');
        assert.strictEqual(mockReadCounts.get(normalizedPath), 2);
    });

    it('does not reuse an in-flight file list after the content source generation changes', async () => {
        const root = path.join('C:', 'workspace-content-list');
        const relativePath = 'common';
        const absolutePath = path.join(root, relativePath);
        const normalizedPath = normalizeMockPath(absolutePath);
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockConfigurationModFile = path.join('C:', 'missing.mod');
        mockDirectories.add(normalizedPath);
        mockDirectoryEntries.set(normalizedPath, [['old.txt', 1]]);
        mockDirectoryReadDelayMs = 20;

        const oldList = listFilesFromModOrHOI4(relativePath, { hoi4: false });
        await waitForCount(mockDirectoryReadCounts, normalizedPath, 1);
        mockDirectoryEntries.set(normalizedPath, [['new.txt', 1]]);
        refreshFileContentSource();
        const newList = listFilesFromModOrHOI4(relativePath, { hoi4: false });

        const [oldResult, newResult] = await Promise.all([oldList, newList]);
        assert.deepStrictEqual(oldResult, ['old.txt']);
        assert.deepStrictEqual(newResult, ['new.txt']);
        assert.strictEqual(mockDirectoryReadCounts.get(normalizedPath), 2);
    });

    it('reads and lists integrated ZIPs and loose files after the DLC discovery cache is cleared', async () => {
        const install = 'server.hoi4installpath:/';
        const root = path.join(install, 'integrated_dlc');
        const zipped = path.join(root, 'dlc001');
        const loose = path.join(root, 'dlc002');
        const relative = 'common/shared.txt';
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hoi4-integrated-'));
        try {
            mockConfigurationInstallPath = directory;
            mockConfigurationLoadDlcContents = true;
            assert.deepStrictEqual(await listFilesFromModOrHOI4('common'), []);
            mockDirectoryEntries.set(normalizeMockPath(root), [['dlc001', 2], ['dlc002', 2]]);
            mockDirectoryEntries.set(normalizeMockPath(zipped), [['pack.zip', 1]]);
            mockDirectoryEntries.set(normalizeMockPath(path.join(loose, 'common')), [['loose.txt', 1], ['shared.txt', 1]]);
            for (const dir of [root, zipped, loose, path.join(loose, 'common')]) {
                mockDirectories.add(normalizeMockPath(dir));
            }
            for (const file of [path.join(zipped, 'pack.zip'), path.join(loose, relative), path.join(loose, 'common/loose.txt')]) {
                mockFiles.add(normalizeMockPath(file));
            }
            const archive = new AdmZip();
            archive.addFile(relative, Buffer.from('archived'));
            archive.addFile('common/nested/zip.txt', Buffer.from('nested'));
            const diskFolder = path.join(directory, 'integrated_dlc', 'dlc001');
            await fs.mkdir(diskFolder, { recursive: true });
            await fs.writeFile(path.join(diskFolder, 'pack.zip'), archive.toBuffer());
            clearDlcZipCache();

            assert.deepStrictEqual((await listFilesFromModOrHOI4('common', { recursively: true })).sort(),
                ['loose.txt', 'nested/zip.txt', 'shared.txt']);
            assert.strictEqual((await readFileFromModOrHOI4(relative))[0].toString(), 'archived');
            assert.strictEqual((await getFilePathFromModOrHOI4('common/loose.txt'))?.fsPath, path.join(loose, 'common/loose.txt'));
            const mod = path.join('C:', 'workspace');
            mockWorkspaceFolders.push({ uri: createMockUri(mod) });
            mockFiles.add(normalizeMockPath(path.join(mod, relative)));
            assert.strictEqual((await getFilePathFromModOrHOI4(relative))?.fsPath, path.join(mod, relative));
            assert.strictEqual(await getFilePathFromModOrHOI4('common/loose.txt', { dlc: false }), undefined);
        } finally {
            await fs.rm(directory, { recursive: true, force: true });
        }
    });

    it('merges both loose DLC roots in order and respects a selected mod replace_path', async () => {
        mockConfigurationLoadDlcContents = true;
        const install = 'server.hoi4installpath:/';
        for (const name of ['dlc', 'integrated_dlc']) {
            const root = path.join(install, name);
            const folder = path.join(root, 'dlc001', 'common');
            mockDirectories.add(normalizeMockPath(root));
            mockDirectories.add(normalizeMockPath(folder));
            mockDirectoryEntries.set(normalizeMockPath(root), [['dlc001', 2]]);
            mockDirectoryEntries.set(normalizeMockPath(folder), [['shared.txt', 1], [name + '.txt', 1]]);
            mockFiles.add(normalizeMockPath(path.join(folder, 'shared.txt')));
        }
        assert.deepStrictEqual(await listFilesFromModOrHOI4('common'), ['shared.txt', 'dlc.txt', 'integrated_dlc.txt']);
        const resolved = await getFilePathFromModOrHOI4('common/shared.txt');
        assert.strictEqual(resolved?.fsPath, path.join(install, 'dlc/dlc001/common/shared.txt'));

        mockConfigurationModFile = path.join('C:', 'mod', 'replacement.mod');
        mockFiles.add(normalizeMockPath(mockConfigurationModFile));
        mockReadContents.set(normalizeMockPath(mockConfigurationModFile), 'replace_path = "common"');
        assert.strictEqual(await getFilePathFromModOrHOI4('common/shared.txt'), undefined);
        assert.deepStrictEqual(await listFilesFromModOrHOI4('common'), []);
    });

    it('prefers DLC files over base files and isolates dlc:false reads', async () => {
        const relativePath = 'common/example.txt';
        const installRoot = 'server.hoi4installpath:/';
        const dlcRoot = path.join(installRoot, 'dlc');
        const dlcFolderName = 'dlc001';
        const dlcFolder = path.join(dlcRoot, dlcFolderName);
        const dlcFile = path.join(dlcFolder, relativePath);
        const baseFile = path.join(installRoot, relativePath);

        mockConfigurationLoadDlcContents = true;
        mockDirectories.add(normalizeMockPath(dlcRoot));
        mockDirectories.add(normalizeMockPath(dlcFolder));
        mockDirectoryEntries.set(normalizeMockPath(dlcRoot), [[dlcFolderName, 2]]);
        mockDirectoryEntries.set(normalizeMockPath(dlcFolder), []);
        mockFiles.add(normalizeMockPath(dlcFile));
        mockFiles.add(normalizeMockPath(baseFile));
        mockReadContents.set(normalizeMockPath(dlcFile), 'dlc');
        mockReadContents.set(normalizeMockPath(baseFile), 'base');

        const [withDlc, withoutDlc] = await Promise.all([
            readFileFromModOrHOI4(relativePath, { mod: false }),
            readFileFromModOrHOI4(relativePath, { mod: false, dlc: false }),
        ]);

        assert.strictEqual(withDlc[0].toString(), 'dlc');
        assert.strictEqual(withDlc[1].fsPath, dlcFile);
        assert.strictEqual(withoutDlc[0].toString(), 'base');
        assert.strictEqual(withoutDlc[1].fsPath, baseFile);

        const dlcOnly = await readFileFromModOrHOI4(relativePath, { mod: false, hoi4: false });
        assert.strictEqual(dlcOnly[0].toString(), 'dlc');
        const backgroundResolved = await readFileFromModOrHOI4(relativePath, { mod: false, priority: 'background' });
        const backgroundBase = await readFileFromModOrHOI4(relativePath, { mod: false, dlc: false, priority: 'background' });
        assert.strictEqual(backgroundResolved[0].toString(), 'dlc');
        assert.strictEqual(backgroundResolved[1].fsPath, dlcFile);
        assert.strictEqual(backgroundBase[0].toString(), 'base');
        assert.strictEqual(backgroundBase[1].fsPath, baseFile);
    });

    it('lists DLC files before base files and isolates dlc:false lists', async () => {
        const relativePath = 'common';
        const installRoot = 'server.hoi4installpath:/';
        const dlcRoot = path.join(installRoot, 'dlc');
        const dlcFolderName = 'dlc001';
        const dlcFolder = path.join(dlcRoot, dlcFolderName);
        const dlcContentFolder = path.join(dlcFolder, relativePath);
        const baseContentFolder = path.join(installRoot, relativePath);

        mockConfigurationLoadDlcContents = true;
        for (const directory of [dlcRoot, dlcFolder, dlcContentFolder, baseContentFolder]) {
            mockDirectories.add(normalizeMockPath(directory));
        }
        mockDirectoryEntries.set(normalizeMockPath(dlcRoot), [[dlcFolderName, 2]]);
        mockDirectoryEntries.set(normalizeMockPath(dlcFolder), []);
        mockDirectoryEntries.set(normalizeMockPath(dlcContentFolder), [
            ['dlc-only.txt', 1],
            ['shared.txt', 1],
        ]);
        mockDirectoryEntries.set(normalizeMockPath(baseContentFolder), [
            ['shared.txt', 1],
            ['base-only.txt', 1],
        ]);

        const [withDlc, withoutDlc] = await Promise.all([
            listFilesFromModOrHOI4(relativePath, { mod: false }),
            listFilesFromModOrHOI4(relativePath, { mod: false, dlc: false }),
        ]);

        assert.deepStrictEqual(withDlc, ['dlc-only.txt', 'shared.txt', 'base-only.txt']);
        assert.deepStrictEqual(withoutDlc, ['shared.txt', 'base-only.txt']);
    });

    for (const replaceBase of [false, true]) {
        it(`preserves first-source listing order with duplicate paths and replace_path=${replaceBase}`, async () => {
            const firstWorkspace = path.join('C:', 'listing-workspace-first');
            const secondWorkspace = path.join('C:', 'listing-workspace-second');
            const modFile = path.join('C:', 'mods', `listing-order-${replaceBase}.mod`);
            const modRoot = path.join('C:', 'mods', `listing-order-${replaceBase}`);
            const baseRoot = 'server.hoi4installpath:/';
            const sources: Array<[string, string[]]> = [
                [firstWorkspace, ['shared.gfx', 'workspace-first.gfx']],
                [secondWorkspace, ['shared.gfx', 'workspace-second.gfx']],
                [modRoot, ['workspace-second.gfx', 'selected.gfx']],
                [baseRoot, ['selected.gfx', 'base.gfx']],
            ];
            mockWorkspaceFolders.push({ uri: createMockUri(firstWorkspace) }, { uri: createMockUri(secondWorkspace) });
            mockConfigurationModFile = modFile;
            mockFiles.add(normalizeMockPath(modFile));
            mockDirectories.add(normalizeMockPath(modRoot));
            mockReadContents.set(normalizeMockPath(modFile), [
                `path = "${modRoot.replace(/\\/g, '/')}"`,
                replaceBase ? 'replace_path = "interface"' : '',
            ].join('\n'));
            for (const [root, files] of sources) {
                const folder = normalizeMockPath(path.join(root, 'interface'));
                mockDirectories.add(folder);
                mockDirectoryEntries.set(folder, files.map(file => [file, 1]));
            }

            const files = await listFilesFromModOrHOI4('interface', { dlc: false });

            assert.deepStrictEqual(files, [
                'shared.gfx', 'workspace-first.gfx', 'workspace-second.gfx', 'selected.gfx',
                ...(replaceBase ? [] : ['base.gfx']),
            ]);
            assert.strictEqual(
                mockDirectoryReadCounts.get(normalizeMockPath(path.join(baseRoot, 'interface'))) ?? 0,
                replaceBase ? 0 : 1,
            );
        });
    }

    it('lists a workspace that is also the selected mod root only once', async () => {
        const root = path.join('C:', 'shared-root-listing');
        const folder = normalizeMockPath(path.join(root, 'interface'));
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockConfigurationModFile = path.join(root, 'descriptor.mod');
        mockFiles.add(normalizeMockPath(mockConfigurationModFile));
        mockReadContents.set(normalizeMockPath(mockConfigurationModFile), 'name = "Shared"');
        mockDirectories.add(normalizeMockPath(root));
        mockDirectories.add(folder);
        mockDirectoryEntries.set(folder, [['shared.gfx', 1]]);
        assert.deepStrictEqual(await listFilesFromModOrHOI4('interface', { hoi4: false, dlc: false }), ['shared.gfx']);
        assert.strictEqual(mockDirectoryReadCounts.get(folder), 1);
    });

    it('keeps complete large directory listings without argument-count limits', async () => {
        const root = path.join('C:', 'large-listing-workspace');
        const folder = normalizeMockPath(path.join(root, 'interface'));
        const names = Array.from({ length: 160_000 }, (_, index) => `sprite-${index}.gfx`);
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockDirectories.add(folder);
        mockDirectoryEntries.set(folder, names.map(name => [name, 1]));

        const files = await listFilesFromModOrHOI4('interface', { hoi4: false, dlc: false });

        assert.deepStrictEqual(files, names);
    });

    it('lists recursive DLC ZIP files without requiring explicit directory entries', () => {
        const entries = [
            { entryName: 'interface/root.gfx', isDirectory: false },
            { entryName: 'interface/sub/nested.gfx', isDirectory: false },
            { entryName: 'interface/sub/deeper/second.gfx', isDirectory: false },
            { entryName: 'common/ignored.txt', isDirectory: false },
        ] as any;

        assert.deepStrictEqual(listFilesInDlcZipEntries(entries, 'interface'), ['root.gfx']);
        assert.deepStrictEqual(listFilesInDlcZipEntries(entries, 'interface', true), [
            'root.gfx',
            'sub/nested.gfx',
            'sub/deeper/second.gfx',
        ]);
    });

    it('releases file read slots after queued reads complete', async () => {
        const root = path.join('C:', 'workspace');
        mockWorkspaceFolders.push({
            uri: {
                fsPath: root,
                path: root,
                scheme: 'file',
                toString: () => `file:///${root}`,
            },
        });
        mockReadDelayMs = 1;

        const relativePaths = Array.from({ length: 13 }, (_, index) => `file-${index}.txt`);
        for (const relativePath of [...relativePaths, 'after-queue.txt']) {
            mockFiles.add(normalizeMockPath(path.join(root, relativePath)));
        }

        await Promise.all(relativePaths.map(relativePath => readFileFromModOrHOI4(relativePath, { hoi4: false })));
        const nextRead = readFileFromModOrHOI4('after-queue.txt', { hoi4: false });

        const result = await Promise.race([
            nextRead,
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('read slot was not released')), 250)),
        ]);

        assert.ok(result[0].toString().endsWith('after-queue.txt'));
    });

    it('shares direct-read slots and promotes a joined background read before pending index work', async () => {
        const root = path.join('C:', 'workspace-priority-read');
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        const gates = Array.from({ length: 12 }, () => createReadGate());
        const blockers = gates.map((gate, index) => {
            const uri = createMockUri(path.join(root, `blocker-${index}.txt`));
            mockFiles.add(normalizeMockPath(uri.fsPath));
            mockReadGates.set(normalizeMockPath(uri.fsPath), gate.promise);
            // The filesystem fixture implements the URI members consumed by this adapter.
            const readUri = uri as unknown as Uri;
            return readFileFromPath(readUri, undefined, { priority: 'background' });
        });
        const target = 'common/current-preview.txt';
        const preview = 'common/new-preview.txt';
        const backgroundPaths = Array.from({ length: 5 }, (_, index) => `common/index-${index}.txt`);
        for (const relativePath of [target, preview, ...backgroundPaths]) {
            mockFiles.add(normalizeMockPath(path.join(root, relativePath)));
        }
        const targetGate = createReadGate();
        const targetPath = normalizeMockPath(path.join(root, target));
        mockReadGates.set(targetPath, targetGate.promise);
        const background = backgroundPaths.map(relativePath =>
            readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false, priority: 'background' }),
        );
        const targetRead = readFileFromModOrHOI4(target, { hoi4: false, dlc: false, priority: 'background' });
        const joined = readFileFromModOrHOI4(target, { hoi4: false, dlc: false });
        const previewRead = readFileFromModOrHOI4(preview, { hoi4: false, dlc: false });
        const all = [...blockers, ...background, targetRead, joined, previewRead];
        try {
            await waitForReadCondition(() => mockReadCounts.size === 12);
            assert.strictEqual(mockReadCounts.get(targetPath), undefined);
            const queuedCounters = getPerfSnapshot().counters.filter(counter => counter.label === 'fileloader.read.queued');
            assert.deepStrictEqual(queuedCounters.map(counter => ({ tags: counter.tags, count: counter.count })), [
                { tags: { priority: 'background' }, count: 6 },
                { tags: { priority: 'interactive' }, count: 1 },
            ]);
            const promoted = getPerfSnapshot().counters.find(counter => counter.label === 'fileloader.read.promoted');
            assert.strictEqual(promoted?.count, 1);
            gates[0].resolve();
            await waitForReadCondition(() => mockReadCounts.get(targetPath) === 1);
            assert.strictEqual(mockReadCounts.size, 13);
            assert.strictEqual(mockReadCounts.get(normalizeMockPath(path.join(root, preview))), undefined);
            targetGate.resolve();
            await waitForReadCondition(() => mockReadCounts.has(normalizeMockPath(path.join(root, preview))));
        } finally {
            for (const gate of gates) {
                gate.resolve();
            }
            targetGate.resolve();
            await Promise.all(all);
        }
        const targetEntry = getPerfSnapshot().entries.find(entry => entry.label === 'fileloader.read' && entry.tags.path === target);
        assert.strictEqual(targetEntry?.tags.priority, 'interactive');
        assert.strictEqual(typeof targetEntry?.tags.waitMs, 'number');
        const [targetResult, joinedResult] = await Promise.all([targetRead, joined]);
        assert.strictEqual(targetResult, joinedResult);
        assert.strictEqual(mockReadCounts.get(targetPath), 1);
        assert.deepStrictEqual(
            [...mockReadCounts.keys()].slice(12, 14),
            [targetPath, normalizeMockPath(path.join(root, preview))],
        );
        for (const relativePath of backgroundPaths) {
            assert.strictEqual(mockReadCounts.get(normalizeMockPath(path.join(root, relativePath))), 1);
        }
    });

    it('reads the latest unsaved text when a queued background read is promoted', async () => {
        const root = path.join('C:', 'workspace-priority-open');
        const uri = createMockUri(path.join(root, 'common/opened.txt'));
        let text = 'old unsaved contents';
        const document = { uri, version: 1, getText: () => text };
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockFiles.add(normalizeMockPath(uri.fsPath));
        mockTextDocuments.push(document);
        const gate = createReadGate();
        const blockers = Array.from({ length: 12 }, (_, index) => {
            const blockerUri = createMockUri(path.join(root, `blocker-${index}.txt`));
            mockReadGates.set(normalizeMockPath(blockerUri.fsPath), gate.promise);
            // The filesystem fixture implements the URI members consumed by this adapter.
            const readUri = blockerUri as unknown as Uri;
            return readFileFromPath(readUri, undefined, { priority: 'background' });
        });
        const background = readFileFromModOrHOI4('common/opened.txt', { hoi4: false, dlc: false, priority: 'background' });
        text = 'new unsaved contents';
        document.version++;
        const joined = readFileFromModOrHOI4('common/opened.txt', { hoi4: false, dlc: false });
        gate.resolve();
        const results = await Promise.all([...blockers, background, joined]);
        assert.strictEqual(results[12], results[13]);
        assert.strictEqual(results[12][0].toString(), text);
        assert.strictEqual(results[12][1].fragment, ':opened');
        assert.strictEqual(mockReadCounts.has(normalizeMockPath(uri.fsPath)), false);
    });

    it('cleans failed coalesced reads so a later foreground read can retry', async () => {
        const root = path.join('C:', 'workspace-priority-failure');
        const relativePath = 'common/failing.txt';
        const normalizedPath = normalizeMockPath(path.join(root, relativePath));
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockFiles.add(normalizedPath);
        mockReadFailures.add(normalizedPath);
        const failed = readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false, priority: 'background' });
        const joined = readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false });
        await Promise.all([
            assert.rejects(failed, /read failed/),
            assert.rejects(joined, /read failed/),
        ]);
        assert.strictEqual(mockReadCounts.get(normalizedPath), 1);
        mockReadFailures.clear();
        const [buffer, uri] = await readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false });
        assert.strictEqual(buffer.toString(), path.join(root, relativePath));
        assert.strictEqual(uri.fsPath, path.join(root, relativePath));
        assert.strictEqual(mockReadCounts.get(normalizedPath), 2);
    });

    it('attributes queue wait, resolution, content and active read stages locally', async () => {
        const root = path.join('C:', 'workspace-read-perf');
        const relativePath = 'common/measured.txt';
        const normalizedPath = normalizeMockPath(path.join(root, relativePath));
        mockWorkspaceFolders.push({ uri: createMockUri(root) });
        mockFiles.add(normalizedPath);
        await readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false, priority: 'background' });
        const entries = getPerfSnapshot().entries.filter(value => value.label.startsWith('fileloader.read'));
        assert.strictEqual(entries.length, 1);
        const entry = entries[0];
        assert.strictEqual(entry.label, 'fileloader.read');
        assert.strictEqual(entry.tags.priority, 'background');
        assert.strictEqual(entry.tags.path, relativePath);
        assert.strictEqual(entry.ok, true);
        for (const stage of ['waitMs', 'resolveMs', 'contentMs', 'activeMs']) {
            const duration = entry.tags[stage];
            assert.ok(typeof duration === 'number' && duration >= 0, `missing ${stage} attribution`);
        }
        resetPerfMetrics();
        mockReadFailures.add(normalizedPath);
        await assert.rejects(
            readFileFromModOrHOI4(relativePath, { hoi4: false, dlc: false }),
            /read failed/,
        );
        const failedEntries = getPerfSnapshot().entries.filter(value => value.label.startsWith('fileloader.read'));
        assert.strictEqual(failedEntries.length, 1);
        assert.strictEqual(failedEntries[0].label, 'fileloader.read');
        assert.strictEqual(failedEntries[0].ok, false);
        assert.strictEqual(failedEntries[0].tags.priority, 'interactive');
        assert.match(failedEntries[0].error ?? '', /read failed/);
        for (const stage of ['waitMs', 'resolveMs', 'contentMs', 'activeMs']) {
            assert.strictEqual(typeof failedEntries[0].tags[stage], 'number');
        }
    });

    it('reuses selected mod root resolution across a file read burst', async () => {
        const modFile = path.join('C:', 'mods', 'burst.mod');
        const modRoot = path.join('C:', 'mods', 'burst-content');
        const normalizedModFile = normalizeMockPath(modFile);
        mockConfigurationModFile = modFile;
        mockFiles.add(normalizedModFile);
        mockDirectories.add(normalizeMockPath(modRoot));
        mockReadContents.set(normalizedModFile, `path = "${modRoot.replace(/\\/g, '/')}"`);

        const relativePaths = Array.from({ length: 24 }, (_, index) => `common/file-${index}.txt`);
        for (const relativePath of relativePaths) {
            mockFiles.add(normalizeMockPath(path.join(modRoot, relativePath)));
        }

        await Promise.all(relativePaths.map(relativePath => readFileFromModOrHOI4(relativePath, { hoi4: false })));

        assert.strictEqual(mockReadCounts.get(normalizedModFile), 1);
    });

    it('refreshes selected mod roots after the descriptor changes', async () => {
        const originalNow = Date.now;
        let now = 1_000_000;
        Date.now = () => now;

        try {
            const modFile = path.join('C:', 'mods', 'changing.mod');
            const firstModRoot = path.join('C:', 'mods', 'first-content');
            const secondModRoot = path.join('C:', 'mods', 'second-content');
            const normalizedModFile = normalizeMockPath(modFile);
            mockConfigurationModFile = modFile;
            mockFiles.add(normalizedModFile);
            mockDirectories.add(normalizeMockPath(firstModRoot));
            mockReadContents.set(normalizedModFile, `path = "${firstModRoot.replace(/\\/g, '/')}"`);
            mockFiles.add(normalizeMockPath(path.join(firstModRoot, 'first.txt')));

            await readFileFromModOrHOI4('first.txt', { hoi4: false });

            mockDirectories.add(normalizeMockPath(secondModRoot));
            mockReadContents.set(normalizedModFile, `path = "${secondModRoot.replace(/\\/g, '/')}"`);
            mockModifiedTimes.set(normalizedModFile, 2);
            const secondRelativePaths = Array.from({ length: 24 }, (_, index) => `second-${index}.txt`);
            for (const relativePath of secondRelativePaths) {
                mockFiles.add(normalizeMockPath(path.join(secondModRoot, relativePath)));
            }
            now += 5_001;

            const resolvedFiles = await Promise.all(secondRelativePaths.map(relativePath =>
                readFileFromModOrHOI4(relativePath, { hoi4: false })));

            assert.strictEqual(resolvedFiles[0][1].fsPath, path.join(secondModRoot, secondRelativePaths[0]));
            assert.strictEqual(mockReadCounts.get(normalizedModFile), 2);
        } finally {
            Date.now = originalNow;
        }
    });

    it('refreshes selected roots immediately when the descriptor source generation changes', async () => {
        const modFile = path.join('C:', 'mods', 'generation-changing.mod');
        const firstModRoot = path.join('C:', 'mods', 'generation-first');
        const secondModRoot = path.join('C:', 'mods', 'generation-second');
        const normalizedModFile = normalizeMockPath(modFile);
        mockConfigurationModFile = modFile;
        mockFiles.add(normalizedModFile);
        mockDirectories.add(normalizeMockPath(firstModRoot));
        mockReadContents.set(normalizedModFile, `path = "${firstModRoot.replace(/\\/g, '/')}"`);
        mockFiles.add(normalizeMockPath(path.join(firstModRoot, 'first.txt')));

        await readFileFromModOrHOI4('first.txt', { hoi4: false });

        mockDirectories.add(normalizeMockPath(secondModRoot));
        mockReadContents.set(normalizedModFile, `path = "${secondModRoot.replace(/\\/g, '/')}"`);
        mockFiles.add(normalizeMockPath(path.join(secondModRoot, 'second.txt')));
        refreshSelectedModSource();

        const resolved = await readFileFromModOrHOI4('second.txt', { hoi4: false });
        assert.strictEqual(resolved[1].fsPath, path.join(secondModRoot, 'second.txt'));
        assert.strictEqual(mockReadCounts.get(normalizedModFile), 2);
    });

    it('does not reuse replace_path data after the descriptor generation changes', async () => {
        const modFile = path.join('C:', 'mods', 'replace-changing.mod');
        const modRoot = path.join('C:', 'mods', 'replace-content');
        const relativePath = 'common/base-only.txt';
        const baseFile = path.join('server.hoi4installpath:/', relativePath);
        const normalizedModFile = normalizeMockPath(modFile);
        mockConfigurationModFile = modFile;
        mockFiles.add(normalizedModFile);
        mockDirectories.add(normalizeMockPath(modRoot));
        mockFiles.add(normalizeMockPath(baseFile));
        mockReadContents.set(normalizedModFile, [
            `path = "${modRoot.replace(/\\/g, '/')}"`,
            'replace_path = "common"',
        ].join('\n'));

        await assert.rejects(
            readFileFromModOrHOI4(relativePath),
            /Can't find file/,
        );
        await assert.rejects(
            readFileFromModOrHOI4(relativePath, { priority: 'background' }),
            /Can't find file/,
        );

        mockReadContents.set(normalizedModFile, `path = "${modRoot.replace(/\\/g, '/')}"`);
        refreshSelectedModSource();

        const resolved = await readFileFromModOrHOI4(relativePath);
        assert.strictEqual(resolved[1].fsPath, baseFile);
        const backgroundResolved = await readFileFromModOrHOI4(relativePath, { priority: 'background' });
        assert.strictEqual(backgroundResolved[1].fsPath, baseFile);
    });
});

async function waitForCount(
    counts: Map<string, number>,
    key: string,
    expected: number,
): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((counts.get(key) ?? 0) >= expected) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.fail(`Timed out waiting for ${key} read count ${expected}`);
}

function createReadGate(): { promise: Promise<void>; resolve(): void } {
    let resolve!: () => void;
    const promise = new Promise<void>(resolvePromise => { resolve = resolvePromise; });
    return { promise, resolve };
}

async function waitForReadCondition(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 1000 && !condition(); attempt++) {
        await Promise.resolve();
    }
    assert.strictEqual(condition(), true, 'read scheduler did not reach the expected state');
}

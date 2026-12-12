import * as assert from 'assert';
import Module = require('module');
import { buildSync } from 'esbuild';
import * as vm from 'vm';
import { parseHoi4File } from '../../src/hoiformat/hoiparser';
import { convertNodeToJson } from '../../src/hoiformat/schema';
import { guiFileSchema, GuiFile } from '../../src/hoiformat/gui';
import { StyleTable } from '../../src/util/styletable';
import { waitFor } from '../testUtils';
import type * as IndexServiceModule from '../../src/services/indexService';
import type * as IndexCacheModule from '../../src/services/indexCache';
import * as path from 'node:path';
import type * as IndexSerializationModule from '../../src/services/indexSerialization';

// Keep module mocks local to each test, including lazy imports made during an async load.
async function isolated(mocks: Record<string, unknown>, run: () => Promise<void>): Promise<void> {
    const loader = Module as typeof Module & { _load: (request: string, parent: NodeModule | undefined, main: boolean) => unknown };
    const original = loader._load;
    const cached = { ...require.cache };
    for (const key of Object.keys(require.cache)) { if (/[\\/]out[\\/]src[\\/]/.test(key)) { delete require.cache[key]; } }
    loader._load = function(request, parent, main) {
        const name = request.split(/[\\/]/).pop()!;
        return Object.hasOwn(mocks, name) ? mocks[name] : original.call(this, request, parent, main);
    };
    try { await run(); }
    finally {
        loader._load = original;
        for (const key of Object.keys(require.cache)) { if (!cached[key]) { delete require.cache[key]; } }
        Object.assign(require.cache, cached);
    }
}

class Emitter {
    public event = () => ({ dispose: () => undefined });
    public fire(): void { }
    public dispose(): void { }
}
const vscode = { EventEmitter: Emitter, env: { language: 'en' }, window: { setStatusBarMessage: () => undefined },
    workspace: { getConfiguration: () => ({ featureFlags: [], previewLocalisation: 'English' }) } };
const shared = { vscode, telemetry: { sendEvent: () => undefined }, context: { contextContainer: { current: null } },
    debug: { error: () => undefined, debug: () => undefined } };

describe('imported preview features', () => {
    it('labels calls with their enclosing blocks, weight and combined delay on the final graph', async () => {
        await isolated({ ...shared, imagecache: {}, featureflags: { isLocalisationIndexEnabled: () => false } }, async () => {
            const { getEvents } = require('../../src/previewdef/event/schema') as typeof import('../../src/previewdef/event/schema');
            const { eventsToGraph, buildEventGraphPayload } = require('../../src/previewdef/event/graph') as typeof import('../../src/previewdef/event/graph');
            const events = getEvents(parseHoi4File(`add_namespace = a country_event = { id = a.1
                immediate = { while = { limit = { tag = GER } random = { chance = 15
                    random_list = { chance_var = { country_event = { id = a.2 months = 1 days = 3 hours = 4 } } }
                } } }
            } country_event = { id = a.2 }`), 'events/sample.txt');
            const byId = Object.fromEntries(events.eventItemsByNamespace.a.map(event => [event.id, event]));
            const payload = await buildEventGraphPayload(eventsToGraph(byId, ['a']),
                { events, mainNamespaces: ['a'], gfxFiles: [], localizationDict: {} }, new StyleTable());
            const edges = payload.edges.filter(edge => !edge.structural);
            assert.strictEqual(edges.length, 1);
            const bundle = buildSync({ entryPoints: ['webviewsrc/eventtree.ts'], bundle: true, write: false, format: 'cjs' });
            const module = { exports: {} as typeof import('../../webviewsrc/eventtree') };
            vm.runInNewContext(bundle.outputFiles[0].text, { module, window: { __i18ntable: {}, addEventListener() {} },
                acquireVsCodeApi: () => ({ getState: () => ({}) }), document: { addEventListener() {} } });
            const label = module.exports.chipTextFor(edges[0], true);
            for (const text of ['while', 'random (chance = 15)', 'weight chance_var', '33 day(s)', '4 hour(s)', 'tag = GER']) {
                assert.ok(label.includes(text), label);
            }
        });
    });

    it('binds imported GUI navigation and toggles to the defining window', async () => {
        await isolated({ ...shared, imagecache: {} }, async () => {
            const { renderGuiFile } = require('../../src/previewdef/gui/contentbuilder') as typeof import('../../src/previewdef/gui/contentbuilder');
            const { followsGuiToggle, restoreGuiVisibilities } = require('../../src/previewdef/gui/hierarchy') as typeof import('../../src/previewdef/gui/hierarchy');
            const gui = (children: string) => convertNodeToJson<GuiFile>(parseHoi4File(
                'guiTypes = { windowType = { name = root ' + children + ' } }'), guiFileSchema);
            const imported = gui('windowType = { name = panel windowType = { name = nested } } windowType = { name = panel_extra }');
            const result = { gfxFiles: [], guiFiles: [{ file: 'interface/import.gui', data: imported }, { file: 'main.gui', data: gui('') }] };
            const markup = await renderGuiFile({ file: 'main.gui', load: async () => ({ result }) } as any, { toString: () => 'main.gui' } as any, {} as any);
            assert.match(markup, /data-gui-source="interface\/import\.gui"/);
            const payload = JSON.parse(markup.match(/window\.containerWindowToggles = (.*?);<\/script>/)![1]);
            const [panel, nested, sibling] = payload.containerwindow_root.items;
            for (const item of [panel, nested, sibling]) { assert.ok(markup.includes('id="' + item.target + '"')); }
            const restored = restoreGuiVisibilities([panel, nested, sibling], { toggleContainerWindow_panel: false });
            assert.strictEqual(restored[panel.id], false);
            assert.strictEqual(restored[sibling.id], true);
            assert.ok(followsGuiToggle(nested, panel, false));
            assert.ok(followsGuiToggle(panel, nested, true));
            assert.ok(!followsGuiToggle(sibling, panel, false));
            assert.ok(!followsGuiToggle(panel, sibling, true));
            assert.strictEqual(Object.keys(payload).length, 2);
        });
    });
    it('loads indexed decision sprites, explicit GFX and the vanilla fallback', async () => {
        await isolated({ ...shared,
            fileloader: { listFilesFromModOrHOI4: async () => [] },
            guiwindowindex: { loadContainerWindows: async () => ({ windows: {}, dependencies: [], gfxFiles: [] }) },
            modifiers: { loadModifierDefinitions: async () => ({}) },
            gfxindex: { getGfxContainerFiles: async (names: string[]) => {
                assert.deepStrictEqual(names, ['GFX_decision_mod_icon']);
                return ['interface/custom_pack.gfx'];
            } },
        }, async () => {
            const { DecisionsLoader } = require('../../src/previewdef/decision/loader') as typeof import('../../src/previewdef/decision/loader');
            const { LoaderSession } = require('../../src/util/loader/loader') as typeof import('../../src/util/loader/loader');
            const loader = new DecisionsLoader('common/decisions/test.txt', async () =>
                '#!gfx:interface/manual.gfx\ncat = { choice = { icon = mod_icon } }');
            const loaded = await loader.load(new LoaderSession(true));
            assert.deepStrictEqual(loaded.result.gfxFiles, ['interface/manual.gfx', 'interface/custom_pack.gfx', 'interface/decisions.gfx']);
            for (const file of loaded.result.gfxFiles) { assert.ok(loaded.dependencies.includes(file)); }
        });
    });

    it('uses the vanilla idea placeholder only for an unresolved declared picture', async () => {
        const fallbackReads: string[] = [];
        const image = { width: 20, height: 24, uri: 'custom' };
        await isolated({ ...shared,
            localise: { localise: async (key: string) => ({ key, text: key }) },
            imagecache: {
                getSpriteByGfxName: async (name: string) => name === 'GFX_idea_custom' ? { image } : undefined,
                getImageByPath: async (file: string) => { fallbackReads.push(file); return { ...image, width: 16 }; },
            },
        }, async () => {
            const { getIdeasFromFile } = require('../../src/previewdef/idea/schema') as typeof import('../../src/previewdef/idea/schema');
            const { buildIdeaPreviewPayload } = require('../../src/previewdef/idea/build') as typeof import('../../src/previewdef/idea/build');
            const ideas = getIdeasFromFile(parseHoi4File('ideas = { country = { a = { picture = custom } b = { picture = missing } c = { } } }'), 'ideas.txt');
            const result = await buildIdeaPreviewPayload({ ideas, swaps: [], swapsUnavailable: false, modifierDefinitions: {}, gfxFiles: [] }, new StyleTable());
            assert.deepStrictEqual(result.cards.map(card => card.icon?.width), [20, 16, undefined]);
            assert.deepStrictEqual(fallbackReads, ['gfx/interface/ideas/idea_PLACEHOLDER.dds']);
        });
    });

    it('carries both target conditions from script to cards and filters only matching categories', async () => {
        await isolated({ ...shared, imagecache: {}, localise: { localise: async (key: string) => ({ key, text: key }) },
            featureflags: { isLocalisationIndexEnabled: () => false } }, async () => {
            const { getDecisionsFromFile } = require('../../src/previewdef/decision/schema') as typeof import('../../src/previewdef/decision/schema');
            const { buildDecisionGraphPayload } = require('../../src/previewdef/decision/graph') as typeof import('../../src/previewdef/decision/graph');
            const { getDecisionCategoriesFromFile, categoriesByName } = require('../../src/previewdef/decision/categories') as typeof import('../../src/previewdef/decision/categories');
            const decisions = getDecisionsFromFile(parseHoi4File(
                'gui = { root = { target_root_trigger = { tag = GER } } empty = {} } plain = { target = { target_trigger = { tag = FRA } } }'), 'decisions.txt');
            const categories = categoriesByName(getDecisionCategoriesFromFile(parseHoi4File('gui = { scripted_gui = window }'), 'categories.txt'));
            const payload = await buildDecisionGraphPayload({ decisions, categories, scriptedGuis: {}, guiWindows: {},
                modifierDefinitions: {}, gfxFiles: [] }, new StyleTable());
            assert.ok(payload.toolbarFlags.hasConditions);

            const bundle = buildSync({ entryPoints: ['webviewsrc/decisiontree.ts'], bundle: true,
                write: false, platform: 'browser', format: 'cjs' }).outputFiles[0].text;
            const module = { exports: {} };
            class Element {
                public children: Element[] = [];
                public textContent = '';
                public classList = { add: () => undefined };
                public setAttribute(): void {}
                public appendChild(child: Element): void { this.children.push(child); }
                public text(): string { return [this.textContent, ...this.children.map(child => child.text())].join(' '); }
            }
            vm.runInNewContext(bundle, { module, exports: module.exports, window: Object.assign(new EventTarget(), { __i18ntable: {} }),
                document: { createElement: () => new Element(), createTextNode: (textContent: string) => Object.assign(new Element(), { textContent }) },
                console, acquireVsCodeApi: () => ({ getState: () => ({}) }) });
            const { filteredGraph, buildDecisionCard } = module.exports as typeof import('../../webviewsrc/decisiontree');
            const ids = (filters: Parameters<typeof filteredGraph>[1]) => Array.from(filteredGraph(payload, filters).nodes, n => n.id);
            assert.deepStrictEqual(ids(['conditions']), ['c:gui', 'd:root', 'c:plain', 'd:target']);
            assert.deepStrictEqual(ids(['scriptedgui']), ['c:gui', 'd:root', 'd:empty']);
            assert.deepStrictEqual(ids(['conditions', 'scriptedgui']), ids(['conditions']));
            for (const node of payload.nodes) {
                if (node.kind !== 'decision') { continue; }
                const text = (buildDecisionCard(node) as unknown as Element).text();
                assert.strictEqual(text.includes('Decision-taker condition'), node.decisionId === 'root');
                assert.strictEqual(text.includes('tag = GER'), node.decisionId === 'root');
                assert.strictEqual(text.includes('Target condition'), node.decisionId === 'target');
                assert.strictEqual(text.includes('tag = FRA'), node.decisionId === 'target');
            }
        });
    });

    it('persists warm indexes, separates mod namespaces and rejects stale or damaged snapshots', async () => {
        const files = new Map<string, Uint8Array>();
        let mod = 'one.mod'; let source = 'first'; let dirty = false; let builds = 0; let renames = 0;
        type StorageUri = { path: string; toString(): string; with(change: { path: string }): StorageUri };
        const uri = (value: string): StorageUri => ({ path: value, toString: () => value, with: change => uri(change.path) });
        const storage = uri('/storage');
        const config = () => ({ installPath: '/game', modFile: mod, loadDlcContents: true });
        const vscodeMock = { ...vscode, Uri: { joinPath: (base: StorageUri, ...parts: string[]) => uri(base.path + '/' + parts.join('/')) }, workspace: {
            getConfiguration: config, workspaceFolders: [{ uri: uri('/mod') }], fs: {
                stat: async (file: StorageUri) => { const content = files.get(file.path); if (!content) { throw new Error('missing'); } return { size: content.length }; },
                readFile: async (file: StorageUri) => { const content = files.get(file.path); if (!content) { throw new Error('missing'); } return content; },
                writeFile: async (file: StorageUri, content: Uint8Array) => { files.set(file.path, content); },
                createDirectory: async () => undefined,
                rename: async (from: StorageUri, to: StorageUri) => { files.set(to.path, files.get(from.path)!); files.delete(from.path); renames++; },
                delete: async (file: StorageUri) => { files.delete(file.path); },
            },
        } };
        await isolated({ ...shared, vscode: vscodeMock, context: { contextContainer: { current: { globalStorageUri: storage } } }, fileloader: {
            listFilesFromModOrHOI4: async () => ['a.txt'], getFilePathFromModOrHOI4: async () => uri('/mod/a.txt'),
            expiryToken: async () => source, isHoiFileOpened: () => dirty, readFileFromPath: async () => [Buffer.from(source)],
        } }, async () => {
            const { IndexService } = require('../../src/services/indexService') as typeof IndexServiceModule;
            const { indexCacheUri, indexFingerprint, readIndexCache } = require('../../src/services/indexCache') as typeof IndexCacheModule;
            const { registerIndexSerialization } = require('../../src/services/indexSerialization') as typeof IndexSerializationModule;
            const serialization = registerIndexSerialization(path.resolve(__dirname, '../../..'));
            try {
                const spec = { folder: 'events', extension: '.txt', layer: 'all' as const };
                const committed: string[] = [];
                const create = () => new IndexService({ events: { cache: spec,
                    validateCacheSnapshot: (value: unknown): value is { content: string } =>
                        !!value && typeof value === 'object' && 'content' in value && typeof value.content === 'string',
                    build: async () => { builds++; return { content: source }; }, commit: snapshot => committed.push(snapshot.content),
                    reset: () => undefined, statusMessage: 'Building', telemetryEvent: 'eventTest',
                } });
                await create().ensure('events', { showStatusBar: false });
                await waitFor(() => renames === 1);
                await create().ensure('events', { showStatusBar: false });
                assert.strictEqual(builds, 1);
                assert.deepStrictEqual(committed, ['first', 'first']);
                const firstUri = indexCacheUri('eventTest')!;
                const firstFingerprint = await indexFingerprint(spec, new AbortController().signal);
                mod = 'two.mod'; assert.notStrictEqual(indexCacheUri('eventTest')!.toString(), firstUri.toString()); mod = 'one.mod';
                source = 'changed';
                await create().ensure('events', { showStatusBar: false });
                assert.strictEqual(builds, 2);
                await waitFor(() => renames === 2);
                assert.strictEqual(await readIndexCache(firstUri, firstFingerprint), undefined);
                const fingerprint = await indexFingerprint(spec, new AbortController().signal);
                const damaged = Uint8Array.from(files.get(firstUri.path)!);
                damaged[damaged.length - 1] ^= 1;
                files.set(firstUri.path, damaged);
                assert.strictEqual(await readIndexCache(firstUri, fingerprint), undefined);
                dirty = true;
                const dirtyFingerprint = await indexFingerprint(spec, new AbortController().signal);
                assert.strictEqual(await indexFingerprint(spec, new AbortController().signal), dirtyFingerprint);
                source = 'unsaved edit';
                assert.notStrictEqual(await indexFingerprint(spec, new AbortController().signal), dirtyFingerprint);
                assert.ok([...files.keys()].every(key => !key.endsWith('.tmp')));
            } finally {
                serialization.dispose();
            }
        });
    });

    it('keeps event lookups warm across unrelated edits and ignores empty files when checking mod precedence', async () => {
        let generation = 1;
        let lists = 0;
        const probes: string[] = [];
        const reads: string[] = [];
        const files: Record<string, string> = {
            'events/a.txt': 'add_namespace = chain country_event = { id = chain.1 }',
            'events/b.txt': 'add_namespace = chain country_event = { id = chain.1 }',
            'events/empty.txt': 'add_namespace = unused',
            'events/unique.txt': 'add_namespace = chain news_event = { id = chain.2 }',
        };
        await isolated({ ...shared, fileloader: {
            getFileContentSourceGeneration: () => generation,
            getFilePathFromMod: async (file: string) => { probes.push(file); return file === 'events/b.txt' ? 'mod' : undefined; },
            listFilesFromModOrHOI4: async () => { lists++; return Object.keys(files).map(file => file.slice(7)); },
            hoiFileExpiryToken: async (file: string) => files[file],
            readFileFromModOrHOI4: async (file: string) => { reads.push(file); return [Buffer.from(files[file]), file]; },
        }, modfile: { getSelectedModSourceGeneration: () => 1 } }, async () => {
            const { findEventFiles, invalidateEventIndex } = require('../../src/util/eventIndex') as typeof import('../../src/util/eventIndex');
            assert.deepStrictEqual(await findEventFiles(['chain.1']), ['events/b.txt']);
            assert.deepStrictEqual(probes.sort(), ['events/a.txt', 'events/b.txt']);
            assert.strictEqual(reads.length, 4);
            reads.length = 0;
            generation++;
            assert.deepStrictEqual(await findEventFiles(['chain.1']), ['events/b.txt']);
            assert.strictEqual(lists, 1);
            delete files['events/b.txt'];
            files['events/unique.txt'] = 'add_namespace = chain state_event = { id = chain.3 }';
            invalidateEventIndex();
            assert.deepStrictEqual(await findEventFiles(['chain.1', 'chain.3']), ['events/a.txt', 'events/unique.txt']);
            assert.deepStrictEqual(await findEventFiles(['chain.2']), []);
            assert.strictEqual(lists, 2);
            assert.deepStrictEqual(reads, ['events/unique.txt']);
            assert.strictEqual(probes.length, 2, 'unique IDs do not need mod precedence checks');
        });
    });

    it('discovers cross-file event calls, preserves same-namespace siblings and terminates cycles', async () => {
        const files: Record<string, string> = {
            'events/a.txt': 'add_namespace = chain country_event = { id = chain.1 after = { country_event = { id = chain.2 } } }',
            'events/b.txt': 'add_namespace = chain country_event = { id = chain.2 immediate = { country_event = { id = chain.1 } } } country_event = { id = chain.3 }',
        };
        await isolated({ ...shared, fileloader: {
            getFileContentSourceGeneration: () => 1, getFilePathFromMod: async () => 'mod',
            listFilesFromModOrHOI4: async () => Object.keys(files).map(file => file.slice(7)),
            readFileFromModOrHOI4: async (file: string) => [Buffer.from(files[file]), file],
            hoiFileExpiryToken: async (file: string) => files[file],
        }, modfile: { getSelectedModSourceGeneration: () => 1 }, gfxindex: { getGfxContainerFiles: async () => [] },
        vsccommon: { getLanguageIdInYml: () => 'l_english' } }, async () => {
            const { EventsLoader } = require('../../src/previewdef/event/loader') as typeof import('../../src/previewdef/event/loader');
            const { LoaderSession } = require('../../src/util/loader/loader') as typeof import('../../src/util/loader/loader');
            const { invalidateEventIndex } = require('../../src/util/eventIndex') as typeof import('../../src/util/eventIndex');
            const loader = new EventsLoader('events/a.txt', async () => files['events/a.txt']);
            const first = await loader.load(new LoaderSession(true));
            assert.deepStrictEqual(first.result.events.eventItemsByNamespace.chain.map(event => event.id), ['chain.1', 'chain.2', 'chain.3']);
            assert.ok(first.dependencies.includes('events/b.txt'));
            files['events/c.txt'] = 'add_namespace = chain country_event = { id = chain.4 }';
            files['events/a.txt'] = 'add_namespace = chain country_event = { id = chain.1 option = { country_event = { id = chain.4 } } }';
            invalidateEventIndex();
            const second = await loader.load(new LoaderSession(true));
            assert.deepStrictEqual(second.result.events.eventItemsByNamespace.chain.map(event => event.id), ['chain.1', 'chain.4']);
            assert.ok(!second.dependencies.includes('events/b.txt'));
        });
    });

    it('reuses event files from disk and avoids repeating version lookups during a rebuild', async () => {
        const contents = new Map([
            ['events/nested/a.txt', 'add_namespace = a country_event = { id = a.1 }'],
            ['events/b.txt', 'add_namespace = b country_event = { id = b.2 }'],
        ]);
        const reads: string[] = [];
        const saved = new Map<string, string>();
        const mocks = { ...shared, indexCache: {
            indexCacheUri: () => ({}),
            indexFingerprint: async (_spec: unknown, _signal: AbortSignal,
                onSources?: (sources: IndexCacheModule.IndexSourceFile[]) => void) => {
                const sources = [...contents].map(([file, token]) => ({ file, token }));
                onSources?.(sources);
                return JSON.stringify(sources);
            },
            readIndexCache: async (_uri: unknown, key: string) => saved.has(key) ? JSON.parse(saved.get(key)!) : undefined,
            saveIndexCache: async (_uri: unknown, key: string, data: unknown) => { saved.set(key, JSON.stringify(data)); },
        }, fileloader: {
            // A second listing, expiry check or mod probe for a unique ID would fail this test.
            readFileFromModOrHOI4: async (file: string) => {
                reads.push(file);
                return [Buffer.from(contents.get(file)!), file];
            },
        }, modfile: { getSelectedModSourceGeneration: () => 1 } };
        await isolated(mocks, async () => {
            const api = require('../../src/util/eventIndex') as typeof import('../../src/util/eventIndex');
            assert.deepStrictEqual(await api.findEventFiles(['a.1', 'b.2']), [...contents.keys()]);
            await waitFor(() => saved.size === 1);
        });
        reads.length = 0;
        await isolated(mocks, async () => {
            const api = require('../../src/util/eventIndex') as typeof import('../../src/util/eventIndex');
            assert.deepStrictEqual(await api.findEventFiles(['a.1', 'b.2']), [...contents.keys()]);
            assert.strictEqual(reads.length, 0);
            contents.set('events/b.txt', 'add_namespace = b news_event = { id = b.3 }');
            api.invalidateEventIndex();
            assert.deepStrictEqual(await api.findEventFiles(['b.2']), []);
            assert.deepStrictEqual(await api.findEventFiles(['b.3']), ['events/b.txt']);
            assert.deepStrictEqual(reads, ['events/b.txt']);
            await waitFor(() => saved.size === 2);
        });
    });

    it('resolves declared technology country icons and equipment naming fallbacks', async () => {
        const files: Record<string, string> = {
            'common/country_tags/tags.txt': 'GER = "countries/Germany.txt" FRA = "countries/France.txt"',
            'common/units/equipment/equipment.txt': 'equipments = { tank = { short_name = tank_short } tank_1 = { archetype = tank } }',
            'common/units/equipment/zzz_base.txt': 'equipments = { tank = { short_name = base_short } }',
        };
        await isolated({ ...shared, fileloader: {
            listFilesFromModOrHOI4: async (folder: string) => Object.keys(files).filter(file => file.startsWith(folder + '/')).map(file => file.slice(folder.length + 1)),
            parseAndResolveHoi4FileCached: async (file: string) => parseHoi4File(files[file]),
            getFilePathFromMod: async (file: string) => file.endsWith('equipment.txt') ? 'mod' : undefined,
        }, gfxindex: { getIndexedGfxNames: async () => ['GFX_GER_armor_medium', 'GFX_FRA_unrelated', 'GFX_armor'] } }, async () => {
            const { loadTechnologyPresentation, technologyIconNames } = require('../../src/previewdef/technology/presentation') as typeof import('../../src/previewdef/technology/presentation');
            const technology = { id: 'armor', subTechnologies: [], equipmentIds: ['tank_1'] } as any;
            const dependencies = await loadTechnologyPresentation([{ technologies: [technology] } as any]);
            assert.deepStrictEqual(technology.countryTags, ['GER']);
            assert.deepStrictEqual(technology.nameKeys, { short: ['tank_short'], long: ['tank_1'] });
            assert.strictEqual(dependencies.length, 3);
            assert.deepStrictEqual(technologyIconNames('armor', 'GER'), ['GFX_GER_armor_medium', 'GFX_GER_armor', 'GFX_armor_medium', 'GFX_armor']);
        });
    });

    it('renders focus GUI title styles with escaped names while preserving editing and dynamic icons', async () => {
        const sprites: string[] = [];
        await isolated({ ...shared, imagecache: { getSpriteByGfxName: async (name: string) => { sprites.push(name); return undefined; } },
            featureflags: { isLocalisationIndexEnabled: () => false } }, async () => {
            const { parseFocusTitleStyles, findFocusWindow, renderFocusGui, renderContinuousFocusGui } = require('../../src/previewdef/focustree/presentation') as typeof import('../../src/previewdef/focustree/presentation');
            const { renderFocusCardTemplate } = require('../../src/previewdef/focustree/focusrender') as typeof import('../../src/previewdef/focustree/focusrender');
            const { fillFocusCardTemplate } = require('../../src/previewdef/focustree/cardtemplate') as typeof import('../../src/previewdef/focustree/cardtemplate');
            const gui = convertNodeToJson<GuiFile>(parseHoi4File(`guiTypes = {
                containerWindowType = { name = national_focus_item size = { width = 100 height = 120 }
                    iconType = { name = bg spriteType = old }
                    iconType = { name = symbol position = { x = 50 y = 35 } centerposition = yes }
                    instantTextBoxType = { name = name maxWidth = 100 maxHeight = 25 position = { x = 0 y = 85 } }
                }
                containerWindowType = { name = tree containerWindowType = { name = continuous_focus_window size = { width = 720 height = 300 } } }
            }`), guiFileSchema);
            const windows = gui.guitypes.flatMap(type => type.containerwindowtype);
            const presentation = { item: findFocusWindow(windows, 'national_focus_item'), continuous: findFocusWindow(windows, 'continuous_focus_window'),
                styles: parseFocusTitleStyles(parseHoi4File('style = { name = special unavailable = GFX_special }')) };
            const focus = { id: 'FOCUS<id>', textIcon: 'special', file: 'main.txt', isInCurrentFile: true,
                layout: { editable: true, sourceFile: 'main.txt' }, token: { start: 1, end: 100 } } as any;
            const styles = new StyleTable();
            const body = await renderFocusGui(focus, presentation, styles, [], 96, 130, '<translated>');
            const template = renderFocusCardTemplate(styles, 96, body!);
            const html = fillFocusCardTemplate(template, {
                id: focus.id,
                displayName: '<translated>',
                file: 'main.txt',
                activeFile: 'main.txt',
                editable: true,
                sourceFile: 'main.txt',
                position: { x: 1, y: 2 },
                iconClass: 'st-focus-icon-test',
            });
            assert.ok(sprites.includes('GFX_special'));
            assert.match(template, /\{\{iconClass\}\}/);
            assert.match(html, /data-focus-editable="true"/);
            assert.match(html, /focus-checkbox/);
            assert.match(html, /st-focus-icon-test/);
            assert.match(html, /&lt;translated&gt;/);
            assert.doesNotMatch(html, /<translated>/);
            assert.ok(await renderContinuousFocusGui(presentation, styles, []));
            assert.match(styles.toStyleContent(), /width:720px;height:300px/);
        });
    });

    it('deduplicates GFX texture data and bounds concurrent card rendering', async () => {
        let active = 0; let maximum = 0;
        await isolated({ ...shared, imagecache: { getImageByPath: async () => {
            maximum = Math.max(maximum, ++active);
            await new Promise(resolve => setTimeout(resolve, 1));
            active--;
            return { path: 'shared.dds', uri: 'data:image/png;base64,SHARED_TEXTURE', width: 32, height: 32 };
        } } }, async () => {
            const { renderGfxFile } = require('../../src/previewdef/gfx/contentbuilder') as typeof import('../../src/previewdef/gfx/contentbuilder');
            const text = 'spriteTypes = {' + Array.from({ length: 25 }, (_, i) => `spriteType = { name = GFX_${i} texturefile = "shared.dds" }`).join('\n') + '}';
            const result = await renderGfxFile(text, { toString: () => 'file:///sample.gfx' } as any, {} as any);
            assert.strictEqual(result.html.split('data:image/png;base64,SHARED_TEXTURE').length - 1, 1);
            assert.strictEqual(result.html.split('role="img"').length - 1, 25);
            assert.ok(maximum <= 8 && maximum > 1);
            assert.match(result.html, /id="GFX_24"/);
            assert.match(result.html, /start="\d+"/);
        });
    });
});

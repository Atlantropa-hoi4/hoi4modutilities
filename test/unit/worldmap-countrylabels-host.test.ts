import * as assert from 'assert';
import { initialMapState } from '../../src/previewdef/worldmap/preferences';
import Module = require('module');
import type { WebviewPanel, Uri } from 'vscode';
import { PNG } from 'pngjs';
import type { CountryLabelsData, RequestCountryLabelsMessage, WorldMapData, WorldMapMessage } from '../../src/previewdef/worldmap/definitions';
import type { LoaderSession } from '../../src/util/loader/loader';
import { resolveCountryName } from '../../src/previewdef/worldmap/loader/countrylocalisation';

async function withMocks(mocks: Record<string, unknown>, run: () => Promise<void>): Promise<void> {
    const loader = Module as typeof Module & { _load: (request: string, parent: NodeModule | undefined, main: boolean) => unknown };
    const originalLoad = loader._load;
    const originalCache = { ...require.cache };
    for (const key of Object.keys(require.cache)) {
        if (/[\\/]src[\\/]/.test(key)) { delete require.cache[key]; }
    }
    loader._load = function(request, parent, main) {
        const name = request.split(/[\\/]/).pop()!;
        if (Object.hasOwn(mocks, name)) { return mocks[name]; }
        if (/\.(?:html|css)$/.test(request)) { return ''; }
        if (request === 'vscode') {
            class EventEmitter {
                public event = () => ({ dispose() {} });
                public fire(): void {}
            }
            return { EventEmitter, env: { language: 'en' }, workspace: { getConfiguration: () => ({}) },
                l10n: { t: (text: string) => text } };
        }
        return originalLoad.call(this, request, parent, main);
    };
    try { await run(); }
    finally {
        loader._load = originalLoad;
        for (const key of Object.keys(require.cache)) { if (!originalCache[key]) { delete require.cache[key]; } }
        Object.assign(require.cache, originalCache);
    }
}

interface LabelController {
    loadGeneration: number;
    cachedWorldMap: WorldMapData;
    reloadChangedDependencies(): void;
    sendCountryLabels(message: RequestCountryLabelsMessage): Promise<void>;
}

describe('world map lazy country-label sources', () => {
    it('rejects an old result when a nested history changes before lazy dependencies finish loading', async () => {
        let finish!: (value: { result: CountryLabelsData; dependencies: string[]; warnings: [] }) => void;
        let calls = 0;
        let reloads = 0;
        const posted: WorldMapMessage[] = [];
        const labels: CountryLabelsData = { histories: [], localisations: {}, conditionExprs: [], mapFont: undefined };
        await withMocks({ worldmaploader: { WorldMapLoader: class {
            public onProgress = () => ({ dispose() {} });
            public clearCache(): void {}
            public loadCountryLabels(): Promise<{ result: CountryLabelsData; dependencies: string[]; warnings: [] }> {
                calls++;
                return calls === 1 ? new Promise(resolve => { finish = resolve; }) :
                    Promise.resolve({ result: labels, dependencies: ['history/countries/*'], warnings: [] });
            }
        } } }, async () => {
            const { WorldMap } = require('../../src/previewdef/worldmap/worldmap') as typeof import('../../src/previewdef/worldmap/worldmap');
            const panel = { webview: { postMessage: async (message: WorldMapMessage) => { posted.push(message); return true; } } } as unknown as WebviewPanel;
            const controller = new WorldMap(panel);
            const internals = controller as unknown as LabelController;
            internals.loadGeneration = 1;
            internals.cachedWorldMap = { width: 1, height: 1 } as WorldMapData;
            internals.reloadChangedDependencies = () => { reloads++; };
            const request = internals.sendCountryLabels({ command: 'requestcountrylabels', loadGeneration: 1, requestId: 1 });
            controller.onDocumentChange({ path: '/mod/history/countries/nested/AAA - Country.txt',
                toString: () => 'file:///mod/history/countries/nested/AAA - Country.txt' } as Uri);
            assert.strictEqual(reloads, 1);
            finish({ result: labels, dependencies: ['history/countries/*'], warnings: [] });
            await request;
            assert.strictEqual(posted.length, 0, 'a source revision must reject stale data even before the map reload debounce fires');
            await internals.sendCountryLabels({ command: 'requestcountrylabels', loadGeneration: 1, requestId: 2 });
            assert.strictEqual(calls, 2, 'a cancelled source revision must not poison the next label request');
            assert.strictEqual(posted[0]?.command, 'countrylabels');
            assert.strictEqual(posted[0]?.command === 'countrylabels' && posted[0].requestId, 2);
            controller.onDocumentChange({ path: '/mod/interface/nested/font.gui' } as Uri);
            assert.strictEqual(reloads, 2, 'recursive interface dependencies remain active after loading');
        });
    });

    it('keeps mod history ahead of a differently named base-game history for the same tag', async () => {
        const files: Record<string, string> = {
            'history/countries/AAA - z_mod.txt': 'set_politics = { ruling_party = neutrality }',
            'history/countries/AAA - a_base.txt': 'set_politics = { ruling_party = democratic }',
        };
        await withMocks({ fileloader: {
            listFilesFromModOrHOI4: async () => Object.keys(files).map(file => file.slice('history/countries/'.length)),
            readFileFromModOrHOI4: async (file: string) => [Buffer.from(files[file])],
        }, localisationIndex: { createLocalisedTextQuickIfReadyResolver: () =>
            (key: string) => ({ AAA_neutrality: 'Mod name', AAA_democratic: 'Base name' } as Record<string, string>)[key] },
        mapfont: { loadMapFont: async () => ({ result: undefined, dependencies: [], warnings: [] }) } }, async () => {
            const { loadCountryLabelsData } = require('../../src/previewdef/worldmap/loader/countrylabels') as typeof import('../../src/previewdef/worldmap/loader/countrylabels');
            const country = { tag: 'AAA', localisedName: undefined, color: 0, file: 'common/countries/AAA.txt' };
            const result = await loadCountryLabelsData([country], [], { throwIfCancelled() {} } as unknown as LoaderSession);
            assert.strictEqual(resolveCountryName(country, result.result, []), 'Mod name');
        });
    });

    it('loads nested histories in file order and resolves shared labels once per batch', async () => {
        const files: Record<string, string> = {
            'history/countries/sub/AAA - first.txt': 'set_cosmetic_tag = SHARED',
            'history/countries/AAA - fallback.txt': 'set_cosmetic_tag = OTHER',
            'history/countries/BBB.txt': 'set_cosmetic_tag = SHARED',
            'history/countries/DDD.txt': 'set_autonomy = { target = CCC autonomous_state = autonomy_dominion }',
        };
        const translations: Record<string, string> = { SHARED: 'Shared name', CCC_DDD_autonomy_dominion: 'Dominion' };
        let batches = 0;
        const seen: string[] = [];
        await withMocks({
            fileloader: {
                listFilesFromModOrHOI4: async (folder: string, options: { recursively: boolean }) => {
                    assert.strictEqual(options.recursively, true);
                    return Object.keys(files).map(file => file.slice(folder.length + 1));
                },
                readFileFromModOrHOI4: async (file: string) => {
                    if (file.includes('/sub/')) { await new Promise(resolve => setImmediate(resolve)); }
                    return [Buffer.from(files[file])];
                },
            },
            localisationIndex: { createLocalisedTextQuickIfReadyResolver: () => {
                batches++;
                return (key: string) => { seen.push(key); return translations[key]; };
            } },
            mapfont: { loadMapFont: async () => ({ dependencies: [], warnings: [] }) },
        }, async () => {
            const { loadCountryLabelsData } = require('../../src/previewdef/worldmap/loader/countrylabels') as typeof import('../../src/previewdef/worldmap/loader/countrylabels');
            const countries = ['AAA', 'BBB', 'CCC'].map(tag => ({ tag, localisedName: undefined, color: 0, file: tag + '.txt' }));
            const { result } = await loadCountryLabelsData(countries, [], { throwIfCancelled() {} } as unknown as LoaderSession);
            assert.deepStrictEqual(countries.map(country => resolveCountryName(country, result, [])), ['Shared name', 'Shared name', 'Dominion']);
            assert.strictEqual(batches, 1);
            assert.strictEqual(new Set(seen).size, seen.length);
            assert.ok(!seen.includes('OTHER'));
        });
    });

    it('uses one language configuration for all provinces and retains source line numbers', async () => {
        const text = ['1;1;2;3;land;true;forest;5', '', 'skipped', '9,3,2,1,sea,false,ocean,0'].join('\r\n');
        let batches = 0;
        await withMocks({
            fileloader: { readFileFromModOrHOI4: async () => [Buffer.from(text)] },
            localisationIndex: { createLocalisedTextQuickIfReadyResolver: () => {
                batches++;
                return (key: string) => 'translated ' + key;
            } },
            i18n: { localize: (_key: string, message: string) => message },
        }, async () => {
            const { DefinitionsLoader } = require('../../src/previewdef/worldmap/loader/provincedefinitions') as typeof import('../../src/previewdef/worldmap/loader/provincedefinitions');
            class TestDefinitionsLoader extends DefinitionsLoader {
                public read() { return this.loadFromFile(); }
            }
            const { result } = await new TestDefinitionsLoader('map/definition.csv').read();
            assert.strictEqual(batches, 1);
            assert.deepStrictEqual(result.map(p => [p.lineNumber, p.id, p.color, p.coastal, p.localisedName]), [
                [0, 1, 0x010203, true, 'translated VICTORY_POINTS_1'],
                [3, 9, 0x030201, false, 'translated VICTORY_POINTS_9'],
            ]);
        });
    });

    it('keeps a mod font and its override ahead of lower-priority definition files', async () => {
        const files: Record<string, string> = {
            'interface/a_mod.gfx': 'bitmapfonts = { bitmapfont = { name = tahoma_60 path = "gfx/fonts/mod_base" } bitmapfont_override = { name = tahoma_60 path = "gfx/fonts/mod_override" } }',
            'interface/z_dependency.gfx': 'bitmapfonts = { bitmapfont = { name = tahoma_60 path = "gfx/fonts/dependency" } }',
            'gfx/fonts/mod_override.fnt': 'common lineHeight=1\nchar id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1',
        };
        const reads: string[] = [];
        const image = PNG.sync.write(new PNG({ width: 1, height: 1 }));
        await withMocks({ fileloader: {
            listFilesFromModOrHOI4: async () => ['a_mod.gfx', 'z_dependency.gfx'],
            readFileFromModOrHOI4: async (file: string) => {
                reads.push(file);
                if (!files[file]) { throw new Error('Unexpected font source ' + file); }
                return [Buffer.from(files[file])];
            },
        }, imagecache: { getImageByPath: async (file: string) => {
            assert.strictEqual(file, 'gfx/fonts/mod_override.dds');
            return { pngBuffer: image };
        } } }, async () => {
            const { loadMapFont } = require('../../src/previewdef/worldmap/loader/mapfont') as typeof import('../../src/previewdef/worldmap/loader/mapfont');
            const result = await loadMapFont(['A'], { throwIfCancelled() {} } as unknown as LoaderSession);
            assert.ok(result.result?.glyphs[65]);
            assert.ok(reads.includes('gfx/fonts/mod_override.fnt'));
            assert.ok(!reads.includes('interface/z_dependency.gfx'));
        });
    });
});

describe('world map preferences', () => {
    it('persists only workspace display preferences and restores them only for a fresh panel', async () => {
        await withMocks({ i18n: { localizeText: (text: string) => text, i18nTableAsScript: () => '' } }, async () => {
            const { WorldMap } = require('../../src/previewdef/worldmap/worldmap') as typeof import('../../src/previewdef/worldmap/worldmap');
            const store = new Map<string, unknown>();
            const settings = { viewMode: 'state', colorSet: 'owner', display: [], warningFilter: ['province'], selectedConditions: ['tag'] };
            const fullState = { ...settings, selectedProvinceId: 7, viewPoint: { x: 8, y: 9, scale: 2 } };
            const workspaceState = { get: (key: string) => store.get(key), update: (key: string, value: unknown) => store.set(key, value) };
            const first = Object.assign(Object.create(WorldMap.prototype), { workspaceState });
            await first.onMessage({ command: 'savepreferences', preferences: fullState });
            assert.deepStrictEqual([...store.values()], [settings]);
            const next = Object.assign(Object.create(WorldMap.prototype), { workspaceState });
            const html = next.renderWorldMap({});
            const defaults = JSON.parse(html.match(/window\.worldMapPreferences = (.*?);<\/script>/)[1]);
            assert.deepStrictEqual(initialMapState(undefined, defaults), settings);
            assert.deepStrictEqual(initialMapState({ viewMode: 'province', selectedProvinceId: 2 }, defaults), { viewMode: 'province', selectedProvinceId: 2 });
        });
    });
});

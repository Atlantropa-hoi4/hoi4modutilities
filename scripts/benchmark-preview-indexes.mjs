#!/usr/bin/env node
// Run after npm run compile-tests. These synthetic inputs do not require a game installation.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { createConcurrencyLimiter } = require('../out/src/util/common');
const { parseHoi4File } = require('../out/src/hoiformat/hoiparser');
const { extractEventIds, getEvents } = require('../out/src/previewdef/event/schema');
const { parseLocalisationFileContent } = require('../out/src/util/localisationparser');
const { resolveTranslation, WorkspaceLocalisationIndex } = require('../out/src/util/localisationIndexState');
const { ScriptIndexState } = require('../out/src/util/scriptIndexState');
const { PreviewDependencyTracker } = require('../out/src/previewdef/previewdependencytracker');
const { resolveFocusIconGfxAssets } = require('../out/src/previewdef/focustree/focusicongfx');
const { createCountryNameResolver } = require('../out/src/previewdef/worldmap/loader/countrylocalisation');
const { getPerfSnapshot, incrementPerfCounter, measureAsync, resetPerfMetrics } = require('../out/src/util/perf');

const results = [];
async function benchmark(label, run, samples = 15) {
    const times = [];
    for (let i = 0; i < samples + 3; i++) {
        await measureAsync(label, { iteration: i }, async () => {
            const start = performance.now();
            await run(i);
            if (i >= 3) { times.push(performance.now() - start); }
        });
    }
    times.sort((left, right) => left - right);
    const quantile = p => Number(times[Math.ceil(p * samples) - 1].toFixed(3));
    results.push({ label, samples, medianMs: quantile(0.5), p90Ms: quantile(0.9) });
}

const translations = (file, version) => ({
    l_english: Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`KEY_${file}_${i}`, `word_${i}_${version}`])),
});
const files = Object.fromEntries(
    Array.from({ length: 400 }, (_, file) => ['f' + file, translations(file, 0)]),
);
const buffers = Object.entries(files).map(([file, data]) => [file, Buffer.from(
    'l_english:\n' + Object.entries(data.l_english).map(([key, text]) => ` ${key}:0 "${text}"\n`).join(''),
)]);
await benchmark('localisation.parse+size+merge.100000', () => {
    let size = 0;
    const parsed = Object.fromEntries(buffers.map(([file, buffer]) => {
        size += buffer.length;
        return [file, parseLocalisationFileContent(buffer.toString())];
    }));
    const index = new WorkspaceLocalisationIndex(parsed).index;
    assert.ok(size > 0);
    assert.equal(index.l_english.KEY_175_0, 'word_0_0');
});
const state = new WorkspaceLocalisationIndex(files);
await benchmark('localisation.replace.250-of-100000', i => {
    state.replace('f175', translations(175, i));
    assert.equal(state.index.l_english.KEY_175_0, 'word_0_' + i);
    assert.equal(state.index.l_english.KEY_3_7, 'word_7_0');
});

const rows = Array.from({ length: 400 }, (_, f) => ({
    file: `common/national_focus/file${f}.txt`,
    entries: Array.from({ length: 250 }, (_, i) => `NAME_${f}_${i}`),
}));
const focus = new ScriptIndexState('first', rows);
await benchmark('focus.no-id-change.250-of-100000', () => {
    focus.replace(rows[179].file, [...rows[179].entries]);
    assert.equal(focus.get('NAME_179_120'), rows[179].file);
});

const tracker = new PreviewDependencyTracker();
const view = {};
const other = {};
const dependencies = Array.from({ length: 1500 }, (_, i) => `gfx/own/icon${i}.dds`);
tracker.add(view, dependencies);
tracker.add(other, Array.from({ length: 15000 }, (_, i) => `gfx/other/icon${i}.dds`));
await benchmark('preview.replace.1500-of-16500', i => {
    dependencies[0] = `gfx/own/changed${i}.dds`;
    tracker.remove(view);
    tracker.add(view, dependencies);
    assert.equal(tracker.getAffected('file:///workspace/' + dependencies[0])[0], view);
});

tracker.add(other, Array.from({ length: 500 }, (_, i) => `gfx/group${i}/*`));
await benchmark('preview.match.100-events-500-patterns', () => {
    for (let i = 0; i < 100; i++) {
        assert.equal(tracker.getAffected(`file:///workspace/gfx/group${i}/x.dds`)[0], other);
    }
});

const events = 'add_namespace = sample\n' + Array.from({ length: 1000 }, (_, i) => `
    country_event = {
        id = sample.${i}
        trigger = { tag = ABC }
        immediate = { if = { limit = { tag = ABC } country_event = sample.${i + 1} } }
        option = { name = sample.${i}.a ai_chance = { factor = 1 } add_stability = 0.1 }
    }`).join('\n');
const previewIds = () => Object.values(getEvents(parseHoi4File(events), 'events/sample.txt').eventItemsByNamespace)
    .flat().map(event => event.id);
const indexIds = () => extractEventIds(parseHoi4File(events, '', { keepTokens: false }));
assert.deepEqual(indexIds(), previewIds());
await benchmark('event.full-preview.1000', () => assert.equal(previewIds().length, 1000));
await benchmark('event.index-only.1000', () => assert.equal(indexIds().length, 1000));

const countries = Array.from({ length: 800 }, (_, i) => ({ tag: 'C' + i }));
const labels = {
    histories: countries.map(({ tag }, i) => ({
        tag, rulingParty: [], cosmeticTag: [],
        autonomies: [{ value: { target: countries[(i + 1) % countries.length].tag, autonomousState: 'subject' }, condition: true }],
    })),
    localisations: Object.fromEntries(countries.map(({ tag }, i) =>
        [`${countries[(i + 1) % countries.length].tag}_${tag}_subject`, 'Subject of ' + tag])),
};
await benchmark('worldmap.country-names.800', () => {
    const resolveName = createCountryNameResolver(labels, []);
    const names = countries.map(resolveName);
    assert.equal(names[0], 'Subject of C799');
    assert.equal(names[1], 'Subject of C0');
});

const keys = Array.from({ length: 16000 }, (_, i) => 'VICTORY_POINTS_' + i);
const languages = ['l_spanish', 'l_russian', 'l_braz_por', 'l_korean', 'l_english', 'l_french', 'l_simp_chinese', 'l_japanese'];
const localisations = Object.fromEntries(languages.map((lang, i) =>
    [lang, Object.fromEntries(keys.filter((_, n) => n % 27 === i).map(key => [key, lang + key]))]));
const globalText = { l_english: Object.fromEntries(keys.filter((_, n) => n % 13 === 0).map(key => [key, 'global' + key])) };
await benchmark('worldmap.translations.16000', () => {
    const values = keys.map(key => resolveTranslation(key, 'l_english', globalText, localisations));
    assert.equal(values[0], 'global' + keys[0]);
    assert.equal(values[3], 'l_korean' + keys[3]);
    assert.equal(values[9], keys[9]);
});

const names = Array.from({ length: 32 }, (_, i) => 'GFX_' + i);
const sprites = Object.fromEntries(names.map(name => [name, 'a/' + name + '.dds']));
await benchmark('focus.expiry.32-simulated-reads', async () => {
    const assets = await resolveFocusIconGfxAssets(names, {
        resolveIndexedFiles: async batch => new Map(batch.map(name => [name, 'shared.gfx'])),
        readSpriteTextureFiles: async () => sprites,
        readTextureExpiryToken: async () => {
            await new Promise(resolve => setTimeout(resolve, 1));
            return 'now';
        },
    });
    assert.equal(assets.textureFiles.length, names.length);
}, 9);

await benchmark('work-queue.30000', async () => {
    const run = createConcurrencyLimiter(8);
    let count = 0;
    await Promise.all(Array.from({ length: 30000 }, (_, i) => run(async () => {
        if (count++ !== i) { throw new Error('Unexpected queue order'); }
    })));
    assert.equal(count, 30000);
}, 9);

resetPerfMetrics();
for (let i = 0; i < 50000; i++) {
    incrementPerfCounter('fileloader.read.inflightHit', { path: `interface/file${i}.gfx` });
}
console.log(JSON.stringify({ node: process.version, results, retainedCounters: getPerfSnapshot().counters.length }, null, 2));

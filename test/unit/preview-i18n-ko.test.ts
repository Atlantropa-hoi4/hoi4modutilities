import * as assert from 'assert';
import en from '../../i18n/en';
import ko from '../../i18n/ko';

const previewPrefixes = ['decisiontree.', 'eventtree.', 'ideapreview.'];

describe('Korean preview localisation', () => {
    it('ships each inlay diagnostic and the MIO lock label in all four languages', () => {
        const messages = Object.keys(en).filter(key => key.startsWith('focustree.inlay.') || key === 'miopreview.traitlocked');
        assert.ok(messages.length >= 10);
        for (const suffix of ['', '.ko', '.ru', '.zh-cn']) {
            const bundle = require(process.cwd() + '/l10n/bundle.l10n' + suffix + '.json');
            const table = require('../../i18n/' + (suffix.slice(1) || 'en')).default;
            for (const key of messages) {
                assert.ok(table[key], key);
                assert.strictEqual(bundle[english[key]], table[key]);
                assert.deepStrictEqual((table[key].match(/\{\d+\}/g) ?? []).sort(), (english[key].match(/\{\d+\}/g) ?? []).sort());
            }
        }
    });
    const english = en as Record<string, string>;
    const korean = ko as Record<string, string | undefined>;
    const keys = Object.keys(english).filter(key => previewPrefixes.some(prefix => key.startsWith(prefix)));

    it('covers every idea, decision, and event preview string', () => {
        const missing = keys.filter(key => korean[key] === undefined);
        assert.deepStrictEqual(missing, []);
    });

    it('ships both target condition labels in all runtime bundles', () => {
        for (const suffix of ['', '.ko', '.ru', '.zh-cn']) {
            const bundle = require(process.cwd() + '/l10n/bundle.l10n' + suffix + '.json');
            const table = require('../../i18n/' + (suffix.slice(1) || 'en')).default;
            for (const key of ['decisiontree.targettrigger', 'decisiontree.targetroottrigger']) {
                assert.ok(table[key]);
                assert.strictEqual(bundle[english[key]], table[key]);
            }
        }
    });

    it('preserves every interpolation placeholder', () => {
        for (const key of keys) {
            const expected = english[key].match(/\{\d+\}/g) ?? [];
            const actual = korean[key]?.match(/\{\d+\}/g) ?? [];
            assert.deepStrictEqual(actual.sort(), expected.sort(), key);
        }
    });
});

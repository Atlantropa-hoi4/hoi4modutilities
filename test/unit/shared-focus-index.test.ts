import * as assert from 'assert';
import { findIndexedFile, ScriptIndexState } from '../../src/util/scriptIndexState';

describe('shared focus and sprite indexes', () => {
    it('retains the original name order when edits do not change IDs', () => {
        const index = new ScriptIndexState('first', [
            { file: 'a.txt', entries: ['A', 'B'] },
            { file: 'b.txt', entries: ['C'] },
        ]);
        index.replace('a.txt', ['A', 'B']);
        assert.deepStrictEqual([...index.names()], ['A', 'B', 'C']);
    });

    it('replaces previous entries without leaving stale or repeated reverse mappings', () => {
        const index = new ScriptIndexState('first');
        index.replace('a.txt', ['FOCUS_A', 'FOCUS_B', 'FOCUS_A']);
        assert.strictEqual(index.get('FOCUS_A'), 'a.txt');
        assert.strictEqual(index.get('FOCUS_B'), 'a.txt');
        index.replace('a.txt', ['FOCUS_B', 'FOCUS_C']);
        assert.strictEqual(index.get('FOCUS_A'), undefined);
        assert.deepStrictEqual([...index.names()], ['FOCUS_B', 'FOCUS_C']);
    });

    for (const precedence of ['first', 'last'] as const) {
        it(`keeps the ${precedence} definition stable through edits, deletion and recreation`, () => {
            const index = new ScriptIndexState(precedence, [
                { file: 'a', entries: ['shared'] },
                { file: 'b', entries: ['shared'] },
                { file: 'c', entries: ['shared'] },
            ]);
            const preferred = precedence === 'first' ? 'a' : 'c';
            const other = precedence === 'first' ? 'c' : 'a';
            assert.strictEqual(index.get('shared'), preferred);
            index.replace(other, ['shared', 'added']);
            index.replace(preferred, ['shared', 'new']);
            assert.strictEqual(index.get('shared'), preferred);
            index.replace(preferred, []);
            assert.strictEqual(index.get('shared'), 'b');
            assert.strictEqual(index.get('new'), undefined);
            index.replace(preferred, ['shared']);
            assert.strictEqual(index.get('shared'), preferred);
            assert.strictEqual(index.get('added'), other);
        });
    }

    it('accepts script names that also exist on Object.prototype', () => {
        const index = new ScriptIndexState('last');
        assert.strictEqual(index.get('constructor'), undefined);
        index.replace('a.gfx', ['__proto__', 'constructor', 'toString']);
        assert.strictEqual(index.get('__proto__'), 'a.gfx');
        assert.strictEqual(index.get('constructor'), 'a.gfx');
        index.replace('a.gfx', []);
        assert.deepStrictEqual([...index.names()], []);
    });

    it('resolves workspace, DLC, and base-game indexes in layer order', () => {
        const workspace = new ScriptIndexState('first');
        const dlc = new ScriptIndexState('first');
        const base = new ScriptIndexState('first');
        base.replace('base.txt', ['BASE_ONLY', 'SHARED']);
        dlc.replace('dlc.txt', ['DLC_ONLY', 'SHARED']);
        workspace.replace('mod.txt', ['SHARED']);
        assert.strictEqual(findIndexedFile('SHARED', workspace, dlc, base), 'mod.txt');
        assert.strictEqual(findIndexedFile('DLC_ONLY', workspace, dlc, base), 'dlc.txt');
        assert.strictEqual(findIndexedFile('BASE_ONLY', workspace, dlc, base), 'base.txt');
        assert.strictEqual(findIndexedFile('SHARED', undefined, dlc, base), undefined);
    });
});

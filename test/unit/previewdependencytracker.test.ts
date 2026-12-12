import * as assert from 'assert';
import { DependencyPaths, PreviewDependencyTracker } from '../../src/previewdef/previewdependencytracker';

describe('preview dependency tracker', () => {
    it('keeps shared paths subscribed when one preview replaces its dependency list', () => {
        const tracker = new PreviewDependencyTracker();
        const a = createPreview('a');
        const b = createPreview('b');
        tracker.add(a, ['gfx/icon a.dds', 'gfx/*']);
        tracker.add(b, ['GFX\\icon a.dds']);
        tracker.add(b, ['gfx/icon b.dds']);
        assert.deepStrictEqual(tracker.getAffected('file:///mod/gfx/icon a.dds'), [a, b]);
        tracker.remove(a);
        tracker.add(a, ['other/icon a.dds']);
        assert.deepStrictEqual(tracker.getAffected('file:///mod/gfx/icon a.dds'), [b]);
        assert.deepStrictEqual(tracker.getAffected('file:///mod/gfx/icon b.dds'), [b]);
        assert.deepStrictEqual(tracker.getAffected('file:///mod/notgfx/icon b.dds'), []);
    });

    it('matches single segments and recursive folders only at directory boundaries', () => {
        const paths = new DependencyPaths(['history/countries/**/*', 'gfx/*/test.dds', 'localisation/*']);
        paths.add(['HISTORY\\countries\\**\\*']);
        assert.strictEqual(paths.size, 3);
        assert.ok(paths.matches('/workspace/history/countries/country.txt'));
        assert.ok(paths.matches('C:\\workspace\\History\\Countries\\one\\two\\country.txt'));
        assert.ok(!paths.matches('file:///workspace/not_history/countries/country.txt'));
        assert.ok(!paths.matches('file:///workspace/history/countries2/country.txt'));
        assert.ok(paths.matches('file:///workspace/gfx/sub/TEST.dds'));
        assert.ok(!paths.matches('file:///workspace/gfx/sub/dir/test.dds'));
        assert.ok(!paths.matches('file:///workspace/localisation/lang/key.yml'));
    });

    it('matches indexed dependencies while preserving wildcard fallback and removal', () => {
        const tracker = new PreviewDependencyTracker();
        const iconPreview = createPreview('icon');
        const sameNamePreview = createPreview('same-name');
        const wildcardPreview = createPreview('wildcard');

        tracker.add(iconPreview, ['gfx\\interface\\goals\\icon.dds']);
        tracker.add(sameNamePreview, ['gfx/interface/other/icon.dds']);
        tracker.add(wildcardPreview, ['common/national_focus/*']);

        assert.deepStrictEqual(
            tracker.getAffected('file:///workspace/gfx/interface/goals/icon.dds'),
            [iconPreview],
        );
        assert.deepStrictEqual(
            tracker.getAffected('file:///workspace/common/national_focus/tree.txt'),
            [wildcardPreview],
        );
        assert.deepStrictEqual(
            tracker.getAffected('file:///workspace/gfx/interface/goals/missing.dds'),
            [],
        );

        tracker.remove(iconPreview);

        assert.deepStrictEqual(
            tracker.getAffected('file:///workspace/gfx/interface/goals/icon.dds'),
            [],
        );
    });
});

function createPreview(name: string) {
    return { name } as any;
}

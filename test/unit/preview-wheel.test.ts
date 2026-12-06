import * as assert from 'assert';
import { buildSync } from 'esbuild';
import * as vm from 'node:vm';
import { shouldZoomWheel } from '../../src/util/previewwheel';

describe('preview wheel input', () => {
    const trackpad = { ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: 7.25 };
    it('lets an overflowing ancestor consume unmodified wheel input while keeping canvas and modifier zoom', () => {
        class Element {
            public parentElement?: Element;
            public scrollHeight = 100;
            public clientHeight = 20;
            public overflowY = 'auto';
        }
        const body = new Element();
        const panel = new Element();
        panel.parentElement = body;
        const icon = new Element();
        icon.parentElement = panel;
        icon.overflowY = 'visible';
        const bundle = buildSync({ entryPoints: ['webviewsrc/util/zoomcontrols.ts'], bundle: true, write: false, format: 'cjs' });
        const module = { exports: {} as { shouldZoomAtPointer(event: object, mode: string): boolean } };
        vm.runInNewContext(bundle.outputFiles[0].text, { module, window: { __i18ntable: {} }, Element,
            document: { body }, getComputedStyle: (element: Element) => element });
        const zoom = module.exports.shouldZoomAtPointer;
        const wheel = { ...trackpad, target: icon, wheelDeltaY: 120 };
        assert.strictEqual(zoom(wheel, 'zoom'), false);
        assert.strictEqual(zoom({ ...wheel, ctrlKey: true }, 'scroll'), true);
        panel.clientHeight = panel.scrollHeight;
        assert.strictEqual(zoom(wheel, 'auto'), true);
        assert.strictEqual(zoom({ ...trackpad, target: body }, 'auto'), false);
    });
    it('pans smooth vertical and horizontal trackpad input', () => {
        assert.strictEqual(shouldZoomWheel(trackpad, 'auto'), false);
        assert.strictEqual(shouldZoomWheel({ ...trackpad, deltaX: 10, wheelDeltaY: 120 }, 'auto'), false);
    });
    it('zooms discrete mouse wheels and line-mode wheels', () => {
        assert.strictEqual(shouldZoomWheel({ ...trackpad, wheelDeltaY: 120 }, 'auto'), true);
        assert.strictEqual(shouldZoomWheel({ ...trackpad, deltaMode: 1 }, 'auto'), true);
    });
    it('honors explicit wheel preferences and pinch/Ctrl/Cmd overrides', () => {
        assert.strictEqual(shouldZoomWheel(trackpad, 'zoom'), true);
        assert.strictEqual(shouldZoomWheel({ ...trackpad, wheelDeltaY: 120 }, 'scroll'), false);
        assert.strictEqual(shouldZoomWheel({ ...trackpad, ctrlKey: true }, 'scroll'), true);
        assert.strictEqual(shouldZoomWheel({ ...trackpad, metaKey: true }, 'auto'), true);
    });
});

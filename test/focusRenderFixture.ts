import Module = require('module');
import { Sprite, type Image } from '../src/util/image/sprite';

const nodeModule = Module as typeof Module & { _load: (request: string, parent: NodeModule | undefined, isMain: boolean) => unknown };

export function createSprite(
    name: string,
    image: { width: number; height: number; uri: string },
    noOfFrames = 1,
): Sprite {
    return new Sprite(name, image as unknown as Image, noOfFrames);
}

/** Give each rendering suite its own sprites, translations and module bindings. */
export function createFocusRenderFixture() {
    let originalLoad = nodeModule._load;
    const state = { localisationIndexEnabled: false, defaultFocusIconAvailable: true };
    const resolvedFileCalls: Array<{ name: string; gfxFiles: string[] }> = [];
    const broadScanCalls: string[] = [];
    const localisationCalls: string[] = [];
    const spritesByName = new Map<string, Sprite>();

    function mockLoad(this: unknown, request: string, parent: NodeModule | undefined, isMain: boolean) {
        if (request === 'vscode') {
            return {
                env: { language: 'en' },
                workspace: {
                    getConfiguration: () => ({
                        featureFlags: [],
                        previewLocalisation: 'English',
                    }),
                },
                Uri: {
                    joinPath: () => ({ toString: () => 'mock-uri' }),
                },
            };
        }

        if ((request.endsWith('/util/featureflags') || request === '../../util/featureflags')
            && parent?.filename?.includes('focustree') && !/previewsession(?:\.test)?\.js$/.test(parent.filename)) {
            return {
                isUseConditionInFocusEnabled: () => false,
                isLocalisationIndexEnabled: () => state.localisationIndexEnabled,
                featureFlagsAsScript: () => ({ content: '' }),
            };
        }

        if ((request.endsWith('/util/localisationIndex') || request === '../../util/localisationIndex')
            && parent?.filename?.includes('focustree') && !/previewsession(?:\.test)?\.js$/.test(parent.filename)) {
            const resolveText = (key: string) => {
                localisationCalls.push(key);
                return key === 'FOCUS_A'
                    ? 'Localized focus A'
                    : key === 'FOCUS_FILTER_ARMY_BONUS'
                        ? 'Army bonus'
                    : key === 'FOCUS_DYNAMIC'
                        ? 'Dynamic $COUNTRY$ [Root.GetName]'
                        : undefined;
            };
            return {
                getLocalisedTextQuick: async (key: string) => resolveText(key),
                getLocalisedTextQuickIfReady: resolveText,
                isLocalisationIndexReady: () => state.localisationIndexEnabled,
                createLocalisedTextQuickIfReadyResolver: () => state.localisationIndexEnabled
                    ? resolveText
                    : (key: string) => key,
            };
        }

        if ((request.endsWith('/util/i18n') || request === '../../util/i18n')
            && parent?.filename?.includes('contentbuilder')) {
            return {
                localize: (_key: string, fallback: string) => fallback,
                i18nTableAsScript: () => ({ content: '' }),
            };
        }

        if ((request.endsWith('/util/image/imagecache') || request === '../../util/image/imagecache')
            && parent?.filename?.includes('contentbuilder')) {
            return {
                getSpriteByGfxNameFromResolvedFiles: async (name: string, gfxFiles: string[]) => {
                    resolvedFileCalls.push({ name, gfxFiles });
                    return spritesByName.get(name);
                },
                getSpriteByGfxName: async (name: string) => {
                    broadScanCalls.push(name);
                    return undefined;
                },
                getImageByPath: async () => state.defaultFocusIconAvailable ? { width: 64, height: 64, uri: 'default-icon.png' } : undefined,
            };
        }

        return originalLoad.call(this, request, parent, isMain);
    }

    function setup(): void {
        originalLoad = nodeModule._load;
        nodeModule._load = mockLoad;
        resolvedFileCalls.length = 0;
        broadScanCalls.length = 0;
        localisationCalls.length = 0;
        state.localisationIndexEnabled = false;
        state.defaultFocusIconAvailable = true;
        spritesByName.clear();
        spritesByName.set('GFX_FOCUS_A', createSprite('GFX_FOCUS_A', { width: 64, height: 64, uri: 'test-icon.png' }));
        spritesByName.set('GFX_FOCUS_B', createSprite('GFX_FOCUS_B', { width: 64, height: 64, uri: 'second-icon.png' }));
        spritesByName.set('GFX_INLAY', createSprite('GFX_INLAY', { width: 48, height: 48, uri: 'inlay-icon.png' }));
    }

    function teardown(): void {
        nodeModule._load = originalLoad;
    }

    // Both the loader and the patch planner import the builder. Bind the mocks independently
    // of collection order and restore the previous modules before collecting other suites.
    const cache = { ...require.cache };
    const builder = require.resolve('../src/previewdef/focustree/contentbuilder');
    const patch = require.resolve('../src/previewdef/focustree/renderpayloadpatch');
    delete require.cache[builder];
    delete require.cache[patch];
    nodeModule._load = mockLoad;
    try {
        return {
            contentbuilder: require(builder) as typeof import('../src/previewdef/focustree/contentbuilder'),
            renderPatch: require(patch) as typeof import('../src/previewdef/focustree/renderpayloadpatch'),
            schema: require('../src/previewdef/focustree/schema') as typeof import('../src/previewdef/focustree/schema'),
            parser: require('../src/hoiformat/hoiparser') as typeof import('../src/hoiformat/hoiparser'),
            assets: require('../src/previewdef/focustree/focusicongfx') as typeof import('../src/previewdef/focustree/focusicongfx'),
            setup, teardown, state, resolvedFileCalls, broadScanCalls, localisationCalls, spritesByName,
        };
    } finally {
        teardown();
        for (const key of Object.keys(require.cache)) {
            if (!cache[key] && /[\\/]src[\\/]/.test(key)) { delete require.cache[key]; }
        }
        if (cache[builder]) { require.cache[builder] = cache[builder]; }
        if (cache[patch]) { require.cache[patch] = cache[patch]; }
    }
}

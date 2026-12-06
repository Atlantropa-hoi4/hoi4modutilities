import * as vscode from 'vscode';
import { ContainerWindowType } from '../../hoiformat/gui';
import { HOIPartial, parseNumberLike, toNumberLike, toStringAsSymbolIgnoreCase } from '../../hoiformat/schema';
import { forceError, jsonForScript } from '../../util/common';
import { debug } from '../../util/debug';
import { getHeight, getWidth } from '../../util/hoi4gui/common';
import { RenderContainerWindowOptions, renderContainerWindow } from '../../util/hoi4gui/containerwindow';
import { RenderNodeCommonOptions } from '../../util/hoi4gui/nodecommon';
import { html, htmlEscape, previewedFileUriScript } from '../../util/html';
import { htmlAttributeEscape, htmlTextEscape } from '../../util/htmlescape';
import { localize } from '../../util/i18n';
import { getSpriteByGfxNameFromResolvedFiles } from '../../util/image/imagecache';
import { LoaderSession } from '../../util/loader/loader';
import { StyleTable, normalizeForStyle } from '../../util/styletable';
import { GuiFileLoader, GuiFileLoaderResult } from "./loader";
import type { GuiToggle } from './hierarchy';
import { featureFlagsAsScript } from '../../util/featureflags';

export async function renderGuiFile(loader: GuiFileLoader, uri: vscode.Uri, webview: vscode.Webview): Promise<string> {
    const setPreviewFileUriScript = previewedFileUriScript(uri);
    try {
        const session = new LoaderSession(false);
        const loadResult = await loader.load(session);
        debug('Loader session gui', session.getLoadedLoaderNames());

        const guiFiles = loadResult.result.guiFiles;
        const containerWindows = collectGuiWindows(guiFiles, loader.file);
        
        if (containerWindows.length === 0) {
            const baseContent = localize('guipreview.nocontainerwindows', 'No containerwindowtype in gui file.');
            return html(webview, baseContent, [ setPreviewFileUriScript ], []);
        }

        const styleTable = new StyleTable();
        const baseContent = await renderGuiContainerWindows(containerWindows, styleTable, loadResult.result);

        const toggles = Object.fromEntries(containerWindows.map(({ id, window }) =>
            [id, { items: windowToggles(window, id, [], styleTable) }]));
        return html(
            webview,
            baseContent,
            [
                setPreviewFileUriScript,
                { content: featureFlagsAsScript() },
                { content: 'window.containerWindowToggles = ' + jsonForScript(toggles) + ';' },
                'guipreview.js',
            ],
            [
                'common.css',
                'codicon.css',
                styleTable,
            ],
        );

    } catch (e) {
        const baseContent = `${localize('error', 'Error')}: <br/>  <pre>${htmlEscape(forceError(e).toString())}</pre>`;
        return html(webview, baseContent, [ setPreviewFileUriScript ], []);
    }
}

function collectGuiWindows(files: GuiFileLoaderResult['guiFiles'], primaryFile: string) {
    const seen = new Set<string>();
    return files.flatMap(({ file, data }) => data.guitypes.flatMap(type =>
        [...type.containerwindowtype, ...type.windowtype].map(window => {
            const name = window.name ?? '';
            const id = seen.has(name) ? 'gui-window-' + seen.size + '-' + window._token?.start + '-' + file : 'containerwindow_' + name;
            seen.add(name);
            return { file: file === primaryFile ? undefined : file, window, name, id };
        })));
}

async function renderGuiContainerWindows(containerWindows: ReturnType<typeof collectGuiWindows>, styleTable: StyleTable, loadResult: GuiFileLoaderResult): Promise<string> {
    const gfxFiles = loadResult.gfxFiles;
    const renderedWindows = (await Promise.all(containerWindows.map(cw => renderSingleContainerWindow(cw.window, cw.id, cw.file, styleTable, gfxFiles)))).join('');

    return `
    ${renderTopBar(containerWindows, styleTable)}
    <div
    id="dragger"
    additionalDraggerHostId="mainContent"
    class="${styleTable.oneTimeStyle('dragger', () => `
        width: 100vw;
        height: 100vh;
        position: fixed;
        left:0;
        top:0;
        background: var(--vscode-editor-background);
    `)}">
    </div>
    <div
    id="mainContent"
    class="${styleTable.oneTimeStyle('mainContent', () => `
        position: absolute;
        left: 0;
        top: 0;
        margin-top: 40px;
    `)}">
        ${renderedWindows}
    </div>`;
}

function renderTopBar(folders: ReturnType<typeof collectGuiWindows>, styleTable: StyleTable): string {
    return `<div
    class="${styleTable.oneTimeStyle('folderSelectorBar', () => `
        position: fixed;
        padding-top: 9px;
        padding-left: 20px;
        width: 100%;
        height: 30px;
        top: 0;
        left: 0;
        background: var(--vscode-editor-background);
        border-bottom: 1px solid var(--vscode-panel-border);
        z-index: 10;
    `)}">
        <label for="folderSelector" class="${styleTable.oneTimeStyle('folderSelectorLabel', () => `margin-right:5px`)}">
            ${localize('guipreview.containerWindow', 'Container Window: ')}
        </label>
        <div class="select-container">
            <select
                id="folderSelector"
                type="text"
                class="${styleTable.oneTimeStyle('folderSelector', () => `min-width:200px`)}"
            >
                ${folders.map(folder => `<option value="${htmlAttributeEscape(folder.id)}">${htmlTextEscape(folder.name)}</option>`)}
            </select>
        </div>
        <button id="refresh" title="${localize('common.topbar.refresh.title', 'Refresh')}">
            <i class="codicon codicon-refresh"></i>
        </button>
        <button id="toggleVisibility" title="${localize('guipreview.topbar.toggleVisibility.title', 'Show or Hide Container Windows')}">
            <i class="codicon codicon-eye"></i>
        </button>
    </div>
    <div
    id="toggleVisibilityContent"
    class="${styleTable.oneTimeStyle('toggleVisibilityContent', () => `
        position: fixed;
        margin-top: 10px;
        width: 100%;
        height: 200px;
        top: 30px;
        left: 0;
        background: var(--vscode-editor-background);
        border-bottom: 1px solid var(--vscode-panel-border);
        z-index: 10;
        overflow: auto;
        display: none;
    `)}">
        <div id="toggleVisibilityContentInner" class="${styleTable.oneTimeStyle('toggleVisibilityContentInner', () => `
            padding-left: 20px;
        `)}">
        </div>
    </div>`;
}

async function renderSingleContainerWindow(
    containerWindow: HOIPartial<ContainerWindowType>,
    id: string,
    file: string | undefined,
    styleTable: StyleTable,
    gfxFiles: string[],
): Promise<string> {
    let children: string;
    const commonOptions: RenderNodeCommonOptions = {
        getSprite: defaultGetSprite(gfxFiles),
        styleTable,
    };

    const size = { width: 1920, height: 1080 };
    const width = getWidth(containerWindow.size);
    const height = getHeight(containerWindow.size);
    if (!containerWindow.fullscreen) {
        if (!width?._unit && width?._value !== undefined) {
            size.width = width._value;
        }
        if (!height?._unit && height?._value !== undefined) {
            size.height = height._value;
        }
    }

    const visiblePosition = containerWindow.show_position ?? containerWindow.position;
    const position = containerWindow.fullscreen
        ? { x: toNumberLike(0), y: toNumberLike(0) }
        : visiblePosition ? { ...visiblePosition } : { x: undefined, y: undefined };
    if (position.x?._value !== undefined && position.x?._value < 0) {
        position.x = { ...position.x, _value: 0 };
    }
    if (position.y?._value !== undefined && position.y?._value < 0) {
        position.y = { ...position.y, _value: 0 };
    }

    const onRenderChild: RenderContainerWindowOptions['onRenderChild'] = async (type, child, parentInfo) => {
        if (type === 'containerwindow') {
            const childContainerWindow = child as HOIPartial<ContainerWindowType>;
            return await renderContainerWindow(childContainerWindow, parentInfo, {
                ...commonOptions,
                id: htmlAttributeEscape(childWindowId(id, childContainerWindow)),
                enableNavigator: true,
                useShowPosition: true,
                onRenderChild,
            });
        }
    };

    children = await renderContainerWindow(
        {
            ...containerWindow,
            position: position,
            size: containerWindow.fullscreen ? {
                min: undefined,
                width: parseNumberLike('100%%'),
                height: parseNumberLike('100%%'),
                x: undefined,
                y: undefined,
            } : containerWindow.size,
            orientation: toStringAsSymbolIgnoreCase('upper_left'),
            origo: toStringAsSymbolIgnoreCase('upper_left'),
        },
        {
            size,
            orientation: 'upper_left',
        },
        {
            ...commonOptions,
            ignorePosition: false,
            enableNavigator: true,
            onRenderChild,
        },
    );

    return `<div
        id="${htmlAttributeEscape(id)}"
        ${file ? `data-gui-source="${htmlAttributeEscape(file)}"` : ''}
        class="
            containerwindow
            containerwindow_${normalizeForStyle(containerWindow.name ?? '')}
            ${styleTable.style('displayNone', () => `display:none;`)}"
    >
        ${children}
    </div>`;
}

function childWindowId(root: string, window: HOIPartial<ContainerWindowType>): string {
    return 'gui-widget-' + window._token?.start + '-' + root;
}

function windowToggles(window: HOIPartial<ContainerWindowType>, root: string, ancestors: string[], styles: StyleTable, legacyPrefix = 'toggleContainerWindow_'): GuiToggle[] {
    const nameCounts = new Map<string, number>();
    return [...window.containerwindowtype, ...window.windowtype]
        .sort((a, b) => (a._index ?? 0) - (b._index ?? 0))
        .flatMap(child => {
            const target = childWindowId(root, child);
            const name = child.name ?? '';
            const legacyId = legacyPrefix + normalizeForStyle(name);
            const occurrence = nameCounts.get(name) ?? 0;
            nameCounts.set(name, occurrence + 1);
            const id = (ancestors.at(-1) ?? 'toggle-' + root) + '/' + encodeURIComponent(name) + ':' + occurrence;
            return [
                { id, legacyId, target, ancestors, containerWindowName: name,
                    className: styles.oneTimeStyle('level-' + ancestors.length, () => 'padding-left: ' + ancestors.length * 20 + 'px;') as string },
                ...windowToggles(child, root, [...ancestors, id], styles, legacyId + '_'),
            ];
        });
}

function defaultGetSprite(gfxFiles: string[]) {
    return (sprite: string) => {
        return getSpriteByGfxNameFromResolvedFiles(sprite, gfxFiles);
    };
}

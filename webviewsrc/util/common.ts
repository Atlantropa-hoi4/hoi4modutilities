import { enableDropdowns, numDropDownOpened$ } from './dropdown';
import { enableCheckboxes } from './checkbox';
import { vscode } from './vscode';
import { sendException } from './telemetry';
import { forceError } from '../../src/util/common';
import { normalizePreviewScale } from '../../src/util/previewscale';
import { installZoomControls, shouldZoomAtPointer, isZoomInput } from './zoomcontrols';
import { ViewportStateStore } from './viewportstate';
import { BehaviorSubject } from 'rxjs';
export { arrayToMap } from '../../src/util/common';

export const panning$ = new BehaviorSubject<boolean>(false);
const stateStore = new ViewportStateStore(() => vscode.getState(), state => vscode.setState(state));

export function setState(obj: Record<string, any>): void {
    stateStore.setState(obj);
}

export function getState(): Record<string, any> {
    return stateStore.getState();
}

function setViewportState(obj: Record<string, number>): void {
    stateStore.setState(obj, document.visibilityState !== 'hidden');
}

export function previewOption(key: string, fallback: boolean): boolean {
	const value = ((window as any).previewOptions ?? {})[key];
	return typeof value === "boolean" ? value : fallback;
}

export function setPreviewOption(key: string, value: boolean): void {
	vscode.postMessage({ command: "setPreviewOption", key, value });
}

export function scrollToState() {
    const state = getState();
    const xOffset = state.xOffset || 0;
    const yOffset = state.yOffset || 0;
    window.scroll(xOffset, yOffset);
}

function isPreviewPanDisabled(): boolean {
    return document.body?.dataset.disablePreviewPan === 'true';
}

let previewPanStartX = -1;
let previewPanStartY = -1;
let previewPanPressed = false;

function setPreviewPanPressed(pressed: boolean): void {
    previewPanPressed = pressed;
    document.body?.classList.toggle('panning', pressed);
    if (panning$.value !== pressed) {
        panning$.next(pressed);
    }
}

export function setPreviewPanDisabled(disabled: boolean): void {
    if (!document.body) {
        return;
    }

    document.body.dataset.disablePreviewPan = disabled ? 'true' : 'false';

    const dragger = document.getElementById('dragger') as HTMLDivElement | null;
    if (dragger) {
        dragger.style.pointerEvents = disabled ? 'none' : '';
        dragger.style.cursor = disabled ? 'default' : '';
    }
}

export function startPreviewPan(pageX: number, pageY: number, force = false): void {
    if (!force && isPreviewPanDisabled()) {
        setPreviewPanPressed(false);
        return;
    }

    previewPanStartX = pageX;
    previewPanStartY = pageY;
    setPreviewPanPressed(true);
}

export function copyArray<T>(src: T[], dst: T[], offsetSrc: number, offsetDst: number, length: number): void {
    for (let i = offsetSrc, j = offsetDst, k = 0; k < length; i++, j++, k++) {
        dst[j] = src[i];
    }
}

export function subscribeNavigators(root: ParentNode = document) {
    const navigators = root.querySelectorAll('.navigator');
    for (const navigatorElement of Array.from(navigators)) {
        const navigator = navigatorElement as HTMLDivElement;
        if (navigator.dataset.navigatorBound === 'true') {
            continue;
        }

        navigator.dataset.navigatorBound = 'true';
        navigator.addEventListener('click', function(e) {
            e.stopPropagation();
            const startStr = this.attributes.getNamedItem('start')?.value;
            const endStr = this.attributes.getNamedItem('end')?.value;
            const file = this.attributes.getNamedItem('file')?.value ?? this.closest<HTMLElement>('[data-gui-source]')?.dataset.guiSource;
            const start = !startStr || startStr === 'undefined' ? undefined : parseInt(startStr);
            const end = !endStr ? undefined : parseInt(endStr);
            const focusId = this.dataset.focusId || undefined;
            const documentVersion = typeof (window as any).focusPositionDocumentVersion === 'number'
                ? (window as any).focusPositionDocumentVersion
                : undefined;
            navigateText(start, end, file, focusId, documentVersion);
        });
    }
}

export interface NavigatorTarget {
    start?: number;
    end?: number;
    file?: string;
    focusId?: string;
}

/**
 * Delegates navigator clicks under `root`. `resolveTarget` can supply source ranges that are
 * not rendered into the markup, e.g. ranges kept current in a retained view model.
 */
export function subscribeNavigatorDelegation(
    root: HTMLElement,
    resolveTarget?: (navigator: HTMLElement) => NavigatorTarget | undefined,
): void {
    if (root.dataset.navigatorDelegated === 'true') {
        return;
    }
    root.dataset.navigatorDelegated = 'true';
    root.addEventListener('click', event => {
        const target = event.target as Element | null;
        if (target?.closest('.checkbox-container, input, button')) {
            return;
        }
        const navigator = target?.closest<HTMLElement>('.navigator');
        if (!navigator || !root.contains(navigator)) {
            return;
        }

        event.stopPropagation();
        const resolved = resolveTarget?.(navigator);
        if (resolved) {
            navigateText(resolved.start, resolved.end, resolved.file, resolved.focusId, getNavigatorDocumentVersion());
            return;
        }
        const startStr = navigator.getAttribute('start') ?? undefined;
        const endStr = navigator.getAttribute('end') ?? undefined;
        const file = navigator.getAttribute('file') ?? undefined;
        const start = !startStr || startStr === 'undefined' ? undefined : parseInt(startStr);
        const end = !endStr ? undefined : parseInt(endStr);
        const focusId = navigator.dataset.focusId || undefined;
        const documentVersion = typeof (window as any).focusPositionDocumentVersion === 'number'
            ? (window as any).focusPositionDocumentVersion
            : undefined;
        navigateText(start, end, file, focusId, documentVersion);
    });
}

export function tryRun<T extends (...args: any[]) => any>(func: T): (...args: Parameters<T>) => ReturnType<T> | undefined {
    return function(this: any, ...args) {
        try {
            const result = func.apply(this, args);
            if (result instanceof Promise) {
                return result.catch(reportRunError) as ReturnType<T>;
            }

            return result;

        } catch (e) {
            reportRunError(e);
        }

        return undefined;
    };
}

export function runSafely<T extends (...args: any[]) => unknown>(func: T): (...args: Parameters<T>) => void {
    return function(this: any, ...args): void {
        try {
            const result = func.apply(this, args);
            if (result instanceof Promise) {
                void result.catch(reportRunError);
            }
        } catch (e) {
            reportRunError(e);
        }
    };
}

function reportRunError(error: unknown): void {
    console.error(error);
    sendException(forceError(error));
}

let shouldDisableZoom = false;
export function currentScale(): number {
    return normalizePreviewScale(getState().scale);
}

export function enableZoom(contentElement: HTMLDivElement, xOffset: number, yOffset: number): void {
    const restoredScale = getState().scale;
    let scale = normalizePreviewScale(restoredScale);
    if (restoredScale !== undefined && restoredScale !== scale) {
        setState({ scale });
    }
    contentElement.style.transform = `scale(${scale})`;
    contentElement.style.transformOrigin = '0 0';
    const zoom = (direction: number, pageX: number, pageY: number) => {
        if (shouldDisableZoom) { return; }
        const oldScale = scale;
        scale = normalizePreviewScale(Math.round((scale + direction * 0.1) * 100) / 100);
        if (scale === oldScale) { return; }

        const oldScrollX = window.scrollX;
        const oldScrollY = window.scrollY;
        
        contentElement.style.transform = `scale(${scale})`;
        setViewportState({ scale });

        const nextScrollX = (pageX - xOffset) * scale / oldScale + xOffset - (pageX - oldScrollX);
        const nextScrollY = (pageY - yOffset) * scale / oldScale + yOffset - (pageY - oldScrollY);
        window.scrollTo(nextScrollX, nextScrollY);
    };
    const updateControls = installZoomControls(direction => zoom(direction,
        window.scrollX + window.innerWidth / 2, window.scrollY + (window.innerHeight + yOffset) / 2), () => scale);
    window.addEventListener('wheel', function(e) {
        if (shouldDisableZoom || isZoomInput(e.target)
            || !shouldZoomAtPointer(e, document.body.dataset.previewWheel)) { return; }
        e.preventDefault();
        if (e.deltaY !== 0) { zoom(e.deltaY < 0 ? 1 : -1, e.pageX, e.pageY); }
        updateControls();
    },
    {
        passive: false
    });
}

function getNavigatorDocumentVersion(): number | undefined {
    const documentVersion = (window as any).focusPositionDocumentVersion;
    return typeof documentVersion === 'number' ? documentVersion : undefined;
}

function navigateText(
    start: number | undefined,
    end: number | undefined,
    file: string | undefined,
    focusId?: string,
    documentVersion?: number,
): void {
    vscode.postMessage({
        command: 'navigate',
        start,
        end,
        file,
        focusId,
        documentVersion,
    });
};

export function subscribeRefreshButton() {
    const button = document.getElementById('refresh') as HTMLButtonElement;
    button?.addEventListener('click', function() {
        vscode.postMessage({ command: 'reload' });
        button.disabled = true;
    });
    window.addEventListener('message', event => {
        if (event.data?.command === 'reloadComplete' && button) {
            button.disabled = false;
        }
    });
}

export type PreviewLabelMode = 'id' | 'name';

export function subscribePreviewLabelToggle(defaultMode: PreviewLabelMode = 'id'): void {
    const controls = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-preview-label-mode-value]'));
    if (controls.length === 0) {
        return;
    }

    const restoredMode = getState().previewLabelMode;
    const initialMode: PreviewLabelMode = restoredMode === 'id' || restoredMode === 'name'
        ? restoredMode
        : defaultMode;
    applyPreviewLabelMode(initialMode);

    for (const control of controls) {
        control.addEventListener('click', () => {
            const mode = control.dataset.previewLabelModeValue === 'name' ? 'name' : 'id';
            applyPreviewLabelMode(mode);
        });
    }
}

export function refreshPreviewLabelMode(): void {
    const mode = document.body.dataset.previewLabelMode === 'name' ? 'name' : 'id';
    applyPreviewLabelMode(mode);
}

/** Compatibility entrypoint for previews that explicitly initialise the shared module. */
export function initCommon(): void {
    // This fork registers the shared load handlers when the module is evaluated.
}

function applyPreviewLabelMode(mode: PreviewLabelMode): void {
    document.body.dataset.previewLabelMode = mode;
    setState({ previewLabelMode: mode });

    for (const control of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-preview-label-mode-value]'))) {
        const active = control.dataset.previewLabelModeValue === mode;
        control.classList.toggle('active', active);
        control.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    for (const element of Array.from(document.querySelectorAll<HTMLElement>('[data-preview-label-id][data-preview-label-name]'))) {
        if (element.dataset.previewLabelCssToggle === 'true') {
            continue;
        }
        element.textContent = mode === 'name'
            ? element.dataset.previewLabelName ?? element.dataset.previewLabelId ?? ''
            : element.dataset.previewLabelId ?? '';
    }

    for (const element of Array.from(document.querySelectorAll<HTMLElement>('[data-preview-title-id][data-preview-title-name]'))) {
        element.title = mode === 'name'
            ? element.dataset.previewTitleName ?? element.dataset.previewTitleId ?? ''
            : element.dataset.previewTitleId ?? '';
    }
}

if (window.previewedFileUri) {
    setState({ uri: window.previewedFileUri });
}

window.addEventListener('load', function() {
    // Disable selection
    document.body.style.userSelect = 'none';
    window.addEventListener('pagehide', () => stateStore.flush());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            stateStore.flush();
        }
    });

    // Save scroll position
    (function() {
        scrollToState();

        window.addEventListener('scroll', function() {
            setViewportState({ xOffset: window.pageXOffset, yOffset: window.pageYOffset });
        });
    })();

    // Drag to scroll
    (function() {
        // Dragger should be like this: <div id="dragger" additionalDraggerHostId="optionalid" style="width:100vw;height:100vh;position:fixed;left:0;top:0;"></div>
        const dragger = document.getElementById("dragger");
        if (!dragger) {
            return;
        }

        const rightButtonDrag = (window as any).__featureflags?.rightButtonDrag ?? false;
        const button = rightButtonDrag ? 2 : 0;
        const buttonMask = rightButtonDrag ? 2 : 1;

        const hosts = [ dragger ];
        if (rightButtonDrag) {
            const hostId = dragger.getAttribute("additionalDraggerHostId");
            if (hostId) {
                const hostElement = document.getElementById(hostId);
                if (hostElement) {
                    hosts.push(hostElement);
                }
            }
        }

        for (const host of hosts) {
            host.addEventListener('contextmenu', event => event.preventDefault());
            host.addEventListener('mousedown', function(e) {
                if (e.button !== button) {
                    return;
                }

                startPreviewPan(e.pageX, e.pageY);
            });
        }

        document.body.addEventListener('mousemove', function(e) {
            if (isPreviewPanDisabled()) {
                setPreviewPanPressed(false);
                return;
            }

            if (previewPanPressed) {
                window.scroll(window.pageXOffset - e.pageX + previewPanStartX, window.pageYOffset - e.pageY + previewPanStartY);
            }
        });

        document.body.addEventListener('mouseup', function() {
            setPreviewPanPressed(false);
        });

        document.body.addEventListener('mouseenter', function(e) {
            if (previewPanPressed && (e.buttons & buttonMask) !== buttonMask) {
                setPreviewPanPressed(false);
            }
        });
    })();

    subscribeNavigators();

    enableDropdowns();
    enableCheckboxes();

    numDropDownOpened$.subscribe(num => {
        shouldDisableZoom = num > 0;
    });
});

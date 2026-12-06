import { followsGuiToggle, restoreGuiVisibilities, type GuiToggle } from "../src/previewdef/gui/hierarchy";
import { Checkbox } from "./util/checkbox";
import { setState, getState, scrollToState, tryRun, subscribeRefreshButton } from "./util/common";
import { resolveGuiPreviewFolder } from "./guipreview/state";

const existingCheckboxes: Checkbox[] = [];
let toggleVisibilityContentVisible = getState().toggleVisibilityContentVisible;

interface ToggleContainerWindowGroup {
    items: GuiToggle[];
}

declare global {
    interface Window {
        containerWindowToggles: Record<string, ToggleContainerWindowGroup | undefined>;
    }
}

function replaceToggleVisibilityContent(host: HTMLDivElement, items: readonly GuiToggle[]) {
    const itemElements = items.map(item => {
        const itemElement = document.createElement('div');
        if (item.className) {
            itemElement.className = item.className;
        }

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = item.id;
        checkbox.setAttribute('containerWindowName', item.containerWindowName);
        checkbox.checked = true;
        checkbox.className = 'toggleContainerWindowCheckbox';
        itemElement.appendChild(checkbox);
        return itemElement;
    });
    host.replaceChildren(...itemElements);
}

function folderChange(folder: string) {
    const elements = document.getElementsByClassName('containerwindow');
    setState({ folder: folder });

    for (let i = 0; i < elements.length; i++) {
        const element = elements[i] as HTMLDivElement;
        element.style.display = element.id === folder ? 'block' : 'none';
    }

    setupContainerWindowToggles(folder);
}

function setupContainerWindowToggles(folder: string) {
    existingCheckboxes.forEach(checkbox => checkbox.dispose());
    existingCheckboxes.length = 0;

    const toggleVisibilityContentInner = document.getElementById('toggleVisibilityContentInner') as HTMLDivElement;
    const items = window.containerWindowToggles[folder]?.items ?? [];
    const containerWindowVisibilities = restoreGuiVisibilities(items, getState().containerWindowVisibilities ?? {});
    replaceToggleVisibilityContent(toggleVisibilityContentInner, items);
    const checkboxes = document.getElementsByClassName('toggleContainerWindowCheckbox');
    
    const toggleVisibility = document.getElementById('toggleVisibility') as HTMLButtonElement;
    toggleVisibility.disabled = toggleVisibilityContentInner.childElementCount === 0;
    if (toggleVisibility.disabled) {
        toggleVisibilityContentVisible = false;
        refreshToggleVisibilityContent();
        setState({ toggleVisibilityContentVisible });
    }

    const controls = items.map((item, index) => {
        const input = checkboxes.item(index) as HTMLInputElement;
        const target = document.getElementById(item.target);
        input.checked = containerWindowVisibilities[item.id] ?? true;
        if (target) { target.style.display = input.checked ? 'block' : 'none'; }
        const checkbox = new Checkbox(input, item.containerWindowName);
        existingCheckboxes.push(checkbox);
        return { item, input, target, checkbox };
    });
    for (const changed of controls) {
        changed.input.addEventListener('change', () => {
            const checked = changed.input.checked;
            for (const control of controls) {
                if (!followsGuiToggle(control.item, changed.item, checked)) { continue; }
                control.input.checked = checked;
                control.checkbox.syncAriaChecked();
                containerWindowVisibilities[control.item.id] = checked;
                if (control.target) { control.target.style.display = checked ? 'block' : 'none'; }
            }
            setState({ containerWindowVisibilities });
        });
    }
}

function setupDropdownBoxes() {
    const buttons = document.getElementsByClassName('gui-dropdown-button');
    for (let i = 0; i < buttons.length; i++) {
        const button = buttons.item(i) as HTMLElement;
        button.addEventListener('click', event => {
            event.stopPropagation();
            const dropdown = button.closest('.gui-dropdown');
            const expanded = dropdown?.querySelector<HTMLElement>(':scope > .gui-dropdown-expanded');
            if (expanded) {
                expanded.hidden = !expanded.hidden;
            }
        });
    }
}

function refreshToggleVisibilityContent() {
    const mainContent = document.getElementById('mainContent') as HTMLDivElement;
    const toggleVisibilityContent = document.getElementById('toggleVisibilityContent') as HTMLDivElement;
    toggleVisibilityContent.style.display = toggleVisibilityContentVisible ? 'block' : 'none';
    mainContent.style.marginTop = toggleVisibilityContentVisible ? '240px' : '40px';
}

window.addEventListener('load', tryRun(function() {
    const folderSelector = document.getElementById('folderSelector') as HTMLSelectElement;
    const folder = resolveGuiPreviewFolder(
        getState().folder,
        Array.from(folderSelector.options, option => option.value),
        folderSelector.value,
    );
    folderSelector.value = folder;
    folderChange(folder);
    folderSelector.addEventListener('change', function() {
        setState({ containerWindowVisibilities: {} });
        folderChange(this.value);
    });

    refreshToggleVisibilityContent();
    const toggleVisibility = document.getElementById('toggleVisibility') as HTMLButtonElement;
    toggleVisibility.addEventListener('click', () => {
        toggleVisibilityContentVisible = !toggleVisibilityContentVisible;
        refreshToggleVisibilityContent();
        setState({ toggleVisibilityContentVisible });
    });

    setupDropdownBoxes();
    scrollToState();
    subscribeRefreshButton();

}));

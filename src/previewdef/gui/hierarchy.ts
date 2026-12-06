export interface GuiToggle {
    id: string;
    legacyId: string;
    target: string;
    ancestors: string[];
    containerWindowName: string;
    className: string;
}

export function followsGuiToggle(item: GuiToggle, changed: GuiToggle, checked: boolean): boolean {
    return item.id === changed.id || item.ancestors.includes(changed.id) || (checked && changed.ancestors.includes(item.id));
}

export function restoreGuiVisibilities(items: readonly GuiToggle[], saved: Record<string, boolean>): Record<string, boolean> {
    const legacyCounts = new Map<string, number>();
    for (const item of items) {
        legacyCounts.set(item.legacyId, (legacyCounts.get(item.legacyId) ?? 0) + 1);
    }
    return Object.fromEntries(items.map(item => {
        const legacy = legacyCounts.get(item.legacyId) === 1 ? saved[item.legacyId] : undefined;
        return [item.id, saved[item.id] ?? legacy ?? true];
    }));
}

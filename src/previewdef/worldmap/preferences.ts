export interface WorldMapPreferences {
    viewMode?: string;
    colorSet?: string;
    display?: string[];
    warningFilter?: string[];
    selectedConditions?: string[];
}

export function mapPreferences(value: unknown): WorldMapPreferences {
    const preferences: WorldMapPreferences = {};
    if (!value || typeof value !== 'object') { return preferences; }
    const state = value as Record<string, unknown>;
    for (const key of ['viewMode', 'colorSet'] as const) {
        if (typeof state[key] === 'string') { preferences[key] = state[key]; }
    }
    for (const key of ['display', 'warningFilter', 'selectedConditions'] as const) {
        const values = state[key];
        if (Array.isArray(values) && values.every(item => typeof item === 'string')) {
            preferences[key] = values;
        }
    }
    return preferences;
}

export function initialMapState(panelState: unknown, workspacePreferences: unknown): Record<string, any> {
    return panelState && typeof panelState === 'object'
        ? panelState as Record<string, unknown> : { ...mapPreferences(workspacePreferences) };
}

export interface ScriptIndexFile {
    file: string;
    entries: string[];
}

export interface ScriptIndexSnapshot {
    files: ScriptIndexFile[];
    dlcFiles?: ScriptIndexFile[];
}

export function findIndexedFile(
    name: string, workspace?: ScriptIndexState, dlc?: ScriptIndexState, base?: ScriptIndexState,
): string | undefined {
    // A lower layer cannot win while the workspace is invalidated.
    if (!workspace) { return undefined; }
    return workspace.get(name) ?? dlc?.get(name) ?? base?.get(name);
}

/** Retain all providers of a name so edits and deletions can reveal a shadowed definition. */
export class ScriptIndexState {
    private readonly files = new Map<string, { order: number; entries: readonly string[] }>();
    // Allocate a provider list only for names defined in more than one file.
    private readonly byName = new Map<string, string | string[]>();

    constructor(private readonly precedence: 'first' | 'last', files: readonly ScriptIndexFile[] = []) {
        for (const { file, entries } of files) {
            this.replace(file, entries);
        }
    }

    public get(name: string): string | undefined {
        const files = this.byName.get(name);
        return Array.isArray(files) ? files.at(this.precedence === 'first' ? 0 : -1) : files;
    }

    public names(): IterableIterator<string> {
        return this.byName.keys();
    }

    public replace(file: string, entries: readonly string[]): void {
        const previous = this.files.get(file);
        if (previous) {
            // Most focus layout edits and texture changes leave all indexed names intact.
            if (previous.entries.length === entries.length && entries.every((name, i) => previous.entries[i] === name)) {
                return;
            }
            for (const name of previous.entries) {
                const providers = this.byName.get(name);
                if (!Array.isArray(providers)) {
                    this.byName.delete(name);
                } else {
                    providers.splice(providers.indexOf(file), 1);
                    if (providers.length === 1) { this.byName.set(name, providers[0]); }
                }
            }
        }

        // Keep the slot when a delete is followed by a create (including atomic saves).
        const order = previous?.order ?? this.files.size;
        const unique = [...new Set(entries.filter(Boolean))];
        this.files.set(file, { order, entries: unique });
        for (const name of unique) {
            const existing = this.byName.get(name);
            if (existing === undefined) {
                this.byName.set(name, file);
                continue;
            }
            const providers = Array.isArray(existing) ? existing : [existing];
            const next = previous ? providers.findIndex(other => this.files.get(other)!.order > order) : -1;
            providers.splice(next < 0 ? providers.length : next, 0, file);
            this.byName.set(name, providers);
        }
    }
}

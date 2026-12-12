import type { PreviewBase } from './previewbase';

const recursiveSuffix = '/**/*';

function normalizePath(path: string): string {
    return path.replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '').toLowerCase();
}

function matchesPattern(path: string[], pattern: string[]): boolean {
    const offset = path.length - pattern.length;
    if (offset < 0) { return false; }
    for (let i = pattern.length - 1; i >= 0; i--) {
        if (pattern[i] !== '*' && pattern[i] !== path[offset + i]) { return false; }
    }
    return true;
}

function hasPathSuffix(paths: ReadonlySet<string>, path: string): boolean {
    // Work depends only on the depth of the changed path.
    if (!paths.size) { return false; }
    let start = 0;
    while (start < path.length) {
        if (paths.has(path.slice(start))) { return true; }
        const slash = path.indexOf('/', start);
        if (slash < 0) { break; }
        start = slash + 1;
    }
    return false;
}

/** A dependency is relative to one of the workspace, mod or game roots. */
export class DependencyPaths {
    private readonly exact = new Set<string>();
    private readonly directFolders = new Set<string>();
    private readonly patterns = new Map<string, string[]>();
    private readonly recursiveFolders = new Set<string>();

    constructor(dependencies: readonly string[] = []) {
        this.add(dependencies);
    }

    public get size(): number {
        return this.exact.size + this.directFolders.size + this.patterns.size + this.recursiveFolders.size;
    }

    public add(dependencies: readonly string[]): void {
        for (const dependency of dependencies) {
            const path = normalizePath(dependency);
            if (!path) { continue; }
            const wildcard = path.indexOf('*');
            if (wildcard < 0) {
                this.exact.add(path);
            } else if (path.endsWith(recursiveSuffix)) {
                this.recursiveFolders.add('/' + path.slice(0, -recursiveSuffix.length) + '/');
            } else if (wildcard === path.length - 1 && path.endsWith('/*')) {
                this.directFolders.add(path.slice(0, -2));
            } else {
                this.patterns.set(path, path.split('/'));
            }
        }
    }

    public matches(uri: string): boolean {
        return this.matchesNormalizedPath(normalizePath(uri));
    }

    public matchesNormalizedPath(path: string): boolean {
        if (hasPathSuffix(this.exact, path)) { return true; }
        if (this.directFolders.size) {
            const lastSlash = path.lastIndexOf('/');
            if (lastSlash > 0 && hasPathSuffix(this.directFolders, path.slice(0, lastSlash))) { return true; }
        }
        for (const folder of this.recursiveFolders) {
            if (('/' + path).includes(folder)) { return true; }
        }
        if (this.patterns.size) {
            const segments = path.split('/');
            for (const pattern of this.patterns.values()) {
                if (matchesPattern(segments, pattern)) { return true; }
            }
        }
        return false;
    }
}

export class PreviewDependencyTracker {
    private readonly subscriptions = new Map<PreviewBase, DependencyPaths>();

    public add(preview: PreviewBase, dependencies: string[]): void {
        const paths = this.subscriptions.get(preview) ?? new DependencyPaths();
        paths.add(dependencies);
        this.subscriptions.set(preview, paths);
    }

    public remove(preview: PreviewBase): void {
        this.subscriptions.delete(preview);
    }

    public getAffected(uri: string): PreviewBase[] {
        const path = normalizePath(uri);
        const previews: PreviewBase[] = [];
        for (const [preview, paths] of this.subscriptions) {
            if (paths.matchesNormalizedPath(path)) { previews.push(preview); }
        }
        return previews;
    }
}

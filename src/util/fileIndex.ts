import type { IndexCacheSpec, IndexSourceFile } from '../services/indexCache';
import { mapWithConcurrency } from './common';
import { hoiFileExpiryToken, listFilesFromModOrHOI4, readFileFromModOrHOI4 } from './fileloader';

export interface IndexedFile<T> extends IndexSourceFile {
    items: T[];
}

/** Reuse parsed files from the last committed snapshot of a combined mod and game index. */
export class FileIndexBuilder<T> {
    private readonly committed = new Map<string, IndexedFile<T>>();

    constructor(
        public readonly cache: IndexCacheSpec & { layer: 'all' },
        private readonly extract: (content: string) => T[],
    ) {}

    public remember(files: readonly IndexedFile<T>[]): void {
        this.committed.clear();
        for (const file of files) { this.committed.set(file.file, file); }
    }

    public async build(size: [number], signal: AbortSignal, sources?: readonly IndexSourceFile[]): Promise<IndexedFile<T>[]> {
        signal.throwIfAborted();
        const { folder, extension, includeFile } = this.cache;
        // Builds without persistent storage have no fingerprint listing.
        const files: readonly { file: string; token?: string }[] = sources
            ?? (await listFilesFromModOrHOI4(folder, { recursively: true }))
                .filter(file => file.toLowerCase().endsWith(extension) && (!includeFile || includeFile(file)))
                .map(file => ({ file: folder + '/' + file }));
        signal.throwIfAborted();
        return mapWithConcurrency(files, 8, async source => {
            signal.throwIfAborted();
            const file = source.file;
            let token: string;
            let content: Buffer;
            try {
                token = source.token ?? await hoiFileExpiryToken(file);
                signal.throwIfAborted();
                const cached = this.committed.get(file);
                if (token && cached?.token === token) { return cached; }
                [content] = await readFileFromModOrHOI4(file, { priority: 'background' });
            } catch {
                signal.throwIfAborted();
                // Retry failed reads on the next build, even if their metadata has not changed.
                return { file, token: '', items: [] };
            }
            signal.throwIfAborted();
            size[0] += content.length;
            try {
                return { file, token, items: this.extract(content.toString()) };
            } catch {
                // A syntax error affects this version only, not the rest of the directory.
                return { file, token, items: [] };
            }
        });
    }
}

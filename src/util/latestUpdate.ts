export class LatestUpdateCoordinator<TKey> {
    private readonly queues = new Map<TKey, { controller: AbortController; done: Promise<void> }>();

    public update<T>(key: TKey, load: (signal: AbortSignal) => Promise<T>, commit: (value: T) => void): Promise<void> {
        const controller = new AbortController();
        const { signal } = controller;
        const previous = this.queues.get(key);
        // Keep each path serial even for a load that cannot stop immediately.
        const operation = (previous?.done ?? Promise.resolve()).then(async () => {
            if (signal.aborted) { return; }
            let value: T;
            try {
                value = await load(signal);
            } catch (reason) {
                if (signal.aborted) { return; }
                throw reason;
            }
            if (!signal.aborted) { commit(value); }
        });
        const done = operation.catch(() => undefined).finally(() => {
            if (this.queues.get(key)?.controller === controller) { this.queues.delete(key); }
        });
        this.queues.set(key, { controller, done });
        previous?.controller.abort();
        return operation;
    }

    /** Reject an in-flight value immediately, before a debounced replacement is queued. */
    public invalidate(key: TKey): void {
        this.queues.get(key)?.controller.abort();
    }

    public invalidateAll(): void {
        for (const { controller } of [...this.queues.values()]) { controller.abort(); }
    }
}

export class LatestGeneration {
    private generation = 0;

    public next(): () => boolean {
        const generation = ++this.generation;
        return () => generation === this.generation;
    }

    public invalidate(): void {
        this.generation += 1;
    }
}

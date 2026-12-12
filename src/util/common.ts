import { TaskQueue } from './taskQueue';

export interface NumberSize {
    width: number;
    height: number;
}

export interface NumberPosition {
    x: number;
    y: number;
}

export interface Warning<T> {
    text: string;
    source: T;
}

export function arrayToMap<T, K extends keyof T>(items: T[], key: K):
    T[K] extends string ? Record<string, T> : T[K] extends number ? Record<number, T> : never;
export function arrayToMap<T, K extends keyof T, V>(items: T[], key: K, valueSelector: (value: T) => V):
    T[K] extends string ? Record<string, V> : T[K] extends number ? Record<number, V> : never;
export function arrayToMap<T, K extends keyof T, V = T>(items: T[], key: K, valueSelector?: (value: T) => V):
    T[K] extends string ? Record<string, V | T> : T[K] extends number ? Record<number, V | T> : never {
    const result: Record<string | number, V | T> = {};
    for (const item of items) {
        const id = item[key];
        if (typeof id !== 'string' && typeof id !== 'number') {
            throw new Error('key of arrayToMap must be a string or number type');
        }
        result[id] = valueSelector ? valueSelector(item) : item;
    }

    return result as any;
}

export function hsvToRgb(h: number, s: number, v: number): Record<'r'|'g'|'b', number> {
    var r: number, g: number, b: number, i: number, f: number, p: number, q: number, t: number;
    h = clipNumber(h, 0, 1);
    s = clipNumber(s, 0, 1);
    v = clipNumber(v, 0, 1);
    i = Math.floor(h * 6);
    f = h * 6 - i;
    p = v * (1 - s);
    q = v * (1 - f * s);
    t = v * (1 - (1 - f) * s);
    switch (i % 6) {
        case 0: r = v, g = t, b = p; break;
        case 1: r = q, g = v, b = p; break;
        case 2: r = p, g = v, b = t; break;
        case 3: r = p, g = q, b = v; break;
        case 4: r = t, g = p, b = v; break;
        case 5: r = v, g = p, b = q; break;
    }
    return {
        r: Math.round(r! * 255),
        g: Math.round(g! * 255),
        b: Math.round(b! * 255)
    };
}

export function slice<T>(array: T[] | undefined, start: number, end: number): T[] {
    if (!array) {
        return [];
    }

    if (start >= 0) {
        return array.slice(start, end);
    } else {
        if (end <= start) {
            return [];
        }

        const result = new Array<T>(end - start);
        for (let i = start, j = 0; i < end; i++, j++) {
            result[j] = array[i];
        }
        return result;
    }
}

export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (!Number.isSafeInteger(concurrency) || concurrency <= 0) {
        throw new Error('concurrency must be a positive safe integer');
    }

    const results = new Array<R>(items.length);
    let nextIndex = 0;
    let stopped = false;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (!stopped) {
            const index = nextIndex++;
            if (index >= items.length) {
                return;
            }

            try {
                results[index] = await mapper(items[index], index);
            } catch (error) {
                // Already running calls may finish, but a failed batch must not start more work.
                stopped = true;
                throw error;
            }
        }
    });

    await Promise.all(workers);
    return results;
}

export function createConcurrencyLimiter(concurrency: number): <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
    if (!Number.isSafeInteger(concurrency) || concurrency <= 0) {
        throw new Error('concurrency must be a positive safe integer');
    }

    let activeCount = 0;
    const queuedTasks = new TaskQueue();

    return async function runWithConcurrencyLimit<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        signal?.throwIfAborted();
        if (activeCount >= concurrency) {
            await new Promise<void>((resolve, reject) => {
                if (!signal) {
                    queuedTasks.push({ start: resolve });
                    return;
                }
                const entry = { start() {
                    signal.removeEventListener('abort', cancel);
                    resolve();
                } };
                const cancel = () => {
                    queuedTasks.remove(entry);
                    reject(signal.reason);
                };
                queuedTasks.push(entry);
                signal.addEventListener('abort', cancel, { once: true });
            });
        } else {
            activeCount += 1;
        }

        try {
            // The operation may be cancelled between admission and the await continuation.
            signal?.throwIfAborted();
            return await task();
        } finally {
            const nextTask = queuedTasks.shift();
            if (nextTask) {
                nextTask.start();
            } else {
                activeCount -= 1;
            }
        }
    };
}

export function toArrayBuffer(buffer: Uint8Array): ArrayBuffer {
    return Uint8Array.from(buffer).buffer;
}

export function randomString(length: number, charset: string | undefined = undefined): string {
    var result = '';
    var characters = charset ?? 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    var charactersLength = characters.length;
    for (let i = 0; i < length; i++ ) {
       result += characters.charAt(Math.floor(Math.random() * charactersLength));
    }
    return result;
}

export function clipNumber(value: number, min: number, max: number): number {
    if (value < min) { return min; }
    if (value > max) { return max; }
    return value;
}

export class UserError extends Error {
    constructor (message: string) {
      super(message);
      this.name = 'UserError';
    }
}

export function forceError(e: unknown): Error {
    if (e instanceof Error || e instanceof UserError) {
        return e;
    }

    if (typeof e === 'string') {
        return new Error(e.toString());
    }

    return new Error();
}

export function jsonForScript(value: unknown): string {
    return JSON.stringify(value).replace(
        /[<\u2028\u2029]/g,
        character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
    );
}

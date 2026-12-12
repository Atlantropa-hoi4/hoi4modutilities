import * as assert from 'assert';
import { createConcurrencyLimiter, mapWithConcurrency } from '../../src/util/common';

describe('common concurrency helpers', () => {
    it('limits concurrent async work while preserving result order', async () => {
        let active = 0;
        let maxActive = 0;
        const results = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async item => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise(resolve => setTimeout(resolve, 1));
            active -= 1;
            return item * 10;
        });

        assert.deepStrictEqual(results, [10, 20, 30, 40, 50]);
        assert.ok(maxActive <= 2);
    });

    it('stops issuing work when one worker fails while a sibling is still running', async () => {
        const started: number[] = [];
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const batch = mapWithConcurrency([0, 1, 2, 3], 2, async item => {
            started.push(item);
            if (item === 0) { throw new Error('cancelled'); }
            await gate;
        });
        await assert.rejects(batch, /cancelled/);
        release();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepStrictEqual(started, [0, 1]);
    });

    it('rejects invalid concurrency values', async () => {
        for (const concurrency of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            await assert.rejects(
                () => mapWithConcurrency([1], concurrency, async item => item),
                /concurrency must be a positive safe integer/,
            );
        }
    });

    it('limits separately queued async tasks', async () => {
        const runWithLimit = createConcurrencyLimiter(2);
        let active = 0;
        let maxActive = 0;

        await Promise.all([1, 2, 3, 4, 5].map(item => runWithLimit(async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise(resolve => setTimeout(resolve, 1));
            active -= 1;
            return item;
        })));

        assert.ok(maxActive <= 2);
    });

    it('removes cancelled head, middle and tail tasks without waiting for a blocked slot', async () => {
        const run = createConcurrencyLimiter(1);
        let release!: () => void;
        const blocker = run(() => new Promise<void>(resolve => { release = resolve; }));
        const started: number[] = [];
        const controllers = Array.from({ length: 5 }, () => new AbortController());
        const work = controllers.map((controller, i) => run(async () => { started.push(i); }, controller.signal));
        const cancelled = [0, 2, 4].map(i => {
            const reason = new Error('superseded ' + i);
            const rejected = assert.rejects(work[i], reason);
            controllers[i].abort(reason);
            return rejected;
        });
        try {
            const settled = await Promise.race([
                Promise.all(cancelled).then(() => true),
                new Promise<boolean>(resolve => setImmediate(() => resolve(false))),
            ]);
            assert.ok(settled);
            assert.strictEqual(started.length, 0);
        } finally { release(); }
        await Promise.all([blocker, work[1], work[3], run(async () => { started.push(5); })]);
        assert.deepStrictEqual(started, [1, 3, 5]);
    });

    it('keeps the slot available after an early abort or a failed task', async () => {
        const run = createConcurrencyLimiter(1);
        const controller = new AbortController();
        controller.abort(new Error('already cancelled'));
        let attempts = 0;
        await assert.rejects(run(async () => ++attempts, controller.signal), /already cancelled/);
        const failed = run(async () => { throw new Error('failed'); });
        const next = run(async () => ++attempts);
        await assert.rejects(failed, /failed/);
        assert.strictEqual(await next, 1);
    });

    it('rejects invalid limiter concurrency values', () => {
        for (const concurrency of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            assert.throws(
                () => createConcurrencyLimiter(concurrency),
                /concurrency must be a positive safe integer/,
            );
        }
    });
});

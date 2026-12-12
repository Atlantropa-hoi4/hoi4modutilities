export interface QueuedTask {
    previous?: QueuedTask;
    next?: QueuedTask;
    start(): void;
}

/** FIFO with constant-time removal for cancellations and priority changes. */
export class TaskQueue {
    public first?: QueuedTask;
    private last?: QueuedTask;

    public push(entry: QueuedTask): void {
        entry.previous = this.last;
        entry.next = undefined;
        if (this.last) {
            this.last.next = entry;
        } else {
            this.first = entry;
        }
        this.last = entry;
    }

    public shift(): QueuedTask | undefined {
        const entry = this.first;
        if (entry) { this.remove(entry); }
        return entry;
    }

    public remove(entry: QueuedTask): void {
        if (entry.previous) {
            entry.previous.next = entry.next;
        } else {
            this.first = entry.next;
        }
        if (entry.next) {
            entry.next.previous = entry.previous;
        } else {
            this.last = entry.previous;
        }
        entry.previous = undefined;
        entry.next = undefined;
    }
}

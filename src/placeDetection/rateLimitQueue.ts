export class RateLimitQueue {
    private lastDispatchAt = 0;
    private tail: Promise<void> = Promise.resolve();
    private _pending = 0;

    constructor(private minIntervalMs = 1000) {}

    async enqueue<T>(fn: () => Promise<T>): Promise<T> {
        this._pending++;
        const result = this.tail.then(async () => {
            const now = Date.now();
            const wait = Math.max(
                0,
                this.lastDispatchAt + this.minIntervalMs - now,
            );
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            this.lastDispatchAt = Date.now();
            this._pending--;
            return fn();
        });
        this.tail = result.then(
            () => {},
            () => {},
        );
        return result;
    }

    pending(): number {
        return this._pending;
    }

    clear(): void {
        this._pending = 0;
        this.tail = Promise.resolve();
    }
}

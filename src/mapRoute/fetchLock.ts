/**
 * Per-file in-progress lock for the "Fetch routes" command.
 *
 * Prevents concurrent fetch runs on the same file, which would race
 * when writing the sidecar GeoJSON block.
 *
 * IMPORTANT: callers MUST use try/finally:
 *   if (!tryAcquire(file.path)) { return; }
 *   try { ... } finally { release(file.path); }
 *
 * The lock is purely in-memory and is lost on plugin unload.
 */

const inProgress: Set<string> = new Set();

/**
 * Attempt to acquire the lock for the given file path.
 * @returns true if the lock was acquired; false if already held.
 */
export function tryAcquire(filePath: string): boolean {
    if (inProgress.has(filePath)) return false;
    inProgress.add(filePath);
    return true;
}

/**
 * Release the lock for the given file path.
 * Safe to call even if the lock is not held.
 */
export function release(filePath: string): void {
    inProgress.delete(filePath);
}

/**
 * Check (without acquiring) whether a fetch is currently in progress.
 */
export function isFetching(filePath: string): boolean {
    return inProgress.has(filePath);
}

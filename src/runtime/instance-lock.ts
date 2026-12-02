import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isProcessAlive, processCommandLine } from './process-info';

export interface InstanceLockRecord {
  pid: number;
  startedAt: string;
  sessionDir: string;
}

export class InstanceLockError extends Error {
  constructor(
    readonly pid: number,
    readonly lockPath: string,
  ) {
    super(
      `Another Ratlos instance (pid ${pid}) is already using the session in ${dirname(lockPath)}. Stop it before starting a second bridge.`,
    );
    this.name = 'InstanceLockError';
  }
}

export function instanceLockPath(sessionDir: string): string {
  return join(resolve(sessionDir), 'ratlos.instance.json');
}

/**
 * A live pid is only treated as the running instance when its command line
 * looks like this app. This avoids refusing to start after a reboot reused a
 * pid recorded in a stale lock file.
 */
export async function isInstanceRunning(record: InstanceLockRecord): Promise<boolean> {
  if (!isProcessAlive(record.pid)) return false;
  const command = await processCommandLine(record.pid);
  if (command === null) return true;
  return command.includes('main.ts') || command.includes('ratlos');
}

export async function readInstanceLock(sessionDir: string): Promise<InstanceLockRecord | null> {
  let raw: string;
  try {
    raw = await readFile(instanceLockPath(sessionDir), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { pid, startedAt } = parsed as Record<string, unknown>;
    const session = (parsed as Record<string, unknown>).sessionDir;
    if (!Number.isSafeInteger(pid) || typeof startedAt !== 'string' || typeof session !== 'string') {
      return null;
    }
    return { pid: pid as number, startedAt, sessionDir: session };
  } catch {
    return null;
  }
}

/**
 * Atomically claims the session. A leftover lock owned by a dead process (or
 * by a pid that was reused after a reboot) is replaced.
 */
export async function acquireInstanceLock(
  record: InstanceLockRecord,
): Promise<InstanceLockRecord | null> {
  const lockPath = instanceLockPath(record.sessionDir);
  await mkdir(dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx');
      try {
        await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8');
      } finally {
        await handle.close();
      }
      return null;
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
    }

    const existing = await readInstanceLock(record.sessionDir);
    if (existing && existing.pid !== record.pid && (await isInstanceRunning(existing))) {
      throw new InstanceLockError(existing.pid, lockPath);
    }
    await rm(lockPath, { force: true });
  }

  throw new InstanceLockError((await readInstanceLock(record.sessionDir))?.pid ?? 0, lockPath);
}

/**
 * Removes the lock only when it still belongs to `pid`, so a slower shutdown
 * cannot delete the lock of a newer instance.
 */
export async function clearInstanceLock(sessionDir: string, pid = process.pid): Promise<void> {
  const existing = await readInstanceLock(sessionDir);
  if (existing && existing.pid !== pid) return;
  await rm(instanceLockPath(sessionDir), { force: true });
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}

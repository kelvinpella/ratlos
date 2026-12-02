import { readlink, rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import type { Logger } from 'pino';
import { isProcessAlive, processCommandLine, processParentPid } from '../runtime/process-info';
import { stopProcessTree } from '../runtime/process-tree';

export interface SingletonOwner {
  hostname: string;
  pid: number;
}

export interface SessionRecoveryDeps {
  commandLine(pid: number): Promise<string | null>;
  parentPid(pid: number): Promise<number | null>;
  stop(pid: number): Promise<void>;
  hostname(): string;
}

const singletonFiles = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

export function parseSingletonOwner(target: string): SingletonOwner | null {
  const match = /^(.*)-(\d+)$/.exec(target.trim());
  const host = match?.[1];
  const rawPid = match?.[2];
  if (!host || !rawPid) return null;

  const pid = Number(rawPid);
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  return { hostname: host, pid };
}

export async function readSingletonOwner(profileDir: string): Promise<SingletonOwner | null> {
  try {
    return parseSingletonOwner(await readlink(join(resolve(profileDir), 'SingletonLock')));
  } catch (error) {
    if (isMissingFile(error) || isNotSymlink(error)) return null;
    throw error;
  }
}

/**
 * Chromium refuses to launch when a previous browser still owns the profile
 * directory. The app is the only legitimate owner of this session, so when the
 * lock belongs to a browser started with this profile, stop that browser before
 * launching a new one. Locks left by dead pids are simply removed.
 */
export async function reclaimWhatsAppProfile(
  profileDir: string,
  logger: Logger,
  overrides: Partial<SessionRecoveryDeps> = {},
): Promise<void> {
  if (process.platform === 'win32') return;

  const directory = resolve(profileDir);
  const deps: SessionRecoveryDeps = {
    commandLine: processCommandLine,
    parentPid: processParentPid,
    stop: (pid) => stopProcessTree(pid, { gracePeriodMs: 3_000, killWaitMs: 2_000 }),
    hostname,
    ...overrides,
  };

  const owner = await readSingletonOwner(directory);
  if (!owner) return;

  if (owner.hostname !== deps.hostname()) {
    logger.warn(
      { hostname: owner.hostname },
      'WhatsApp session profile is locked by another host; leaving it alone',
    );
    return;
  }

  if (isProcessAlive(owner.pid)) {
    const command = await deps.commandLine(owner.pid);
    if (command === null) {
      logger.warn(
        { pid: owner.pid },
        'WhatsApp session profile is locked by a live process that could not be inspected',
      );
      return;
    }

    if (command.includes(`--user-data-dir=${directory}`)) {
      const parentPid = await deps.parentPid(owner.pid);
      const parentCommand =
        parentPid !== null && parentPid > 1 ? await deps.commandLine(parentPid) : null;
      const stopPid =
        parentPid !== null && parentCommand !== null && isRatlosAppCommand(parentCommand)
          ? parentPid
          : owner.pid;

      logger.warn(
        { pid: stopPid },
        'stopping a previous WhatsApp instance that still holds the session profile',
      );
      await deps.stop(stopPid);
    } else {
      logger.warn(
        { pid: owner.pid },
        'session profile lock points to an unrelated live process; clearing the stale lock',
      );
    }
  }

  await removeSingletonFiles(directory);
}

async function removeSingletonFiles(profileDir: string): Promise<void> {
  await Promise.all(
    singletonFiles.map((name) => rm(join(profileDir, name), { force: true })),
  );
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isNotSymlink(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EINVAL';
}

function isRatlosAppCommand(command: string): boolean {
  return command.includes('src/main.ts') || /(?:^|[\s/])main\.ts(?:\s|$)/.test(command);
}

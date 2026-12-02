import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isMissingProcess(error);
  }
}

/**
 * Reads a process command line on POSIX systems. Returns null when the process
 * is gone or its command line cannot be inspected (for example on Windows).
 */
export async function processCommandLine(pid: number): Promise<string | null> {
  if (process.platform === 'win32') return null;
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'command=', '-p', String(pid)], {
      timeout: 3_000,
    });
    const command = stdout.trim();
    return command.length > 0 ? command : null;
  } catch {
    return null;
  }
}

/**
 * Returns the parent pid of a process on POSIX systems, or null when it cannot
 * be determined.
 */
export async function processParentPid(pid: number): Promise<number | null> {
  if (process.platform === 'win32') return null;
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'ppid=', '-p', String(pid)], {
      timeout: 3_000,
    });
    const parentPid = Number(stdout.trim());
    return Number.isSafeInteger(parentPid) && parentPid > 0 ? parentPid : null;
  } catch {
    return null;
  }
}

function isMissingProcess(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ESRCH';
}

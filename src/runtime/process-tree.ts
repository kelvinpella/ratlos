import { spawn } from 'node:child_process';
import { once } from 'node:events';

export interface StopProcessTreeOptions {
  gracePeriodMs?: number;
  killWaitMs?: number;
  pollIntervalMs?: number;
}

export async function stopProcessTree(
  pid: number,
  {
    gracePeriodMs = 15_000,
    killWaitMs = 2_000,
    pollIntervalMs = 50,
  }: StopProcessTreeOptions = {},
): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new RangeError(`Invalid process ID: ${pid}`);
  }

  if (process.platform === 'win32') {
    await stopWindowsProcessTree(pid);
    return;
  }

  const isGroupLeader = isProcessGroupAlive(pid);
  const isAlive = (): boolean =>
    isGroupLeader ? isProcessGroupAlive(pid) : isProcessAlive(pid);
  const signal = (nextSignal: NodeJS.Signals): void => {
    if (isGroupLeader) signalProcessGroup(pid, nextSignal);
    else signalProcess(pid, nextSignal);
  };

  if (!isAlive()) return;
  signal('SIGTERM');
  if (await waitForExit(isAlive, gracePeriodMs, pollIntervalMs)) return;

  signal('SIGKILL');
  if (!(await waitForExit(isAlive, killWaitMs, pollIntervalMs))) {
    throw new Error(`Process tree ${pid} did not exit after SIGKILL`);
  }
}

async function stopWindowsProcessTree(pid: number): Promise<void> {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (isMissingProcess(error)) return;
    throw error;
  }

  const taskkill = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const [code] = await once(taskkill, 'exit');
  if (code !== 0) {
    throw new Error(`taskkill failed to stop process tree ${pid} (exit code ${code})`);
  }
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!isMissingProcess(error)) throw error;
  }
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!isMissingProcess(error)) throw error;
  }
}

async function waitForExit(
  isAlive: () => boolean,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    if (!isAlive()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  } while (true);
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (isMissingProcess(error)) return false;
    throw error;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isMissingProcess(error)) return false;
    throw error;
  }
}

function isMissingProcess(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ESRCH';
}

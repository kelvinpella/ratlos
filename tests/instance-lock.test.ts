import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  acquireInstanceLock,
  clearInstanceLock,
  InstanceLockError,
  instanceLockPath,
  readInstanceLock,
} from '../src/runtime/instance-lock';

describe('instance lock', () => {
  it('writes and reads the owner record', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-instance-lock-'));
    try {
      assert.equal(await readInstanceLock(directory), null);

      await acquireInstanceLock({
        pid: process.pid,
        startedAt: '2026-12-02T10:00:00.000Z',
        sessionDir: directory,
      });

      assert.deepEqual(await readInstanceLock(directory), {
        pid: process.pid,
        startedAt: '2026-12-02T10:00:00.000Z',
        sessionDir: directory,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('replaces a lock left by a dead process', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-instance-stale-'));
    try {
      await acquireInstanceLock({
        pid: 2_147_483_647,
        startedAt: '2026-12-01T10:00:00.000Z',
        sessionDir: directory,
      });

      await acquireInstanceLock({
        pid: process.pid,
        startedAt: new Date().toISOString(),
        sessionDir: directory,
      });

      assert.equal((await readInstanceLock(directory))?.pid, process.pid);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses to start while another live instance owns the session', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-instance-live-'));
    let child: ChildProcess | undefined;
    try {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'src/main.ts'], {
        stdio: 'ignore',
      });
      await once(child, 'spawn');
      assert.ok(child.pid);

      await acquireInstanceLock({
        pid: child.pid,
        startedAt: new Date().toISOString(),
        sessionDir: directory,
      });

      await assert.rejects(
        acquireInstanceLock({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          sessionDir: directory,
        }),
        (error: unknown) => error instanceof InstanceLockError && error.pid === child?.pid,
      );
      assert.equal((await readInstanceLock(directory))?.pid, child.pid);
    } finally {
      child?.kill('SIGKILL');
      if (child) {
        if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not clear a lock owned by another process', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-instance-clear-'));
    try {
      await acquireInstanceLock({
        pid: 2_147_483_647,
        startedAt: new Date().toISOString(),
        sessionDir: directory,
      });

      await clearInstanceLock(directory, process.pid);
      assert.equal((await readInstanceLock(directory))?.pid, 2_147_483_647);

      await clearInstanceLock(directory, 2_147_483_647);
      assert.equal(await readInstanceLock(directory), null);
      assert.equal(instanceLockPath(directory), join(directory, 'ratlos.instance.json'));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

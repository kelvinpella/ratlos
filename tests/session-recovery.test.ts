import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readlink, rm, symlink } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import pino from 'pino';
import {
  parseSingletonOwner,
  readSingletonOwner,
  reclaimWhatsAppProfile,
} from '../src/whatsapp/session-recovery';

const logger = pino({ level: 'silent' });

describe('parseSingletonOwner', () => {
  it('reads the hostname and pid from a Chromium singleton lock target', () => {
    assert.deepEqual(parseSingletonOwner('Kelvins-MacBook-Pro.local-10941'), {
      hostname: 'Kelvins-MacBook-Pro.local',
      pid: 10941,
    });
  });

  it('rejects malformed lock targets', () => {
    assert.equal(parseSingletonOwner('not-a-lock'), null);
    assert.equal(parseSingletonOwner('host-0'), null);
    assert.equal(parseSingletonOwner('host-12x'), null);
  });
});

describe('reclaimWhatsAppProfile', () => {
  it('removes a lock whose owner is no longer running', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-session-stale-'));
    try {
      await symlink(`${hostname()}-2147483647`, join(directory, 'SingletonLock'));

      await reclaimWhatsAppProfile(directory, logger);

      await assert.rejects(readlink(join(directory, 'SingletonLock')), { code: 'ENOENT' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('stops the browser that owns this WhatsApp profile', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-session-live-'));
    let child: ChildProcess | undefined;
    try {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      });
      await once(child, 'spawn');
      assert.ok(child.pid);

      await symlink(`${hostname()}-${child.pid}`, join(directory, 'SingletonLock'));
      assert.deepEqual(await readSingletonOwner(directory), {
        hostname: hostname(),
        pid: child.pid,
      });

      const stopped: number[] = [];
      await reclaimWhatsAppProfile(directory, logger, {
        commandLine: async () => `chrome --headless --user-data-dir=${resolve(directory)}`,
        parentPid: async () => 1,
        stop: async (pid) => {
          stopped.push(pid);
        },
      });

      assert.deepEqual(stopped, [child.pid]);
      await assert.rejects(readlink(join(directory, 'SingletonLock')), { code: 'ENOENT' });
    } finally {
      child?.kill('SIGKILL');
      if (child) {
        if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('stops the app that owns the browser instead of only the browser', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-session-parent-'));
    let child: ChildProcess | undefined;
    try {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      });
      await once(child, 'spawn');
      assert.ok(child.pid);

      await symlink(`${hostname()}-${child.pid}`, join(directory, 'SingletonLock'));
      const parentPid = 424_242;
      const stopped: number[] = [];
      await reclaimWhatsAppProfile(directory, logger, {
        commandLine: async (pid) =>
          pid === child?.pid
            ? `chrome --headless --user-data-dir=${resolve(directory)}`
            : 'node --import tsx src/main.ts',
        parentPid: async () => parentPid,
        stop: async (pid) => {
          stopped.push(pid);
        },
      });

      assert.deepEqual(stopped, [parentPid]);
      await assert.rejects(readlink(join(directory, 'SingletonLock')), { code: 'ENOENT' });
    } finally {
      child?.kill('SIGKILL');
      if (child) {
        if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('clears a lock that points at an unrelated live process without stopping it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-session-foreign-'));
    let child: ChildProcess | undefined;
    try {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      });
      await once(child, 'spawn');
      assert.ok(child.pid);

      await symlink(`${hostname()}-${child.pid}`, join(directory, 'SingletonLock'));
      let stopped = false;
      await reclaimWhatsAppProfile(directory, logger, {
        commandLine: async () => '/usr/bin/something-else',
        stop: async () => {
          stopped = true;
        },
      });

      assert.equal(stopped, false);
      await assert.rejects(readlink(join(directory, 'SingletonLock')), { code: 'ENOENT' });
    } finally {
      child?.kill('SIGKILL');
      if (child) {
        if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('leaves a profile locked by another host alone', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-session-remote-'));
    try {
      await symlink(`some-other-host-2147483647`, join(directory, 'SingletonLock'));

      await reclaimWhatsAppProfile(directory, logger);

      assert.equal(await readlink(join(directory, 'SingletonLock')), 'some-other-host-2147483647');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

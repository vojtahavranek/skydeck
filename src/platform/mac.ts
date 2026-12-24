/**
 * The process facts of a Mac (design 5.5), which has no /proc: the same `Proc` as Linux's, its
 * answers shaped like /proc's, from `/bin/ps` and `/usr/sbin/sysctl`. A process's start is the text
 * of `ps -o lstart=` read as UTC, in whole seconds, as the hook and the keeper read it.
 */
import { spawnSync } from 'node:child_process';

import { procStartFromLstart } from '../claude/procstat.ts';
import { SkydeckError } from './errors.ts';
import type { Proc } from './types.ts';

/** What one program answered; `error` when it could not be run to its end (ENOENT, ETIMEDOUT …). */
export interface MacAnswer {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** Runs one program and waits for it (`Proc` is synchronous). */
export type MacRun = (command: string, args: readonly string[]) => MacAnswer;

const PS = '/bin/ps';
const SYSCTL = '/usr/sbin/sysctl';
/** A Mac gives no larger pid (PID_MAX), and `ps -p` answers one with an error, not with nothing. */
const PID_MAX = 99_999;
const RUN_LIMIT_MS = 2000;
/** A snapshot of all processes answers for this long; the window's tick is a second. */
const SNAPSHOT_MS = 1000;
/** All processes of a busy Mac fit many times over; spawnSync's own limit is 1 MiB. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const runSync: MacRun = (command, args) => {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: { LC_ALL: 'C', TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: RUN_LIMIT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    code: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error === undefined ? {} : { error: code ?? 'unknown error' }),
  };
};

/** Why an answer is not one: the error's code, the exit status, or that a signal ended it. */
function why(answer: MacAnswer): string {
  return answer.error ?? (answer.code === null ? 'ended by a signal' : `exit ${answer.code}`);
}

function cannotRead(what: string, answer: MacAnswer): SkydeckError {
  const reason = why(answer);
  return Object.assign(new SkydeckError(`cannot read ${what} (${reason})`), { code: reason });
}

/** The fields of a /proc/<pid>/stat line that skydeck does not read, between ppid and the start. */
const UNREAD_FIELDS = Array.from({ length: 17 }, () => '0').join(' ');

/** Shaped like /proc/<pid>/stat: field 4 is the parent, field 22 the start. */
function statLine(pid: number, parent: string, lstart: string): string {
  const start = procStartFromLstart(lstart, 'utc');
  if (start === null) {
    throw new SkydeckError(`cannot read the start of process ${pid}: ps gave another form`);
  }
  return `${pid} (?) ? ${parent} ${UNREAD_FIELDS} ${start}`;
}

/** Taken at load: tests replace process.kill to show that nothing is signalled. */
const signal = process.kill.bind(process);

/**
 * Whether a process has this pid now: signal 0 sends nothing and starts no program, so an end is
 * seen at once and not when the snapshot is next taken. Another user's process answers EPERM.
 */
function pidExists(pid: number): boolean {
  try {
    signal(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** The arguments are the tests' to replace; `nowMs` is a clock that never steps back. */
export function macProc(
  run: MacRun = runSync,
  nowMs: () => number = () => performance.now(),
  exists: (pid: number) => boolean = pidExists,
): Proc {
  let bootId: string | null = null;
  let snapshot: {
    atMs: number;
    processes: Map<number, { parent: string; lstart: string }>;
  } | null = null;

  /** `sysctl -n <name>`; null when the system has no such value. */
  const sysctl = (name: string): string | null => {
    const answer = run(SYSCTL, ['-n', name]);
    if (answer.error !== undefined || answer.code === null) {
      throw cannotRead(name, answer);
    }
    const text = answer.stdout.trim();
    return answer.code !== 0 || text === '' ? null : text;
  };

  const processes = (): Map<number, { parent: string; lstart: string }> => {
    const now = nowMs();
    if (snapshot === null || now - snapshot.atMs >= SNAPSHOT_MS) {
      const answer = run(PS, ['-A', '-o', 'pid=,ppid=,lstart=']);
      if (answer.code !== 0 || answer.error !== undefined) {
        throw cannotRead('the processes', answer);
      }
      const found = new Map<number, { parent: string; lstart: string }>();
      for (const line of answer.stdout.split('\n')) {
        const [, pid, parent, lstart] = /^\s*([0-9]+)\s+([0-9]+)\s+(.*)$/.exec(line) ?? [];
        if (pid !== undefined && parent !== undefined && lstart !== undefined) {
          found.set(Number(pid), { parent, lstart });
        }
      }
      snapshot = { atMs: now, processes: found };
    }
    return snapshot.processes;
  };

  return {
    bootId() {
      // It cannot change while this process lives.
      bootId ??= sysctl('kern.bootsessionuuid')?.toLowerCase() ?? null;
      return bootId;
    },
    stat(pid) {
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid > PID_MAX) {
        return null;
      }
      if (!exists(pid)) {
        return null;
      }
      const known = processes().get(pid);
      if (known !== undefined) {
        return statLine(pid, known.parent, known.lstart);
      }
      // Started after the snapshot, perhaps: asked alone before it counts as gone.
      const answer = run(PS, ['-o', 'ppid=,lstart=', '-p', String(pid)]);
      if (
        answer.code === 1 &&
        answer.error === undefined &&
        answer.stdout.trim() === '' &&
        answer.stderr.trim() === ''
      ) {
        return null;
      }
      const [, parent, lstart] = /^\s*([0-9]+)\s+(.*)$/m.exec(answer.stdout) ?? [];
      if (
        answer.code !== 0 ||
        answer.error !== undefined ||
        parent === undefined ||
        lstart === undefined
      ) {
        throw cannotRead(`process ${pid}`, answer);
      }
      return statLine(pid, parent, lstart);
    },
    dropSnapshot() {
      snapshot = null;
    },
    kernelRelease() {
      try {
        return sysctl('kern.osrelease');
      } catch {
        return null;
      }
    },
    uptimeCs: () => null, // the hook writes none here, and one side's alone would order nothing
    cmdline: () => null,
    memAvailableMb: () => null,
    fdTarget: () => null,
    tcpListening: () => null,
  };
}

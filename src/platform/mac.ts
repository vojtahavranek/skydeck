/**
 * The process facts of a Mac (design 5.5), which has no /proc: the same `Proc` as Linux's, its
 * answers shaped like /proc's, from macOS's own programs, and a process's arguments from python3. A
 * process's start is the text of `ps -o lstart=` read as UTC, in whole seconds, as the hook and the
 * keeper read it.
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
const VM_STAT = '/usr/bin/vm_stat';
/** It lists every user's listeners; `lsof` without root only one's own. */
const NETSTAT = '/usr/sbin/netstat';
/** A Mac gives no larger pid (PID_MAX), and `ps -p` answers one with an error, not with nothing. */
const PID_MAX = 99_999;
const RUN_LIMIT_MS = 2000;
/** A snapshot of all processes answers for this long; the window's tick is a second. */
const SNAPSHOT_MS = 1000;
/** When python3 itself failed, its arguments are asked for again only after this long. */
const PYTHON_AGAIN_MS = 60_000;
/** All processes of a busy Mac fit many times over; spawnSync's own limit is 1 MiB. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const runSync: MacRun = (command, args) => runMacProgram(command, args, {});

/** `env` is over the C locale and UTC, which the forms read here are those of. */
export function runMacProgram(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): MacAnswer {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: { ...env, LC_ALL: 'C', TZ: 'UTC' },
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
}

/** Puts the kernel's KERN_PROCARGS2 of process argv[1] into `raw`; exit 1 when it gives none. */
const ASK_PY = `import ctypes
libc = ctypes.CDLL(None)
def ask(mib, buffer, size):
    size = ctypes.c_size_t(size)
    if libc.sysctl((ctypes.c_int * len(mib))(*mib), len(mib), buffer, ctypes.byref(size), None, 0):
        sys.exit(1)
    return size.value
most = ctypes.c_int()
ask((1, 8), ctypes.byref(most), 4)
buffer = ctypes.create_string_buffer(most.value)
size = ask((1, 49, int(sys.argv[1])), buffer, most.value)
raw = buffer.raw[:size]
`;

/**
 * Prints the arguments in `raw` in hex, each followed by a zero byte. `raw` holds the count, the
 * program's path filled with zeros to 8 bytes, the arguments, then the environment. Where the
 * arguments start is counted, not searched: an empty first one would look like the filling, and a
 * variable be taken for the last. Any other form: exit 1.
 */
export const ARGUMENTS_OF_RAW_PY = `count = int.from_bytes(raw[:4], sys.byteorder)
end = raw.find(b'\\0', 4)
start = 4 + (end - 4) // 8 * 8 + 8
parts = raw[start:].split(b'\\0', max(count, 0))
if end < 5 or count < 1 or raw[end:start].strip(b'\\0') or len(parts) <= count:
    sys.exit(1)
sys.stdout.write(b''.join(part + b'\\0' for part in parts[:count]).hex())
`;

const ARGUMENTS_PY = `import sys\n${ASK_PY}${ARGUMENTS_OF_RAW_PY}`;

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

/** What one line of the snapshot says of a process, as ps prints it. */
interface Known {
  parent: string;
  /** `ttys003`, or `??` for none. */
  tty: string;
  lstart: string;
}

/** For the facts that are null when they cannot be read, as Linux's. */
function lenient<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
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
  python: (args: readonly string[]) => MacAnswer | null = () => null,
): Proc {
  let bootId: string | null = null;
  let snapshot: { atMs: number; processes: Map<number, Known> } | null = null;
  /** By pid, for the process that started then: they are asked at every reconcile. */
  const commandLines = new Map<
    number,
    { lstart: string; bytes: Uint8Array | null; untilMs: number }
  >();

  /** `sysctl -n <name>`; null when the system has no such value. */
  const sysctl = (name: string): string | null => {
    const answer = run(SYSCTL, ['-n', name]);
    if (answer.error !== undefined || answer.code === null) {
      throw cannotRead(name, answer);
    }
    const text = answer.stdout.trim();
    return answer.code !== 0 || text === '' ? null : text;
  };

  const processes = (): Map<number, Known> => {
    const now = nowMs();
    if (snapshot === null || now - snapshot.atMs >= SNAPSHOT_MS) {
      const answer = run(PS, ['-A', '-o', 'pid=,ppid=,tty=,lstart=']);
      if (answer.code !== 0 || answer.error !== undefined) {
        throw cannotRead('the processes', answer);
      }
      const found = new Map<number, Known>();
      for (const line of answer.stdout.split('\n')) {
        const [, pid, parent, tty, lstart] =
          /^\s*([0-9]+)\s+([0-9]+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
        if (
          pid !== undefined &&
          parent !== undefined &&
          tty !== undefined &&
          lstart !== undefined
        ) {
          found.set(Number(pid), { parent, tty, lstart });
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
    cmdline(pid) {
      const lstart = lenient(() => processes().get(pid)?.lstart);
      if (lstart === undefined) {
        return null;
      }
      const known = commandLines.get(pid);
      if (known?.lstart === lstart && nowMs() < known.untilMs) {
        return known.bytes;
      }
      const answer = python(['-I', '-c', ARGUMENTS_PY, String(pid)]);
      const exact = answer?.code === 0 && /^([0-9a-f]{2})+$/.test(answer.stdout);
      const bytes = exact ? new Uint8Array(Buffer.from(answer.stdout, 'hex')) : null;
      for (const old of commandLines.keys()) {
        if (snapshot?.processes.has(old) !== true) commandLines.delete(old);
      }
      // The program's own no stays; a python3 that is missing, slow or killed may answer later.
      const answered = answer?.code === 0 || (answer?.code === 1 && answer.error === undefined);
      const untilMs = answered ? Number.POSITIVE_INFINITY : nowMs() + PYTHON_AGAIN_MS;
      commandLines.set(pid, { lstart, bytes, untilMs });
      return bytes;
    },
    memAvailableMb() {
      const { code, stdout } = run(VM_STAT, []);
      const pageBytes = Number(/page size of ([0-9]+) bytes/.exec(stdout)?.[1]);
      const pages = ['free', 'inactive', 'speculative', 'purgeable'].map((kind) =>
        Number(new RegExp(`^Pages ${kind}: +([0-9]+)\\.$`, 'm').exec(stdout)?.[1]),
      );
      const bytes = pageBytes * pages.reduce((sum, count) => sum + count, 0);
      return code === 0 && Number.isSafeInteger(bytes) ? Math.floor(bytes / 1024 / 1024) : null;
    },
    /** Of standard input only: its terminal, as ps names it. */
    fdTarget(pid, fd) {
      const tty = fd === 0 ? lenient(() => processes().get(pid)?.tty) : undefined;
      return tty === undefined || tty === '??' ? null : `/dev/${tty}`;
    },
    tcpListening(port) {
      if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
        return false;
      }
      const { code, stdout } = run(NETSTAT, ['-an', '-p', 'tcp']);
      if (code !== 0 || !/^Proto /m.test(stdout)) {
        return null;
      }
      return new RegExp(`^tcp\\S*(?: +\\S+){2} +\\S+\\.${port} +\\S+ +LISTEN\\b`, 'm').test(stdout);
    },
  };
}

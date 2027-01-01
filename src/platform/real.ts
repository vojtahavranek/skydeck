import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess, StdioOptions } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  lstatSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { SkydeckError } from './errors.ts';
import { macProc, runMacProgram } from './mac.ts';
import { MAX_TIMER_MS, NS_PER_MS, uptimeCsFromText } from './time.ts';
import type {
  Clock,
  Detached,
  Env,
  FileInfo,
  Files,
  Net,
  Ns,
  Piped,
  Pipes,
  Platform,
  Proc,
  Processes,
  RunOptions,
  RunResult,
  Runner,
} from './types.ts';

export interface RealPlatformOptions {
  /**
   * Refuse Windows programs whatever the environment says (A32). The test platforms set it;
   * without it they are refused only while SKYDECK_TEST_NO_WINDOWS is 1 in this process's
   * environment or in the one given to the child.
   */
  refuseWindows?: boolean;
  /** Which system to be; without it this one. For the tests of a Mac's branches. */
  system?: System;
  /** Where a Mac has `xcode-select` and the two stubs; for the tests, which name stand-ins. */
  developerTools?: { xcodeSelect: string; stubs: readonly string[] };
}

type System = NonNullable<Platform['system']>;

/**
 * The real platform: Date/hrtime clock, node:fs, /proc (a Mac: ps and sysctl), node:child_process,
 * process.env.
 */
export function realPlatform(options: RealPlatformOptions = {}): Platform {
  const env = { ...process.env };
  const system = options.system ?? (process.platform === 'darwin' ? 'mac' : 'linux');
  const windows = windowsGuard(
    options.refuseWindows === true || env['SKYDECK_TEST_NO_WINDOWS'] === '1',
    env,
  );
  const { xcodeSelect, stubs } = options.developerTools ?? DEVELOPER_TOOLS;
  const toolsThere = developerToolsThere(xcodeSelect);
  const guard: StartGuard =
    system === 'mac'
      ? (command, given) =>
          windows(command, given) ?? stubGuard(stubs, toolsThere, env)(command, given)
      : windows;
  const uid = process.getuid?.() ?? -1;
  return {
    system,
    ...(system === 'mac' ? { developerTools: toolsThere } : {}),
    clock: realClock(),
    files: realFiles(),
    proc:
      system === 'mac'
        ? macProc(undefined, undefined, undefined, macPython(env, guard))
        : realProc(),
    runner: realRunner(guard),
    processes: realProcesses(guard),
    pipes: realPipes(guard),
    net: realNet(),
    randomBytes: (count) => new Uint8Array(randomBytes(count)),
    pid: process.pid,
    uid,
    userName: userNameOf(uid),
    loginShell: loginShellOf(env),
    env,
    homeDir: homedir(),
    // Read when asked: a shell may sit in a directory that was removed, and `--version` must still work.
    get cwd(): string {
      try {
        return process.cwd();
      } catch {
        throw new SkydeckError('the current directory no longer exists');
      }
    },
    uuid: () => randomUUID(),
    nodePath: process.execPath,
    nodeVersion: process.versions.node,
    appRoot: fileURLToPath(new URL('../../', import.meta.url)).replace(/(?<=.)\/$/, ''),
  };
}

/**
 * os.userInfo().username; for a user without a passwd entry (where it throws) the uid as text,
 * which names no lingering file, so the user counts as not lingering.
 */
function userNameOf(uid: number): string {
  try {
    return userInfo().username;
  } catch {
    return String(uid);
  }
}

/**
 * os.userInfo().shell when it is an absolute path without NUL; null when it throws (no passwd
 * entry), is empty, or is anything else. In a marked test sandbox (SKYDECK_TEST_NO_WINDOWS=1, A31)
 * the account's shell is never read: SKYDECK_TEST_LOGIN_SHELL names the shell (the tests' stand-in)
 * when it is such a path, else there is none, so that no server a test starts as a process can
 * start the developer's own login shell.
 */
function loginShellOf(env: Env): string | null {
  const isPath = (value: unknown): value is string =>
    typeof value === 'string' && value.startsWith('/') && !value.includes('\0');
  if (env['SKYDECK_TEST_NO_WINDOWS'] === '1') {
    const standIn = env['SKYDECK_TEST_LOGIN_SHELL'];
    return isPath(standIn) ? standIn : null;
  }
  let shell: string | null;
  try {
    shell = userInfo().shell;
  } catch {
    return null;
  }
  return isPath(shell) ? shell : null;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined;
}

/** "Does not exist": the path, or a directory on the way to it, is not there. */
function isMissing(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

// The last time handed out, so that a clock that steps backwards cannot make the time go back.
let lastNs: Ns = 0n;

/** The clock of realPlatform; also the store's when it is given none (openStore). */
export function realClock(): Clock {
  return {
    nowNs(): Ns {
      const now = BigInt(Date.now()) * NS_PER_MS;
      if (now > lastNs) {
        lastNs = now;
      }
      return lastNs;
    },
    monotonicNs(): Ns {
      return process.hrtime.bigint();
    },
    sleep(ms: number): Promise<void> {
      return new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    },
    every(ms: number, callback: () => void): () => void {
      if (!Number.isSafeInteger(ms) || ms < 1) {
        throw new RangeError(`not a positive whole number of milliseconds: ${ms}`);
      }
      const timer = setInterval(callback, ms);
      timer.unref(); // whatever reads the keys keeps the process alive, not this
      return () => {
        clearInterval(timer);
      };
    },
    after(ms: number, callback: () => void): () => void {
      if (!Number.isSafeInteger(ms) || ms < 0 || ms > MAX_TIMER_MS) {
        throw new RangeError(`not a whole number of milliseconds a timer can wait: ${ms}`);
      }
      const timer = setTimeout(callback, ms);
      timer.unref(); // a socket or a child keeps the process alive, not a pending timer
      return () => {
        clearTimeout(timer);
      };
    },
  };
}

function infoOf(stats: BigIntStats): FileInfo {
  let kind: FileInfo['kind'] = 'other';
  if (stats.isFile()) {
    kind = 'file';
  } else if (stats.isDirectory()) {
    kind = 'dir';
  } else if (stats.isSymbolicLink()) {
    kind = 'symlink';
  }
  return {
    size: Number(stats.size),
    mtimeNs: stats.mtimeNs,
    kind,
    mode: Number(stats.mode & 0o7777n),
    uid: Number(stats.uid),
    ino: stats.ino,
  };
}

/** `fn()`, or `missing` when it fails because the path does not exist. */
function orIfMissing<T, M>(fn: () => T, missing: M): T | M {
  try {
    return fn();
  } catch (error) {
    if (isMissing(error)) {
      return missing;
    }
    throw error;
  }
}

/**
 * Removes a file or a symbolic link (never what it points to); nothing when it is not there. A
 * directory is refused (EISDIR). unlink, not rmSync: on Node.js 24.12.0 rmSync's check of what a
 * path is follows a symbolic link (24.19.0 looks at the link itself), so it leaves a dangling link
 * in place without an error, with or without `force`, and throws on a link to a directory unless
 * `recursive` is given. Its removal itself never follows a link, on either version.
 */
function unlinkIfThere(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
  }
}

/** A name beside `path` for a file that will be renamed over it. */
function siblingTemp(path: string): string {
  return join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
}

function realFiles(): Files {
  return {
    stat: (path) => orIfMissing(() => infoOf(statSync(path, { bigint: true })), null),
    lstat: (path) => orIfMissing(() => infoOf(lstatSync(path, { bigint: true })), null),
    readText: (path) => orIfMissing(() => readFileSync(path, 'utf8'), null),
    readBytes(path, start, end) {
      const fd = openSync(path, 'r');
      try {
        // Clamped to the file, so that `end` may be "far away" without a huge allocation.
        const length = Math.max(0, Math.min(end, fstatSync(fd).size) - start);
        const buffer = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
          const n = readSync(fd, buffer, filled, length - filled, start + filled);
          if (n === 0) {
            break;
          }
          filled += n;
        }
        return filled === length ? buffer : buffer.slice(0, filled);
      } finally {
        closeSync(fd);
      }
    },
    list: (dir) => orIfMissing(() => readdirSync(dir).sort(), []),
    writeText(path, text, mode) {
      // Through a symlink the file it points to is replaced and the link stays (a settings file is
      // often one); a dangling link is replaced by the file.
      const target = orIfMissing(
        () => (lstatSync(path).isSymbolicLink() ? realpathSync(path) : path),
        path,
      );
      const newMode = mode ?? orIfMissing(() => statSync(target).mode & 0o7777, undefined);
      const temp = siblingTemp(target);
      try {
        writeFileSync(temp, text, { flag: 'wx', mode: newMode });
        if (newMode !== undefined) {
          chmodSync(temp, newMode); // exact, whatever the umask
        }
        renameSync(temp, target);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
    writeBytes(path, bytes) {
      const temp = siblingTemp(path);
      try {
        writeFileSync(temp, bytes, { flag: 'wx' });
        renameSync(temp, path);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
    createExclusive(path, text, mode) {
      // Written to a temporary file and linked into place: link() fails when the name exists, and
      // the name never shows a file that is empty or half written. With a mode, the temporary file
      // is created with it (the umask can only narrow it) and set exactly before it is linked, so
      // the file never has a wider mode, not even for a moment.
      const temp = siblingTemp(path);
      try {
        writeFileSync(temp, text, { flag: 'wx', mode });
        if (mode !== undefined) {
          chmodSync(temp, mode);
        }
        try {
          linkSync(temp, path);
          return true;
        } catch (error) {
          if (errorCode(error) === 'EEXIST') {
            return false;
          }
          throw error;
        }
      } finally {
        rmSync(temp, { force: true });
      }
    },
    createTempBeside(path, text, mode) {
      // Opened with O_EXCL, so a file that is there is never written into; the umask can only
      // narrow the mode at creation, so fchmod sets it exactly before any byte is written.
      const temp = siblingTemp(path);
      const fd = openSync(temp, 'wx', mode);
      let open = true;
      try {
        fchmodSync(fd, mode);
        writeFileSync(fd, text);
        fsyncSync(fd);
        open = false;
        closeSync(fd);
        return temp;
      } catch (error) {
        if (open) {
          try {
            closeSync(fd);
          } catch {
            // the first error is the one that says what went wrong
          }
        }
        unlinkIfThere(temp);
        throw error;
      }
    },
    mkdirp(path, mode) {
      mkdirSync(path, { recursive: true, mode });
    },
    rename: (from, to) => {
      renameSync(from, to);
    },
    remove: unlinkIfThere,
    rmdir(path) {
      try {
        rmdirSync(path);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
    },
    removeTree: (path) => {
      rmSync(path, { recursive: true, force: true });
    },
    symlink(target, path) {
      const temp = siblingTemp(path);
      try {
        symlinkSync(target, temp);
        renameSync(temp, path);
      } catch (error) {
        unlinkIfThere(temp);
        throw error;
      }
    },
    readlink(path) {
      try {
        return readlinkSync(path);
      } catch (error) {
        if (isMissing(error) || errorCode(error) === 'EINVAL') {
          return null; // not there, or not a symlink
        }
        throw error;
      }
    },
    realpath(path) {
      try {
        return realpathSync(path);
      } catch (error) {
        if (isMissing(error) || errorCode(error) === 'ELOOP') {
          return null;
        }
        throw error;
      }
    },
    chmod: (path, mode) => {
      chmodSync(path, mode);
    },
  };
}

/** The file, or what a vanished process leaves, is not there: ENOENT, ENOTDIR, ESRCH. */
function isGone(error: unknown): boolean {
  return isMissing(error) || errorCode(error) === 'ESRCH';
}

function realProc(): Proc {
  // Lenient: every failure reads as "not there" (cmdline, meminfo: a caller only loses a detail).
  const read = (path: string): Buffer | null => {
    try {
      return readFileSync(path);
    } catch {
      return null;
    }
  };
  // Strict, for what liveness is judged by (stat, the boot id): null only when the file is not
  // there; any other failure (EACCES, EMFILE, EIO …) is thrown, so that a process that could not be
  // read is never taken for one that is gone.
  const readStrict = (path: string): Buffer | null => {
    try {
      return readFileSync(path);
    } catch (error) {
      if (isGone(error)) {
        return null;
      }
      const code = errorCode(error) ?? 'unknown error';
      throw Object.assign(new SkydeckError(`cannot read ${path} (${code})`), { code });
    }
  };
  const lineOf = (bytes: Buffer | null): string | null => {
    if (bytes === null) {
      return null;
    }
    const text = bytes.toString('utf8');
    return text.endsWith('\n') ? text.slice(0, -1) : text;
  };
  const isPid = (pid: number): boolean => Number.isSafeInteger(pid) && pid > 0;
  return {
    bootId: () => lineOf(readStrict('/proc/sys/kernel/random/boot_id')),
    stat: (pid) => (isPid(pid) ? lineOf(readStrict(`/proc/${pid}/stat`)) : null),
    cmdline(pid) {
      const bytes = isPid(pid) ? read(`/proc/${pid}/cmdline`) : null;
      return bytes === null ? null : new Uint8Array(bytes);
    },
    kernelRelease() {
      const release = lineOf(read('/proc/sys/kernel/osrelease'));
      return release === '' ? null : release;
    },
    uptimeCs() {
      // Lenient, as for the hook: an uptime that cannot be read leaves the event without one.
      const fields = read('/proc/uptime')?.toString('utf8').split(' ') ?? [];
      return uptimeCsFromText(fields[0] ?? '');
    },
    memAvailableMb() {
      const kb = /^MemAvailable:\s+(\d+)\s*kB/m.exec(
        read('/proc/meminfo')?.toString('utf8') ?? '',
      )?.[1];
      return kb === undefined ? null : Math.floor(Number(kb) / 1024);
    },
    fdTarget(pid, fd) {
      if (!isPid(pid) || !Number.isSafeInteger(fd) || fd < 0) {
        return null;
      }
      try {
        return readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        return null; // closed, the process ended, or not ours to read
      }
    },
    tcpListening(port) {
      if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
        return false;
      }
      let readable = false;
      for (const path of ['/proc/net/tcp', '/proc/net/tcp6']) {
        const table = read(path)?.toString('utf8');
        if (table === undefined) {
          continue;
        }
        readable = true;
        // "  sl  local_address rem_address   st ...": the address ends in ":<port in hex>"; LISTEN is 0A.
        for (const line of table.split('\n').slice(1)) {
          const [, local, , state] = line.trim().split(/\s+/);
          if (state === '0A' && local !== undefined) {
            if (Number.parseInt(local.slice(local.lastIndexOf(':') + 1), 16) === port) {
              return true;
            }
          }
        }
      }
      return readable ? false : null;
    },
  };
}

/** What the Windows guard (A32) looks at: a program under /mnt/ or named *.exe, in any case. */
function isWindowsCommand(command: string): boolean {
  return command.startsWith('/mnt/') || /\.exe$/i.test(command);
}

/** What else a test never starts: a Mac's `open`, and an app's program, as each browser's is. */
function isMacAppCommand(command: string): boolean {
  return /^\/usr\/bin\/open$|\.app\/Contents\/MacOS\//i.test(command);
}

/** Where execvp looks when the child's environment has no PATH (glibc's default, and more). */
const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin';

/**
 * Every file `command` can lead execvp to, as text the kernel resolves: the path itself when it
 * holds a '/' (joined to the working directory, not normalised: `a/link/../x` follows `link`
 * first), else `<dir>/<command>` for every directory of `path` (execvp goes on past one it cannot
 * run, so every one counts, not only the first). [] when the working directory is gone.
 */
function candidatesOf(command: string, cwd: string | undefined, path: string): string[] {
  let base: string;
  try {
    base = cwd ?? process.cwd();
  } catch {
    return [];
  }
  const under = (dir: string): string => (dir.startsWith('/') ? dir : `${base}/${dir}`);
  if (command.includes('/')) {
    return [under(command)];
  }
  // An empty entry of PATH is the working directory.
  return path.split(':').map((dir) => `${dir === '' ? base : under(dir)}/${command}`);
}

/**
 * Whether the file starts with "MZ": a Windows program, which WSL interop would run. Only a regular
 * file is opened: opening a FIFO would block this whole process until something writes to it.
 */
function startsWithMz(path: string): boolean {
  let fd: number | undefined;
  try {
    if (!statSync(path).isFile()) {
      return false; // a FIFO, a device, a directory: nothing interop runs
    }
    fd = openSync(path, 'r');
    const head = new Uint8Array(2);
    return readSync(fd, head, 0, 2, 0) === 2 && head[0] === 0x4d && head[1] === 0x5a;
  } catch {
    return false; // not a readable file: nothing interop could run from here
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

/**
 * Whether `candidate`, followed as the kernel follows it, is a program no test starts (a Windows
 * one, a Mac's `open`, an app's). Judged only when it exists: a PATH directory under /mnt/ that
 * does not hold the program is no reason to refuse (the command's own name is judged by the guard
 * itself).
 */
function leadsToRefused(candidate: string): boolean {
  let real: string;
  try {
    real = realpathSync.native(candidate); // the kernel's resolution, `..` after the link
  } catch {
    return false; // not there: starting it fails as ENOENT
  }
  const refused = (path: string): boolean => isWindowsCommand(path) || isMacAppCommand(path);
  return refused(candidate) || refused(real) || startsWithMz(real);
}

/**
 * Refuses a Windows program (A32): `command` itself, and every file it can lead to through `PATH`
 * (the child's, or execvp's default when it has none) and symbolic links, judged by name (under
 * /mnt/, *.exe) and by content (a file that starts with "MZ", which is what WSL interop runs).
 * On every system it refuses `/usr/bin/open` and a program of a Mac app (`….app/Contents/MacOS/`)
 * too, but not a developer tool inside Xcode.app.
 * Only the program itself is judged: `sh -c '/mnt/c/…'` is a shell, and runs. Active when
 * `always`, or when the environment given to the child carries SKYDECK_TEST_NO_WINDOWS=1. An Error
 * with `code` 'EWINDOWS' for a refusal, null otherwise.
 */
type StartGuard = (
  command: string,
  options: { cwd?: string; env?: Readonly<Record<string, string>> },
) => Error | null;

function windowsGuard(always: boolean, ownEnv: Env): StartGuard {
  return (command, options) => {
    if (!always && options.env?.['SKYDECK_TEST_NO_WINDOWS'] !== '1') {
      return null;
    }
    const path = (options.env ?? ownEnv)['PATH'] ?? DEFAULT_PATH;
    if (
      !isWindowsCommand(command) &&
      !isMacAppCommand(command) &&
      !candidatesOf(command, options.cwd, path).some(leadsToRefused)
    ) {
      return null;
    }
    return Object.assign(new Error(`refused to start a Windows program under test: ${command}`), {
      code: 'EWINDOWS',
    });
  };
}

/** Where every Mac has them. */
const DEVELOPER_TOOLS = {
  xcodeSelect: '/usr/bin/xcode-select',
  stubs: ['/usr/bin/git', '/usr/bin/python3'],
};

/**
 * Whether Apple's developer tools are installed: `xcode-select -p` prints their folder, and it
 * holds a git (it installs nothing and opens nothing). Asked when called; only a yes is kept, so
 * that a running server sees tools installed since.
 */
function developerToolsThere(xcodeSelect: string): () => boolean {
  let there = false;
  return () => {
    if (!there) {
      const asked = spawnSync(xcodeSelect, ['-p'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000,
        killSignal: 'SIGKILL',
      });
      const folder = asked.status === 0 ? asked.stdout.trim() : '';
      there = folder.startsWith('/') && existsSync(join(folder, 'usr/bin/git'));
    }
    return there;
  };
}

/**
 * On a Mac without Apple's developer tools `/usr/bin/git` and `/usr/bin/python3` are stubs that
 * open an install window on the user's screen: whether `program`, the file a start resolved to, is
 * one that must not be started. `toolsThere` is asked only for those two.
 */
export function isUnusableStub(
  program: string,
  system: System,
  toolsThere: () => boolean,
  stubs: readonly string[] = DEVELOPER_TOOLS.stubs,
): boolean {
  return system === 'mac' && stubs.includes(program) && !toolsThere();
}

/** Runs the python3 on `env`'s PATH, as the keepers do; null when there is none to run. */
function macPython(env: Env, guard: StartGuard): Parameters<typeof macProc>[3] {
  return (args) => {
    const program = candidatesOf('python3', undefined, env['PATH'] ?? DEFAULT_PATH).find(
      isExecutable,
    );
    return program === undefined || guard(program, {}) !== null
      ? null
      : runMacProgram(program, args, env);
  };
}

/** Refuses such a stub as a program that is not there (ENOENT), so every caller's words fit. */
function stubGuard(stubs: readonly string[], toolsThere: () => boolean, ownEnv: Env): StartGuard {
  return (command, options) => {
    const path = (options.env ?? ownEnv)['PATH'] ?? DEFAULT_PATH;
    const program = candidatesOf(command, options.cwd, path).find(isExecutable);
    if (
      program === undefined ||
      !isUnusableStub(realpathSync.native(program), 'mac', toolsThere, stubs)
    ) {
      return null;
    }
    return withCode(`${command} is not there: Apple's developer tools are not installed`, 'ENOENT');
  };
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** With the child already gone: how long its last output may still take to arrive. */
const PIPE_GRACE_MS = 100;

/**
 * What `run` and `requestUnix` reject with when their signal fires: an Error named AbortError, as
 * Node's own APIs use.
 */
function abortError(what = 'run'): Error {
  return new DOMException(`the ${what} was aborted`, 'AbortError');
}

function realRunner(guard: StartGuard): Runner {
  return {
    run(command, args, options: RunOptions = {}) {
      return new Promise<RunResult>((resolve, reject) => {
        const { signal } = options;
        if (signal?.aborted === true) {
          reject(abortError()); // nothing is started
          return;
        }
        if (options.killGroup === true && options.newSession !== true) {
          reject(new RangeError('killGroup needs newSession: the child must lead its group'));
          return;
        }
        const refused = guard(command, options);
        if (refused !== null) {
          if (errorCode(refused) === 'ENOENT') {
            resolve({ code: null, stdout: '', stderr: '', timedOut: false, notFound: true });
          } else {
            reject(refused);
          }
          return;
        }
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          stdio: [
            options.input === undefined ? 'ignore' : 'pipe',
            'pipe',
            options.discardStderr === true ? 'ignore' : 'pipe',
          ],
          detached: options.newSession === true, // setsid(2) on Linux
        });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        let graceTimer: NodeJS.Timeout | undefined;
        // F38: with killGraceMs a timeout or an abort sends SIGTERM, and SIGKILL after the grace.
        const killGraceMs = options.killGraceMs;
        /** An abort that waits for the child's exit (only with killGraceMs). */
        let aborting = false;
        let killTimer: NodeJS.Timeout | undefined;
        const alive = (): boolean => child.exitCode === null && child.signalCode === null;
        /**
         * SIGKILL to the child, or with killGroup to its whole group; nothing once the child
         * ended (perhaps reaped: its number may then be another group's). Never throws: it runs
         * from a timer and from an event listener. `alive()` means that Node has not seen the
         * child's exit yet: a child that exits and a limit that fires within one busy stretch of
         * the event loop can still have the group signal reach a job the child left in its
         * group. Accepted: the number is still the child's (not reaped), and only such a job is
         * reached.
         */
        const kill = (): void => {
          if (!alive()) return;
          const { pid } = child;
          if (options.killGroup === true && pid !== undefined) {
            try {
              process.kill(-pid, 'SIGKILL');
              return;
            } catch {
              // Whatever the group signal failed with (ESRCH, EPERM: no member may be
              // signalled), the child alone, below: its handle sends nothing once it is gone
              // and reports a failure to the 'error' listener.
            }
          }
          child.kill('SIGKILL');
        };
        /** SIGTERM now and SIGKILL after the grace; once only (a timeout and then an abort). */
        const terminate = (): void => {
          if (killTimer !== undefined) return;
          child.kill('SIGTERM');
          killTimer = setTimeout(() => {
            kill();
            // An abort is answered once SIGKILL was sent; a timeout at the exit that follows.
            if (aborting) rejectAborted();
          }, killGraceMs);
        };
        const timer =
          options.timeoutMs === undefined
            ? undefined
            : setTimeout(() => {
                if (alive()) {
                  timedOut = true;
                  if (killGraceMs === undefined) {
                    kill();
                  } else {
                    terminate(); // answered at the child's exit
                  }
                } else {
                  // The child is gone but something it started still holds the pipes: give what
                  // the child wrote a moment to arrive, then stop waiting for the rest.
                  graceTimer = setTimeout(() => {
                    child.stdout?.destroy();
                    child.stderr?.destroy();
                    settle(child.exitCode);
                  }, PIPE_GRACE_MS);
                }
              }, options.timeoutMs);
        /** Marks the run as answered; false when it already was. */
        const finish = (): boolean => {
          if (settled) {
            return false;
          }
          settled = true;
          clearTimeout(timer);
          clearTimeout(graceTimer);
          clearTimeout(killTimer);
          signal?.removeEventListener('abort', abort);
          return true;
        };
        const settle = (code: number | null, notFound = false): void => {
          if (aborting) {
            rejectAborted();
          } else if (finish()) {
            resolve({ code: timedOut ? null : code, stdout, stderr, timedOut, notFound });
          }
        };
        /** An abort with killGraceMs, answered: at the child's exit, or once SIGKILL was sent. */
        function rejectAborted(): void {
          if (finish()) {
            child.stdin?.destroy();
            child.stdout?.destroy();
            child.stderr?.destroy();
            reject(abortError());
          }
        }
        // The caller no longer wants the answer: the child is killed and nothing it, or something
        // it started, still holds is waited for.
        function abort(): void {
          if (killGraceMs !== undefined && !settled && alive()) {
            aborting = true;
            terminate();
            return;
          }
          if (finish()) {
            kill();
            child.stdin?.destroy();
            child.stdout?.destroy();
            child.stderr?.destroy();
            reject(abortError());
          }
        }
        signal?.addEventListener('abort', abort, { once: true });

        const limit = options.maxOutputBytes;
        if (limit === undefined) {
          child.stdout?.setEncoding('utf8');
          child.stdout?.on('data', (chunk: string) => {
            stdout += chunk;
          });
          child.stderr?.setEncoding('utf8');
          child.stderr?.on('data', (chunk: string) => {
            stderr += chunk;
          });
        } else {
          // F19: the first `limit` bytes of each, decoded when the run is answered; the rest is
          // read (the program is not stopped by a full pipe) and dropped.
          const kept = (to: (text: string) => void): ((chunk: Buffer) => void) => {
            const parts: Buffer[] = [];
            let size = 0;
            return (chunk) => {
              if (size >= limit) return;
              const part = chunk.subarray(0, limit - size);
              parts.push(part);
              size += part.length;
              to(Buffer.concat(parts).toString('utf8'));
            };
          };
          child.stdout?.on(
            'data',
            kept((text) => {
              stdout = text;
            }),
          );
          child.stderr?.on(
            'data',
            kept((text) => {
              stderr = text;
            }),
          );
        }
        // A child that does not read its input closes the pipe: EPIPE is not an error of ours.
        child.stdin?.on('error', () => {});
        child.on('error', (error) => {
          if (errorCode(error) === 'ENOENT') {
            settle(null, true);
          } else if (finish()) {
            reject(error);
          }
        });
        // A grandchild may hold the pipes open after the child was killed; do not wait for it.
        child.on('exit', () => {
          if (aborting) {
            rejectAborted();
          } else if (timedOut) {
            child.stdout?.destroy();
            child.stderr?.destroy();
            settle(null);
          }
        });
        child.on('close', (code) => {
          settle(code);
        });
        if (options.input !== undefined) {
          child.stdin?.end(options.input);
        }
      });
    },
    runInteractive(command, args, options = {}) {
      return new Promise<number | null>((resolve, reject) => {
        const refused = guard(command, options);
        if (refused !== null) {
          if (errorCode(refused) === 'ENOENT') {
            resolve(null);
          } else {
            reject(refused);
          }
          return;
        }
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          stdio: 'inherit',
        });
        child.on('error', (error) => {
          if (errorCode(error) === 'ENOENT') {
            resolve(null);
          } else {
            reject(error);
          }
        });
        child.on('close', (code) => {
          resolve(code);
        });
      });
    },
  };
}

/** Opens `path` for appending, creating it with mode 0o600 (the umask can only narrow it). */
function appendTo(path: string | undefined, opened: number[]): number | 'ignore' {
  if (path === undefined) {
    return 'ignore';
  }
  const fd = openSync(path, 'a', 0o600);
  opened.push(fd);
  return fd;
}

/** Above the largest pid Linux can give (pid_max is at most 2^22): no such process. */
const MAX_PID = 2_147_483_647;

/**
 * Throws a RangeError for a pid that is not a positive whole number: process.kill(0) signals this
 * process's group, -1 every process the user owns, -n the group n. Shared with the test fakes.
 */
export function assertProcessId(pid: number): void {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new RangeError(`not a process id: ${pid}`);
  }
}

function realProcesses(guard: StartGuard): Processes {
  return {
    startDetached(command, args, options) {
      return new Promise<Detached>((resolve, reject) => {
        const refused = guard(command, options);
        if (refused !== null) {
          reject(refused);
          return;
        }
        const opened: number[] = [];
        let child: ChildProcess;
        try {
          const stdio: StdioOptions = [
            options.input === undefined ? 'ignore' : 'pipe',
            appendTo(options.stdoutTo, opened),
            appendTo(options.stderrTo, opened),
          ];
          // detached: setsid(), a session of its own, so no SIGHUP from this process's terminal.
          child = spawn(command, args, {
            cwd: options.cwd,
            env: options.env,
            detached: true,
            stdio,
          });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        } finally {
          // The child has its own copies once spawn returned (fork and exec happen inside it).
          for (const fd of opened) {
            closeSync(fd);
          }
        }
        const exited = new Promise<{ code: number | null; signal: string | null }>((done) => {
          child.on('exit', (code, signal) => {
            done({ code, signal });
          });
        });
        let started = false;
        child.on('error', (error) => {
          if (!started) {
            reject(error); // ENOENT: the program or the working directory does not exist
          }
        });
        child.once('spawn', () => {
          started = true;
          child.unref();
          resolve({ pid: child.pid ?? 0, exited });
        });
        if (options.input !== undefined && child.stdin !== null) {
          const stdin = child.stdin as Socket;
          stdin.on('error', () => {}); // a child that does not read closes the pipe: not our error
          stdin.end(options.input);
          stdin.unref();
        }
      });
    },
    signal(pid, signal) {
      assertProcessId(pid);
      if (pid > MAX_PID) {
        return false; // no process has it, and process.kill would throw a TypeError
      }
      try {
        process.kill(pid, signal);
        return true;
      } catch (error) {
        if (errorCode(error) === 'ESRCH') {
          return false;
        }
        throw error;
      }
    },
  };
}

/** How much may wait for a child that does not read its stdin before `write` says `full`. */
const MAX_INPUT_WAITING = 1024 * 1024;
/** How much of a child's stderr is kept: its end. */
const STDERR_TAIL_BYTES = 4096;

const LF = 0x0a;
const CR = 0x0d;

/** The last STDERR_TAIL_BYTES as text, not starting inside a character. */
function tailText(tail: Buffer): string {
  let start = Math.max(0, tail.length - STDERR_TAIL_BYTES);
  if (start > 0) {
    while (start < tail.length && ((tail[start] ?? 0) & 0xc0) === 0x80) start++;
  }
  return tail.toString('utf8', start);
}

/**
 * Cuts a stream of bytes into lines, over bytes, so that no character is split between two chunks.
 * `take` returns how much of the chunk it used: less than all once `stopped()`.
 */
function lineCutter(options: {
  maxLineBytes: number;
  onLine: (line: string) => void;
  onLongLine: () => void;
  stopped: () => boolean;
}): { take(chunk: Buffer): number; end(): void } {
  let parts: Buffer[] = [];
  let size = 0;
  /** Inside a line that was told as too long. */
  let skipping = false;
  const tooLong = (): void => {
    parts = [];
    size = 0;
    options.onLongLine();
  };
  const finish = (): void => {
    if (skipping) {
      skipping = false;
      return;
    }
    let line = Buffer.concat(parts);
    if (line.at(-1) === CR) line = line.subarray(0, -1);
    if (line.length > options.maxLineBytes) {
      tooLong();
      return;
    }
    parts = [];
    size = 0;
    options.onLine(line.toString('utf8'));
  };
  return {
    take(chunk) {
      let at = 0;
      while (at < chunk.length && !options.stopped()) {
        const end = chunk.indexOf(LF, at);
        const piece = chunk.subarray(at, end === -1 ? chunk.length : end);
        at += piece.length;
        if (!skipping) {
          parts.push(piece);
          size += piece.length;
          // One more than the limit may still be a line's `\r`.
          if (size > options.maxLineBytes + 1) {
            skipping = true;
            tooLong();
          }
        }
        if (end !== -1) {
          at++;
          finish();
        }
      }
      return at;
    },
    end() {
      if (size > 0 || skipping) finish();
    },
  };
}

function realPipes(guard: StartGuard): Pipes {
  return {
    start(command, args, options) {
      return new Promise<Piped>((resolve, reject) => {
        const refused = guard(command, options);
        if (refused !== null) {
          reject(refused);
          return;
        }
        // detached: setsid(), so the child leads a group that a signal can reach as a whole.
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        // ENOENT, EACCES …; without a file descriptor left (EMFILE) the child has no streams either.
        child.on('error', reject);
        if (child.pid === undefined) return;
        const { pid, stdin, stdout, stderr } = child;
        const alive = (): boolean => child.exitCode === null && child.signalCode === null;
        const killGroup = (): void => {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // ESRCH: nobody is left in it.
          }
        };

        let paused = false;
        const lines = lineCutter({ ...options, stopped: () => paused });
        const read = (chunk: Buffer): void => {
          const used = lines.take(chunk);
          if (used < chunk.length) stdout.unshift(chunk.subarray(used)); // for after resume()
        };
        let errors: Buffer = Buffer.alloc(0);

        let wasFull = false;
        let drained = (): void => {};
        // A child that does not read its input closes the pipe: EPIPE is not an error of ours.
        stdin.on('error', () => {});
        stdin.on('drain', () => {
          if (wasFull) {
            wasFull = false;
            drained();
          }
        });

        child.once('spawn', () => {
          stdout.on('data', read);
          stderr.on('data', (chunk: Buffer) => {
            // Four bytes more than are shown: a character may begin before the cut.
            errors = Buffer.concat([errors, chunk]).subarray(-(STDERR_TAIL_BYTES + 4));
          });
          child.once('exit', (code, signal) => {
            // At once: while a member of the group is left, the kernel gives its number to nobody.
            killGroup();
            const end = (): void => {
              clearTimeout(timer);
              child.off('close', end);
              stdout.off('data', read);
              stdout.destroy();
              stderr.destroy();
              lines.end();
              options.onEnd({ code, signal, stderrTail: tailText(errors) });
            };
            // Something in a session of its own may hold the pipes: not waited for longer.
            const timer = setTimeout(end, PIPE_GRACE_MS);
            child.once('close', end);
            paused = false;
            stdout.resume();
          });
          resolve({
            pid,
            write(line) {
              if (!alive() || !stdin.writable) return 'ended';
              if (stdin.writableLength > MAX_INPUT_WAITING) {
                wasFull = true;
                return 'full';
              }
              stdin.write(`${line}\n`);
              return 'ok';
            },
            onDrain(callback) {
              drained = callback;
            },
            pause() {
              if (!alive()) return;
              paused = true;
              stdout.pause();
            },
            resume() {
              paused = false;
              stdout.resume();
            },
            kill() {
              if (alive()) killGroup();
            },
          });
        });
      });
    },
  };
}

/** A JSON answer as its value, other text as the text, nothing as null. */
function answerBody(text: string): unknown {
  if (text === '') {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function realNet(): Net {
  return {
    listenHttp(where, handlers) {
      return new Promise((resolve, reject) => {
        const server = createServer();
        const sockets = new Set<Duplex>();
        server.on('connection', (socket: Duplex) => {
          sockets.add(socket);
          socket.once('close', () => {
            sockets.delete(socket);
          });
        });
        server.on('request', handlers.request);
        if (handlers.upgrade !== undefined) {
          server.on('upgrade', handlers.upgrade);
        }
        server.once('error', reject);
        server.once('listening', () => {
          server.off('error', reject);
          server.on('error', () => {}); // a failed accept must not end the process
          const address = server.address();
          resolve({
            port: typeof address === 'object' && address !== null ? address.port : 0,
            close: () =>
              new Promise<void>((done) => {
                server.close(() => {
                  done();
                });
                for (const socket of sockets) {
                  socket.destroy();
                }
              }),
          });
        });
        if ('path' in where) {
          // The socket is created by bind() inside listen(): with this umask it has mode 0o600 from
          // its first moment.
          const umask = process.umask(0o177);
          try {
            server.listen(where.path);
          } finally {
            process.umask(umask);
          }
        } else {
          server.listen(where.port, '127.0.0.1'); // loopback only (principle 8), whatever was passed
        }
      });
    },
    connectUnix(path) {
      return new Promise((resolve, reject) => {
        const socket = createConnection({ path });
        const fail = (error: Error): void => {
          socket.destroy();
          reject(error);
        };
        socket.once('error', fail);
        socket.once('connect', () => {
          socket.off('error', fail);
          resolve(socket);
        });
      });
    },
    requestUnix(path, request) {
      const { timeoutMs, signal } = request;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_TIMER_MS) {
        // Node would wait 1 ms for such a timer: refused as Clock.after refuses it.
        return Promise.reject(
          new RangeError(`not a whole number of milliseconds a timer can wait: ${timeoutMs}`),
        );
      }
      if (signal?.aborted === true) {
        return Promise.reject(abortError('request')); // nothing is sent
      }
      return new Promise((resolve, reject) => {
        const payload = request.body === undefined ? undefined : JSON.stringify(request.body);
        const headers: Record<string, string> =
          payload === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(payload)),
              };
        const req = httpRequest({
          socketPath: path,
          method: request.method,
          path: request.path,
          headers,
          agent: false,
        });
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const abort = (): void => {
          fail(abortError('request'));
        };
        const fail = (error: unknown): void => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            req.destroy();
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        const succeed = (answer: { status: number; body: unknown }): void => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            resolve(answer);
          }
        };
        signal?.addEventListener('abort', abort, { once: true });
        const arm = (): void => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            fail(withCode(`no answer on ${path} within ${request.timeoutMs} ms`, 'ETIMEDOUT'));
          }, request.timeoutMs);
        };
        arm();
        req.on('error', fail);
        req.on('response', (res) => {
          const { onLine } = request;
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            text += chunk;
            if (onLine === undefined) {
              return;
            }
            arm(); // a stream that keeps coming is not cut off
            try {
              for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n')) {
                const line = text.slice(0, end);
                text = text.slice(end + 1);
                onLine(line);
              }
            } catch (error) {
              fail(error);
            }
          });
          res.on('end', () => {
            if (onLine === undefined) {
              succeed({ status: res.statusCode ?? 0, body: answerBody(text) });
              return;
            }
            try {
              if (text !== '') {
                onLine(text);
              }
              succeed({ status: res.statusCode ?? 0, body: null });
            } catch (error) {
              fail(error);
            }
          });
          res.on('close', () => {
            if (!res.complete) {
              fail(withCode(`the answer on ${path} was cut off`, 'ECONNRESET'));
            }
          });
        });
        req.end(payload);
      });
    },
  };
}

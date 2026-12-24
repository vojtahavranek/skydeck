/**
 * Watching a session that runs in another terminal (S2 7.11): when that terminal is a tmux pane,
 * a keeper runs a read-only tmux client on a session grouped with the pane's, so the window shows
 * it as it is. The page names only the session; the server finds the pane from the session's
 * terminal device and chooses the program and its arguments (S2 15.1). Nothing typed reaches it
 * (the client is read-only, and the registry drops a watch's input), the pane keeps its size
 * (`ignore-size`), and the developer's own clients keep their window (the grouped session has a
 * current window of its own). It ends with Stop, with its tmux session, when its session no longer
 * runs elsewhere, when the session's pane is not in the window it shows any more (`settle`), or when
 * the server is stopped for good (`endAll`).
 */
import { delimiter, join } from 'node:path';

import type { Files, Platform } from '../platform/types.ts';
import { shellEnvironment } from './env.ts';
import { KEEPER_PROTOCOL } from './frames.ts';
import type { KeeperExit, WatchSpec } from './frames.ts';
import type { RuntimeFiles } from './runtime.ts';
import { START_BY_NS, sizeOf, waitForStart } from './shells.ts';
import { KeeperStartError } from './terminals.ts';
import type { Registry } from './terminals.ts';

const ID_BYTES = 6;
/** The names of the grouped sessions skydeck makes; never a pane to watch. */
export const WATCH_SESSION_PREFIX = 'skydeck-watch-';
const LIST_TIMEOUT_MS = 3000;
const LIST_OUTPUT_BYTES = 256 * 1024;
/** Fields parted by `:`, which no tmux session name holds (a tab is printed as `_` without a
 *  UTF-8 locale). */
export const PANE_FORMAT =
  '#{pane_tty}:#{session_id}:#{window_id}:#{window_active}:#{window_index}:#{pane_index}:#{session_name}';
const LIST_PANES = ['-N', '-u', 'list-panes', '-a', '-F', PANE_FORMAT];
/** The first tmux with `new-session -f` and `-N`. */
const TMUX_NEEDED = { major: 3, minor: 2 } as const;

export const WATCH_OPEN_TEXTS = {
  stopping: "the window's server is stopping",
  notElsewhere: 'this session is not running in another terminal',
  noTty: 'skydeck cannot tell which terminal this session runs in',
  noTmux: 'tmux is not installed where skydeck runs; only a session in tmux can be watched',
  notPane:
    "this session's terminal is not a tmux pane that skydeck can reach; only a session in tmux can be watched",
  noAnswer: `tmux did not answer within ${LIST_TIMEOUT_MS / 1000} seconds; try again`,
  went: "this session's tmux pane was closed or moved while the watch was opening; try again",
  didNotStart: 'the watch did not start',
  notWithin: 'the watch did not start within 5 seconds',
  gone: 'its session no longer runs in another terminal',
  paneGone: "its session's tmux pane is no longer in the window the watch shows",
  stopped: 'the watch is stopped',
} as const;

/**
 * The refusal of a tmux that is too old, from what `tmux -V` printed (`tmux 3.1c`); null for one
 * that is new enough, and for a text that names no release (`tmux next-3.5`, `tmux openbsd-7.4`):
 * such a tmux is not refused for that.
 */
export function tooOldTmux(versionText: string): string | null {
  const match = /^tmux ([0-9]+)\.([0-9]+)[a-z]?$/.exec(versionText.trim());
  if (match === null) return null;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  const enough =
    major > TMUX_NEEDED.major || (major === TMUX_NEEDED.major && minor >= TMUX_NEEDED.minor);
  return enough
    ? null
    : `watching needs tmux ${TMUX_NEEDED.major}.${TMUX_NEEDED.minor} or newer; this one is ${match[0].slice(5)}`;
}

/** The first executable `tmux` in the absolute folders of `path`, or null. */
export function tmuxProgram(path: string | undefined, files: Pick<Files, 'stat'>): string | null {
  for (const dir of (path ?? '').split(delimiter)) {
    if (!dir.startsWith('/')) continue;
    const file = join(dir, 'tmux');
    try {
      const info = files.stat(file);
      if (info !== null && info.kind === 'file' && (info.mode & 0o111) !== 0) return file;
    } catch {
      continue;
    }
  }
  return null;
}

/** One line of `tmux list-panes -a -F PANE_FORMAT`: a pane, once for each session that has it. */
interface PaneLine {
  tty: string;
  sessionId: string;
  windowId: string;
  /** Its window is the current one of the session. */
  active: boolean;
  windowIndex: string;
  paneIndex: string;
  sessionName: string;
}

const PANE_LINE = /^([^:]*):(\$[0-9]+):(@[0-9]+):([01]):([0-9]+):([0-9]+):(.+)$/;

function paneLines(stdout: string): PaneLine[] {
  return stdout.split('\n').flatMap((line) => {
    const match = PANE_LINE.exec(line);
    if (match === null) return [];
    const [, tty = '', sessionId = '', windowId = '', current, windowIndex = '', paneIndex = ''] =
      match;
    const active = current === '1';
    const sessionName = match[7] ?? '';
    return [{ tty, sessionId, windowId, active, windowIndex, paneIndex, sessionName }];
  });
}

const isWatchSession = (line: PaneLine): boolean =>
  line.sessionName.startsWith(WATCH_SESSION_PREFIX);

export interface Pane {
  /** tmux's id of the pane's session (`$3`): exact, where a name would match as a prefix. */
  sessionId: string;
  /** tmux's id of its window (`@5`): it stays the window's when windows are renumbered. */
  windowId: string;
  /** `<session name>:<window>.<pane>`, for the page's bar. */
  target: string;
}

/**
 * The pane whose terminal device is `tty`, from `tmux list-panes -a -F PANE_FORMAT`; a session
 * skydeck grouped for a watch is skipped (it repeats the panes of the windows it shares).
 */
export function paneOfTty(stdout: string, tty: string): Pane | null {
  const line = paneLines(stdout).find((one) => one.tty === tty && !isWatchSession(one));
  if (line === undefined) return null;
  const { sessionId, windowId, windowIndex, paneIndex, sessionName } = line;
  return { sessionId, windowId, target: `${sessionName}:${windowIndex}.${paneIndex}` };
}

/**
 * Whether the watch's own session `name` shows the window that holds the pane of `tty`, and that
 * pane is still in a session of the user's: a session killed by its user lives on in the watch's.
 */
export function showsPaneOf(stdout: string, name: string, tty: string): boolean {
  const lines = paneLines(stdout);
  const shown = lines.find((one) => one.sessionName === name && one.active);
  return (
    shown !== undefined &&
    lines.some((one) => one.tty === tty && !isWatchSession(one) && one.windowId === shown.windowId)
  );
}

/**
 * The tmux client a watch's keeper runs: a session grouped with the pane's, attached read-only
 * and without a say in the window's size, that goes when the client does, showing the pane's
 * window. No pane is selected: the active pane is the window's, shared with the developer.
 * `has-session` comes first: with the session or its window gone tmux stops there, where
 * `new-session` alone would make a session of its own; `-N` starts no server. The client ends with
 * its session whatever the user's `detach-on-destroy` says (off, tmux would show it another of the
 * user's sessions), and is told that its terminal takes UTF-8 (`-u`) whatever the locale.
 */
export function watchArgv(pane: Pane, name: string): string[] {
  return [
    ...['tmux', '-N', '-u', 'has-session', '-t', `${pane.sessionId}:${pane.windowId}`],
    ...[';', 'new-session', '-t', pane.sessionId, '-s', name, '-f', 'read-only,ignore-size'],
    ...[';', 'set-option', '-t', `=${name}:`, 'detach-on-destroy', 'on'],
    ...[';', 'set-option', '-t', `=${name}:`, 'destroy-unattached', 'on'],
    ...[';', 'select-window', '-t', `=${name}:${pane.windowId}`],
  ];
}

export interface WatchesDeps {
  registry: Pick<
    Registry,
    'watches' | 'spawnWatch' | 'start' | 'endWatch' | 'nextOpenedNs' | 'onChange'
  >;
  files: RuntimeFiles;
  platform: Platform;
  /** The server's environment, cleaned (`serverEnvironment`). */
  serverEnv: Readonly<Record<string, string>>;
  coreSoft: string | null;
  build: string;
  log(line: string): void;
  stopping(): boolean;
  /** How long after its T an end counts as "at once" (the server: `ENDED_AT_ONCE_MS`). */
  endedAtOnceMs: number;
  /** The sessions that run in another terminal, with that terminal's device (tick.ts). */
  elsewhere(): ReadonlyMap<string, { pid: number; tty: string | null }>;
  /** The size a new terminal starts at: the focused page's area. */
  firstSize(): { cols: number; rows: number };
}

export interface Watches {
  /** Opens a watch of `sessionId`; `{ ok: true }` also when one runs already. */
  open(sessionId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Ends the watch `termId` (nothing for another id). */
  stop(termId: string): void;
  /**
   * Ends every watch, and refuses to open one from then on (`POST /end-watches`: the server is
   * about to stop for good). How many it ended.
   */
  endAll(): number;
  /** The keepers left running are found: ends the watches among them once `endAll` was called. */
  found(): void;
  /**
   * The end rule, at every refresh: a watch whose session is not elsewhere at two settles in a row
   * is ended (the first refresh after a restart may not tell yet), and so is one whose session's
   * pane is not in the window it shows at two looks in a row. The look is a `list-panes`, started
   * here and not waited for: one at a time, none without a watch; one that failed or did not
   * answer in time tells nothing.
   */
  settle(): void;
}

const failureKind = (error: unknown): string => (error as Error)?.name ?? 'error';

export function createWatches(deps: WatchesDeps): Watches {
  const { registry, platform } = deps;
  const clock = platform.clock;
  const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });
  const missing = new Set<string>();
  /** The watches whose last look did not find their pane. */
  const unseen = new Set<string>();
  let looking = false;
  let over = false;
  /** No watch is opened any more. */
  const closed = (): boolean => over || deps.stopping();
  const environment = (): Record<string, string> =>
    shellEnvironment(deps.serverEnv, { cwd: '/', interop: null, sessionHint: false });

  /** What tmux printed, or how it did not: no answer in time, or a failure (no server too). */
  async function ask(
    tmux: string,
    env: Record<string, string>,
    args: readonly string[],
  ): Promise<{ stdout: string } | 'late' | 'failed'> {
    try {
      const answer = await platform.runner.run(tmux, args, {
        cwd: '/',
        env,
        timeoutMs: LIST_TIMEOUT_MS,
        maxOutputBytes: LIST_OUTPUT_BYTES,
      });
      if (answer.timedOut) return 'late';
      return answer.code === 0 ? { stdout: answer.stdout } : 'failed';
    } catch {
      return 'failed';
    }
  }

  /** One look at the watches that run now (`settle`). */
  async function look(): Promise<void> {
    const watches = registry.watches().filter((one) => one.program !== null);
    if (watches.length === 0) return;
    const env = environment();
    const tmux = tmuxProgram(env['PATH'], platform.files);
    if (tmux === null) return;
    const listed = await ask(tmux, env, LIST_PANES);
    if (typeof listed === 'string' || deps.stopping()) return;
    // A list cut off at the limit may lack the very pane: it tells nothing.
    if (Buffer.byteLength(listed.stdout) >= LIST_OUTPUT_BYTES - 4) return;
    for (const { id, sessionId } of watches) {
      const tty = deps.elsewhere().get(sessionId)?.tty ?? null;
      if (tty === null) continue; // the other half of the end rule judges it
      if (showsPaneOf(listed.stdout, `${WATCH_SESSION_PREFIX}${id}`, tty)) unseen.delete(id);
      else if (unseen.has(id)) registry.endWatch(id, WATCH_OPEN_TEXTS.paneGone);
      else unseen.add(id);
    }
  }
  function endEvery(): number {
    const watches = registry.watches();
    for (const { id } of watches) registry.endWatch(id, WATCH_OPEN_TEXTS.stopping);
    return watches.length;
  }
  const running = (sessionId: string): boolean =>
    registry.watches().some((one) => one.sessionId === sessionId);

  return {
    async open(sessionId) {
      if (closed()) return refuse(WATCH_OPEN_TEXTS.stopping);
      const where = deps.elsewhere().get(sessionId);
      if (where === undefined) return refuse(WATCH_OPEN_TEXTS.notElsewhere);
      if (where.tty === null) return refuse(WATCH_OPEN_TEXTS.noTty);
      if (running(sessionId)) return { ok: true };
      const env = environment();
      const tmux = tmuxProgram(env['PATH'], platform.files);
      if (tmux === null) return refuse(WATCH_OPEN_TEXTS.noTmux);
      const version = await ask(tmux, env, ['-V']);
      if (version === 'late') return refuse(WATCH_OPEN_TEXTS.noAnswer);
      const tooOld = version === 'failed' ? null : tooOldTmux(version.stdout);
      if (tooOld !== null) return refuse(tooOld);
      const listed = await ask(tmux, env, LIST_PANES);
      if (listed === 'late') return refuse(WATCH_OPEN_TEXTS.noAnswer);
      const pane = listed === 'failed' ? null : paneOfTty(listed.stdout, where.tty);
      if (pane === null) return refuse(WATCH_OPEN_TEXTS.notPane);
      if (closed()) return refuse(WATCH_OPEN_TEXTS.stopping);
      if (running(sessionId)) return { ok: true };
      const id = Buffer.from(platform.randomBytes(ID_BYTES)).toString('hex');
      const spec: WatchSpec = {
        protocol: KEEPER_PROTOCOL,
        id,
        socket: deps.files.termSock(id),
        ...sizeOf(deps.firstSize()),
        cwd: '/',
        file: tmux,
        argv: watchArgv(pane, `${WATCH_SESSION_PREFIX}${id}`),
        env,
        startBy: String(clock.nowNs() + START_BY_NS),
        lock: null,
        coreSoft: deps.coreSoft,
        meta: {
          kind: 'watch',
          sessionId,
          target: pane.target,
          openedNs: String(registry.nextOpenedNs()),
          build: deps.build,
          dir: '/',
        },
      };
      let resolveEnded: (exit: KeeperExit) => void = () => {};
      let ranAndEnded = false;
      const ended = new Promise<KeeperExit>((resolve) => {
        resolveEnded = resolve;
      });
      try {
        await registry.spawnWatch(spec, (exit) => {
          ranAndEnded = exit.notStarted === null;
          resolveEnded(exit);
        });
      } catch (error) {
        const kind = error instanceof KeeperStartError ? error.kind : failureKind(error);
        deps.log(`session ${sessionId}: no watch was opened (${kind})`);
        return refuse((error as Error)?.message ?? WATCH_OPEN_TEXTS.didNotStart);
      }
      deps.log(`terminal ${id}: a watch of session ${sessionId} is opened`);
      registry.start(id);
      const answer = await waitForStart(
        { clock, endedAtOnceMs: deps.endedAtOnceMs, onChange: registry.onChange },
        () => registry.watches().find((one) => one.id === id),
        ended,
        { what: 'watch', ...WATCH_OPEN_TEXTS },
      );
      if (answer.ok) return answer;
      if (closed()) return refuse(WATCH_OPEN_TEXTS.stopping);
      deps.log(`terminal ${id}: the watch did not open (${answer.error})`);
      if (ranAndEnded) {
        // tmux itself refused: said in plain words when the pane is not where it was.
        const again = await ask(tmux, env, LIST_PANES);
        const now = typeof again === 'string' ? null : paneOfTty(again.stdout, where.tty);
        const same = now?.sessionId === pane.sessionId && now.windowId === pane.windowId;
        if (again !== 'late' && !same) return refuse(WATCH_OPEN_TEXTS.went);
      }
      return answer;
    },
    stop(termId) {
      registry.endWatch(termId, WATCH_OPEN_TEXTS.stopped);
    },
    endAll() {
      over = true;
      return endEvery();
    },
    found() {
      if (over) endEvery();
    },
    settle() {
      const elsewhere = deps.elsewhere();
      const watches = registry.watches();
      for (const seen of [missing, unseen]) {
        for (const id of seen) {
          if (!watches.some((watch) => watch.id === id)) seen.delete(id);
        }
      }
      for (const watch of watches) {
        if (elsewhere.has(watch.sessionId)) missing.delete(watch.id);
        else if (missing.has(watch.id)) registry.endWatch(watch.id, WATCH_OPEN_TEXTS.gone);
        else missing.add(watch.id);
      }
      if (looking || deps.stopping()) return;
      looking = true;
      void look()
        .catch((error: unknown) => {
          deps.log(`watches: a look at tmux failed (${failureKind(error)})`);
        })
        .finally(() => {
          looking = false;
        });
    },
  };
}

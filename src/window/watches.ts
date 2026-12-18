/**
 * Watching a session that runs in another terminal (S2 7.11): when that terminal is a tmux pane,
 * a keeper runs a read-only tmux client on a session grouped with the pane's, so the window shows
 * it as it is. The page names only the session; the server finds the pane from the session's
 * terminal device and chooses the program and its arguments (S2 15.1). Nothing typed reaches it
 * (the client is read-only, and the registry drops a watch's input), the pane keeps its size
 * (`ignore-size`), and the developer's own clients keep their window (the grouped session has a
 * current window of its own). It ends with Stop, with its tmux session, or when its session no
 * longer runs elsewhere (`settle`).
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
  '#{pane_tty}:#{session_id}:#{window_index}:#{pane_index}:#{session_name}';

export const WATCH_OPEN_TEXTS = {
  stopping: "the window's server is stopping",
  notElsewhere: 'this session is not running in another terminal',
  noTty: 'skydeck cannot tell which terminal this session runs in',
  noTmux: 'tmux is not installed where skydeck runs; only a session in tmux can be watched',
  notPane:
    "this session's terminal is not a tmux pane that skydeck can reach; only a session in tmux can be watched",
  didNotStart: 'the watch did not start',
  notWithin: 'the watch did not start within 5 seconds',
  gone: 'its session no longer runs in another terminal',
  stopped: 'the watch is stopped',
} as const;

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

export interface Pane {
  /** tmux's id of the pane's session (`$3`): exact, where a name would match as a prefix. */
  sessionId: string;
  windowIndex: string;
  /** `<session name>:<window>.<pane>`, for the page's bar. */
  target: string;
}

/**
 * The pane whose terminal device is `tty`, from `tmux list-panes -a -F PANE_FORMAT`; a session
 * skydeck grouped for a watch is skipped (it repeats the panes of the windows it shares). The name
 * is the last field.
 */
export function paneOfTty(stdout: string, tty: string): Pane | null {
  for (const line of stdout.split('\n')) {
    const [paneTty, sessionId, windowIndex, paneIndex, ...name] = line.split(':');
    const sessionName = name.join(':');
    if (
      paneTty !== tty ||
      sessionId === undefined ||
      !/^\$[0-9]+$/.test(sessionId) ||
      windowIndex === undefined ||
      !/^[0-9]+$/.test(windowIndex) ||
      paneIndex === undefined ||
      !/^[0-9]+$/.test(paneIndex) ||
      sessionName === '' ||
      sessionName.startsWith(WATCH_SESSION_PREFIX)
    ) {
      continue;
    }
    return { sessionId, windowIndex, target: `${sessionName}:${windowIndex}.${paneIndex}` };
  }
  return null;
}

/**
 * The tmux client a watch's keeper runs: a session grouped with the pane's, attached read-only
 * and without a say in the window's size, that goes when the client does, showing the pane's
 * window. No pane is selected: the active pane is the window's, shared with the developer.
 */
export function watchArgv(pane: Pane, name: string): string[] {
  return [
    'tmux',
    'new-session',
    '-t',
    pane.sessionId,
    '-s',
    name,
    '-f',
    'read-only,ignore-size',
    ';',
    'set-option',
    '-t',
    `=${name}:`,
    'destroy-unattached',
    'on',
    ';',
    'select-window',
    '-t',
    `=${name}:${pane.windowIndex}`,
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
  /** The end rule: a watch whose session is not elsewhere at two settles in a row is ended (the
   *  first refresh after a restart may not tell yet). */
  settle(): void;
}

const failureKind = (error: unknown): string => (error as Error)?.name ?? 'error';

export function createWatches(deps: WatchesDeps): Watches {
  const { registry, platform } = deps;
  const clock = platform.clock;
  const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });
  const missing = new Set<string>();
  const running = (sessionId: string): boolean =>
    registry.watches().some((one) => one.sessionId === sessionId);

  return {
    async open(sessionId) {
      if (deps.stopping()) return refuse(WATCH_OPEN_TEXTS.stopping);
      const where = deps.elsewhere().get(sessionId);
      if (where === undefined) return refuse(WATCH_OPEN_TEXTS.notElsewhere);
      if (where.tty === null) return refuse(WATCH_OPEN_TEXTS.noTty);
      if (running(sessionId)) return { ok: true };
      const env = shellEnvironment(deps.serverEnv, { cwd: '/', interop: null, sessionHint: false });
      const tmux = tmuxProgram(env['PATH'], platform.files);
      if (tmux === null) return refuse(WATCH_OPEN_TEXTS.noTmux);
      let panes: string;
      try {
        const listed = await platform.runner.run(tmux, ['list-panes', '-a', '-F', PANE_FORMAT], {
          cwd: '/',
          env,
          timeoutMs: LIST_TIMEOUT_MS,
          maxOutputBytes: LIST_OUTPUT_BYTES,
        });
        panes = listed.code === 0 ? listed.stdout : '';
      } catch {
        panes = '';
      }
      const pane = paneOfTty(panes, where.tty);
      if (pane === null) return refuse(WATCH_OPEN_TEXTS.notPane);
      if (deps.stopping()) return refuse(WATCH_OPEN_TEXTS.stopping);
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
      const ended = new Promise<KeeperExit>((resolve) => {
        resolveEnded = resolve;
      });
      try {
        await registry.spawnWatch(spec, resolveEnded);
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
      if (!answer.ok) deps.log(`terminal ${id}: the watch did not open (${answer.error})`);
      return answer;
    },
    stop(termId) {
      registry.endWatch(termId, WATCH_OPEN_TEXTS.stopped);
    },
    settle() {
      const elsewhere = deps.elsewhere();
      const watches = registry.watches();
      for (const id of missing) {
        if (!watches.some((watch) => watch.id === id)) missing.delete(id);
      }
      for (const watch of watches) {
        if (elsewhere.has(watch.sessionId)) missing.delete(watch.id);
        else if (missing.has(watch.id)) registry.endWatch(watch.id, WATCH_OPEN_TEXTS.gone);
        else missing.add(watch.id);
      }
    },
  };
}

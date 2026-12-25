/**
 * The window's panels while the server runs (S2 7.12): the list, turning one on and off, and the
 * program of each open one. A page has at most one panel open, and its program is run for that page
 * alone, by the connection's id: when the panel is closed, the page goes, the panel is no longer on
 * or the server stops, its whole process group gets SIGKILL. A page names a panel, never a program;
 * the program is read from the folder at the opening, and only one that is turned on is started.
 *
 * The program's lines are passed on, never kept or logged. The page answers each message that has
 * lines or a session (`got`) before the next one goes, at most one every GAP_MS; what comes
 * meanwhile is gathered, and above GATHER_BYTES the program's pipe is no longer read, so that a busy
 * program waits and nothing grows.
 */
import { join } from 'node:path';

import { readPage, readPanels } from '../panels/folder.ts';
import type { Panel } from '../panels/folder.ts';
import {
  forget,
  originOf,
  originText,
  readRecord,
  revOf,
  stateOf,
  turnOff,
  turnOn,
} from '../panels/record.ts';
import { nsFromMs } from '../platform/time.ts';
import type { Clock, Env, Files, Ns, Piped, PipedEnd, Pipes } from '../platform/types.ts';
import type { Store } from '../store/store.ts';
import { sanitize } from '../text/sanitize.ts';
import { failureKind } from './auth.ts';
import { shownPath } from './env-hint.ts';
import type { PanelMessage, PanelSession, PanelView, RowPayload } from './protocol.ts';

/** The longest line of a program that is passed on. */
export const MAX_LINE_BYTES = 256 * 1024;
/** What is gathered for the page before the program has to wait, as it goes out (JSON-escaped). */
export const GATHER_BYTES = 256 * 1024;
/** The least time between two messages with lines or a session to one page. */
export const GAP_MS = 50;
const NOTE_CHARACTERS = 80;
const STDERR_LINES = 10;
const STDERR_CHARACTERS = 200;

const CHANGED = 'this panel changed since it was shown; look again';
const GONE = 'this panel is no longer there';
const OFF = 'this panel is not turned on';
const CLOSED = 'the panel was closed';
const REVOKED = 'it was changed or updated; turn it on again';

export interface PanelsDeps {
  files: Files;
  store: Store;
  pipes: Pipes;
  clock: Pick<Clock, 'monotonicNs' | 'after'>;
  /** `<configDir>/panels`. */
  dir: string;
  homeDir: string;
  uid: number;
  /** The programs' environment: the server's copy. */
  env: Env;
  /** To the page with this connection id; false when it is gone. */
  send(pageId: string, message: PanelMessage): boolean;
  /** Must not throw. It gets a panel's name and the kind of a failure, never what a panel said. */
  log(line: string): void;
}

type Outcome = { ok: true } | { ok: false; error: string };

export interface Panels {
  /** How many the last scan found. */
  count(): number;
  /** The names and titles, sanitised, of those without a problem, as the last scan found them. */
  listed(): { name: string; title: string }[];
  /** The panels as they are now. */
  views(): PanelView[];
  /** Turns it on as `rev`, what the user was shown. */
  turnOn(name: string, rev: string): Outcome;
  /** Also ends it wherever it is open. */
  turnOff(name: string): void;
  /**
   * Opens the panel for the page, whose last one ends first, and starts its program. `off`: refused
   * since it is not turned on. A program that cannot start is told in a message, as one that ended.
   */
  open(
    pageId: string,
    name: string,
    run: number,
  ): Promise<
    { ok: true; html: string; title: string } | { ok: false; error: string; off: boolean }
  >;
  /** Nothing when the page's opening is another one. */
  close(pageId: string, run: number): void;
  /** `line`: the text of one JSON value, for the program. */
  input(pageId: string, run: number, line: string): void;
  /** The page's frame has handled a message. */
  got(pageId: string, run: number): void;
  /** The session the page shows now; told on only when it changed. */
  session(pageId: string, session: PanelSession | null): void;
  /** After each refresh: counts, ends what is no longer on, forgets folders that are gone. Never
   *  throws. */
  scan(): void;
  /** The page's connection ended. */
  gone(pageId: string): void;
  /** Ends every program; nothing opens from now on. */
  stop(): void;
}

/** One panel open in one page. */
interface Opening {
  readonly pageId: string;
  readonly run: number;
  readonly panel: Panel;
  piped: Piped | null;
  /** Closed or replaced: nothing of it reaches the page any more. */
  over: boolean;
  /** The kinds of note told already. */
  readonly told: Set<string>;
  readonly lines: { text: string; bytes: number }[];
  /** The bytes of `lines`. */
  waiting: number;
  paused: boolean;
  /** The session has to go to the page; to the program, once it reads again. */
  sessionForPage: boolean;
  sessionForProgram: boolean;
  /** Messages the page has not answered. */
  unanswered: number;
  sentAt: Ns | null;
  stopTimer: (() => void) | null;
}

/** What a panel is told of a row; null for none. */
export function panelSession(row: RowPayload | null): PanelSession | null {
  if (row === null) return null;
  return {
    id: row.id,
    title: row.title,
    folder: row.dir,
    group: row.group,
    state: row.starting ? 'starting' : row.state,
    prs: row.prs.map(({ url, number, title, level }) => ({ url, number, title, state: level })),
  };
}

const cut = (text: string, characters: number): string =>
  [...sanitize(text)].slice(0, characters).join('');

/** A word of a program as the user is shown it: what a terminal or the page would not draw is
 *  written out, since they agree to run exactly this. */
export const visible = (word: string): string =>
  word
    .toWellFormed()
    .replace(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
      (one) => `\\u{${(one.codePointAt(0) ?? 0).toString(16)}}`,
    );

function endText(end: PipedEnd): string {
  return `the program ended (${end.signal ?? `status ${end.code}`})`;
}

function lastLines(stderr: string): string[] {
  return stderr
    .split('\n')
    .map((line) => cut(line, STDERR_CHARACTERS).trimEnd())
    .filter((line) => line !== '')
    .slice(-STDERR_LINES);
}

function isJson(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

export function createPanels(deps: PanelsDeps): Panels {
  const { files, store, clock, log } = deps;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(deps.env)) if (value !== undefined) env[key] = value;

  /** The last look: what the next one compares files with. */
  let panels: Panel[] = [];
  /** Each page's one opening. */
  const openings = new Map<string, Opening>();
  /** The session each page shows, as JSON. */
  const sessions = new Map<string, string>();
  let stopped = false;
  let failing: string | null = null;

  const look = (): Panel[] => {
    panels = readPanels(files, deps.dir, deps.uid, panels);
    return panels;
  };
  const sessionOf = (opening: Opening): string => sessions.get(opening.pageId) ?? 'null';

  const tell = (opening: Opening, message: Omit<PanelMessage, 't' | 'run'>): void => {
    if (!opening.over) deps.send(opening.pageId, { t: 'panel', run: opening.run, ...message });
  };
  const note = (opening: Opening, kind: string, text: string): void => {
    if (opening.told.has(kind)) return;
    opening.told.add(kind);
    tell(opening, { note: text });
  };

  // --- to the page --------------------------------------------------------------------------------

  /** Takes what goes out next: the session when it changed, and lines up to GATHER_BYTES, or `all`. */
  const take = (opening: Opening, all = false): Pick<PanelMessage, 'session' | 'lines'> => {
    const message: Pick<PanelMessage, 'session' | 'lines'> = {};
    if (opening.sessionForPage) {
      opening.sessionForPage = false;
      message.session = JSON.parse(sessionOf(opening)) as PanelSession | null;
    }
    let count = 0;
    let bytes = 0;
    for (const line of opening.lines) {
      if (!all && count > 0 && bytes + line.bytes > GATHER_BYTES) break;
      count++;
      bytes += line.bytes;
    }
    if (count > 0) {
      message.lines = opening.lines.splice(0, count).map((line) => line.text);
      opening.waiting -= bytes;
    }
    return message;
  };

  const sendNext = (opening: Opening): void => {
    if (opening.over || opening.unanswered > 0 || opening.stopTimer !== null) return;
    if (!opening.sessionForPage && opening.lines.length === 0) return;
    const now = clock.monotonicNs();
    const due = opening.sentAt === null ? now : opening.sentAt + nsFromMs(GAP_MS);
    if (now < due) {
      const waitMs = Number((due - now + 999_999n) / 1_000_000n);
      opening.stopTimer = clock.after(waitMs, () => {
        opening.stopTimer = null;
        sendNext(opening);
      });
      return;
    }
    opening.unanswered++;
    opening.sentAt = now;
    tell(opening, take(opening));
    if (opening.paused && opening.waiting <= GATHER_BYTES) {
      opening.paused = false;
      opening.piped?.resume();
    }
  };

  const onLine = (opening: Opening, line: string): void => {
    if (opening.over || line.trim() === '') return;
    if (!isJson(line)) {
      const start = cut(line.slice(0, 1024), NOTE_CHARACTERS);
      note(opening, 'not-json', `a line that is not JSON was left out: ${start}`);
      return;
    }
    const bytes = Buffer.byteLength(JSON.stringify(line));
    opening.lines.push({ text: line, bytes });
    opening.waiting += bytes;
    if (opening.waiting > GATHER_BYTES && !opening.paused) {
      opening.paused = true;
      opening.piped?.pause();
    }
    sendNext(opening);
  };

  /** The program is over, or never ran: said at once, with every line that still waits. */
  const ended = (opening: Opening, text: string, lines: string[]): void => {
    if (opening.over) return;
    opening.piped = null;
    opening.stopTimer?.();
    opening.stopTimer = null;
    const last = take(opening, true);
    if (last.session !== undefined || last.lines !== undefined) opening.unanswered++;
    tell(opening, { ...last, ended: { text, lines } });
  };

  // --- to the program -----------------------------------------------------------------------------

  const sessionToProgram = (opening: Opening): void => {
    if (opening.piped === null) return;
    const wrote = opening.piped.write(`{"type":"session","session":${sessionOf(opening)}}`);
    opening.sessionForProgram = wrote === 'full';
  };

  // --- openings -----------------------------------------------------------------------------------

  /** Ends it for good; `text` is told to the page first. */
  const drop = (opening: Opening, text?: string): void => {
    if (text !== undefined) tell(opening, { ended: { text, lines: [] } });
    opening.over = true;
    opening.stopTimer?.();
    opening.stopTimer = null;
    opening.piped?.kill();
    opening.piped = null;
    if (openings.get(opening.pageId) === opening) openings.delete(opening.pageId);
  };
  const dropPage = (pageId: string): void => {
    const opening = openings.get(pageId);
    if (opening !== undefined) drop(opening);
  };
  const current = (pageId: string, run: number): Opening | null => {
    const opening = openings.get(pageId);
    return opening?.run === run ? opening : null;
  };

  const start = async (opening: Opening, words: readonly string[]): Promise<void> => {
    const [program = '', ...args] = words;
    const { name } = opening.panel;
    let piped: Piped;
    try {
      piped = await deps.pipes.start(program, args, {
        cwd: join(deps.dir, name),
        env,
        maxLineBytes: MAX_LINE_BYTES,
        onLine: (line) => {
          onLine(opening, line);
        },
        onLongLine: () => {
          note(opening, 'long', `a line longer than ${MAX_LINE_BYTES / 1024} KB was left out`);
        },
        onEnd: (end) => {
          if (!opening.over) log(`panel ${name}: its program ended`);
          ended(opening, endText(end), lastLines(end.stderrTail));
        },
      });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      log(`panel ${name}: its program could not be started (${failureKind(error)})`);
      const shown = `the program "${cut(visible(program), STDERR_CHARACTERS)}"`;
      ended(
        opening,
        code === 'ENOENT'
          ? `${shown} was not found; the window has the PATH its server started with`
          : `${shown} could not be started (${typeof code === 'string' ? sanitize(code) : 'unknown error'})`,
        [],
      );
      return;
    }
    if (opening.over) {
      piped.kill(); // closed while it started
      return;
    }
    log(`panel ${name}: its program was started`);
    opening.piped = piped;
    piped.onDrain(() => {
      if (opening.sessionForProgram) sessionToProgram(opening);
    });
    sessionToProgram(opening);
  };

  return {
    count: () => panels.length,

    listed: () =>
      panels
        .filter((panel) => panel.problem === null)
        .map(({ name, title }) => ({ name: sanitize(name), title: sanitize(title) })),

    views() {
      const record = readRecord(store);
      return look().map((panel) => {
        const entry = record.get(panel.name);
        const from = originOf(panel, entry);
        return {
          name: sanitize(panel.name),
          title: sanitize(panel.title),
          state: stateOf(panel, entry),
          rev: revOf(panel, from),
          program: panel.program?.map(visible) ?? null,
          folder: shownPath(join(deps.dir, panel.name), deps.homeDir),
          from: from === null ? null : sanitize(originText(from)),
          problem: panel.problem === null ? null : sanitize(panel.problem),
        };
      });
    },

    turnOn(name, rev) {
      const panel = look().find((one) => one.name === name);
      if (panel === undefined) return { ok: false, error: GONE };
      if (panel.problem !== null) return { ok: false, error: panel.problem };
      return turnOn(store, panel, rev) ? { ok: true } : { ok: false, error: CHANGED };
    },

    turnOff(name) {
      turnOff(store, name);
      for (const opening of [...openings.values()]) {
        if (opening.panel.name === name) drop(opening, 'it was turned off');
      }
    },

    async open(pageId, name, run) {
      dropPage(pageId);
      if (stopped) return { ok: false, error: "the window's server is stopping", off: false };
      const panel = look().find((one) => one.name === name);
      if (panel === undefined) return { ok: false, error: GONE, off: false };
      if (panel.problem !== null) return { ok: false, error: panel.problem, off: false };
      if (stateOf(panel, readRecord(store).get(name)) !== 'on') {
        return { ok: false, error: OFF, off: true };
      }
      const page = readPage(files, deps.dir, name);
      if ('problem' in page) return { ok: false, error: page.problem, off: false };
      const opening: Opening = {
        pageId,
        run,
        panel,
        piped: null,
        over: false,
        told: new Set(),
        lines: [],
        waiting: 0,
        paused: false,
        sessionForPage: true,
        sessionForProgram: false,
        unanswered: 0,
        sentAt: null,
        stopTimer: null,
      };
      openings.set(pageId, opening); // before the wait: a close or a page's end finds it
      if (panel.program !== null) await start(opening, panel.program);
      if (opening.over) return { ok: false, error: CLOSED, off: false };
      sendNext(opening);
      return { ok: true, html: page.html, title: sanitize(panel.title) };
    },

    close(pageId, run) {
      const opening = current(pageId, run);
      if (opening !== null) drop(opening);
    },

    input(pageId, run, line) {
      const opening = current(pageId, run);
      if (opening === null || opening.piped === null) return;
      // A line break in the text of a JSON value stands between its parts only: a space says the same.
      const message = line.replace(/[\r\n]/g, ' ');
      if (opening.piped.write(`{"type":"message","message":${message}}`) === 'full') {
        note(opening, 'full', 'the program does not read its input; a message was left out');
      }
    },

    got(pageId, run) {
      const opening = current(pageId, run);
      if (opening === null || opening.unanswered === 0) return;
      opening.unanswered--;
      sendNext(opening);
    },

    session(pageId, session) {
      const text = JSON.stringify(session);
      if (sessions.get(pageId) === text) return;
      sessions.set(pageId, text);
      const opening = openings.get(pageId);
      if (opening === undefined) return;
      opening.sessionForPage = true;
      sessionToProgram(opening);
      sendNext(opening);
    },

    scan() {
      try {
        const now = look();
        const record = readRecord(store);
        for (const opening of [...openings.values()]) {
          const { name } = opening.panel;
          const panel = now.find((one) => one.name === name);
          if (panel === undefined) drop(opening, GONE);
          else if (panel.problem !== null) drop(opening, panel.problem);
          else if (stateOf(panel, record.get(name)) !== 'on') drop(opening, REVOKED);
        }
        // Not every folder is listed (MAX_PANELS): only one that is not there is gone.
        const missing = [...record.keys()].filter(
          (name) =>
            !now.some((one) => one.name === name) && files.lstat(join(deps.dir, name)) === null,
        );
        if (missing.length > 0) forget(store, missing);
        failing = null;
      } catch (error) {
        const kind = failureKind(error);
        if (failing !== kind) log(`panels: the look failed (${kind})`);
        failing = kind;
      }
    },

    gone(pageId) {
      dropPage(pageId);
      sessions.delete(pageId);
    },

    stop() {
      stopped = true;
      for (const opening of [...openings.values()]) drop(opening);
    },
  };
}

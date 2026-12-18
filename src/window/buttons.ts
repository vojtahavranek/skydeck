/**
 * Status buttons (config.json `buttons`): the title bar draws what a configured program says —
 * a label, a colour, lines and actions — and runs the program again with an action on a click.
 * skydeck knows nothing of what the program watches; the program is the user's. It is run as a
 * ticket status command is (ticket-status.ts): as a list of words, never through a shell, stdin
 * closed, the user's home as its directory, the server's environment, with a time limit and at
 * most 16 KiB of each output read. `status` is run every `every` seconds by the server's timer
 * (server.ts) and once after each action; the page asks for the last answers with `act buttons`.
 */
import type { ButtonRule } from '../platform/config.ts';
import type { Env, RunOptions, Runner } from '../platform/types.ts';
import { sanitize } from '../text/sanitize.ts';
import type { ButtonColour, ButtonView } from './protocol.ts';

export const STATUS_MS = 10_000;
export const ACTION_MS = 180_000;
const OUTPUT_BYTES = 16_384;
const KILL_GRACE_MS = 2000;
const MAX_LINES = 40;
const MAX_ACTIONS = 6;
const MAX_TEXT = 200;
const COLOURS: readonly ButtonColour[] = ['green', 'yellow', 'red', 'grey'];
const ACTION_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface ButtonsDeps {
  rules: readonly ButtonRule[];
  runner: Runner;
  homeDir: string;
  env: Env;
  log: (line: string) => void;
}

export interface Buttons {
  views(): ButtonView[];
  /** Runs `status` of the button at `index` (the timer's and the tests'). */
  refresh(index: number): Promise<void>;
  /** Starts `action <id>` of the button at `index`; answers at once. */
  act(index: number, id: string): { ok: true } | { ok: false; error: string };
  /** The server stops: every program still running is ended, its process group with it. */
  stop(): void;
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** At most MAX_TEXT characters as a reader counts them (graphemes: an emoji with its joiners, a
 *  flag, a letter with its marks), so a cut never falls inside one. */
const clip = (value: unknown): string =>
  typeof value === 'string'
    ? Array.from(GRAPHEMES.segment(sanitize(value)), (part) => part.segment)
        .slice(0, MAX_TEXT)
        .join('')
    : '';

const colourOf = (value: unknown): ButtonColour | null =>
  COLOURS.find((one) => one === value) ?? null;

/** The last non-empty line of stdout as a JSON object, or null. */
function answerOf(stdout: string): Record<string, unknown> | null {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A status answer as the page draws it; what is not as described is left out. */
export function readStatus(
  name: string,
  stdout: string,
): Omit<ButtonView, 'busy' | 'notice'> & {
  notify: string;
} {
  const answer = answerOf(stdout);
  if (answer === null) {
    return {
      name,
      label: name,
      colour: 'grey',
      lines: [{ text: 'cannot read the state', colour: 'red', note: null }],
      actions: [],
      notify: '',
    };
  }
  const lines = Array.isArray(answer['lines']) ? answer['lines'].slice(0, MAX_LINES) : [];
  const actions = Array.isArray(answer['actions']) ? answer['actions'] : [];
  return {
    name,
    label: clip(answer['label']) || name,
    colour: colourOf(answer['color']) ?? 'grey',
    lines: lines.flatMap((line: unknown) =>
      typeof line === 'object' && line !== null
        ? [
            {
              text: clip((line as Record<string, unknown>)['text']),
              colour: colourOf((line as Record<string, unknown>)['color']),
              note: clip((line as Record<string, unknown>)['note']) || null,
            },
          ]
        : [],
    ),
    actions: actions
      .flatMap((action: unknown) => {
        const { id, label } = (action ?? {}) as Record<string, unknown>;
        return typeof id === 'string' && ACTION_ID.test(id)
          ? [{ id, label: clip(label) || id }]
          : [];
      })
      .slice(0, MAX_ACTIONS),
    notify: clip(answer['notify']),
  };
}

export function createButtons(deps: ButtonsDeps): Buttons {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(deps.env)) if (value !== undefined) env[key] = value;
  const views: ButtonView[] = deps.rules.map((rule) => ({
    name: rule.name,
    label: rule.name,
    colour: 'grey',
    lines: [],
    actions: [],
    busy: 'checking',
    notice: null,
  }));
  let seq = 0;
  const stopping = new AbortController();

  const run = async (index: number, args: string[], timeoutMs: number): Promise<string | null> => {
    const rule = deps.rules[index];
    if (rule === undefined) return null;
    const [program = '', ...words] = rule.command;
    const options: RunOptions = {
      cwd: deps.homeDir,
      timeoutMs,
      env,
      maxOutputBytes: OUTPUT_BYTES,
      // What the program started ends with it on a timeout or a stop (its own group); what it
      // started in a session of its own (a tunnel) is left running.
      newSession: true,
      killGroup: true,
      killGraceMs: KILL_GRACE_MS,
      signal: stopping.signal,
    };
    try {
      const result = await deps.runner.run(program, [...words, ...args], options);
      return result.stdout;
    } catch (error) {
      deps.log(`button ${rule.name}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const tell = (view: ButtonView, text: string): void => {
    if (text !== '') {
      seq += 1;
      view.notice = { seq, text };
    }
  };

  /** Per button, the `notify` of its last read: a read that repeats it tells nothing new. */
  const lastNotify = new Map<number, string>();
  const reading = new Set<number>();
  /** An action ended while a read ran: that read is drawn without its notice, and another follows. */
  const again = new Set<number>();
  const refresh = async (index: number, afterAction = false): Promise<void> => {
    const view = views[index];
    if (view === undefined) return;
    if (reading.has(index)) {
      if (afterAction) again.add(index);
      return;
    }
    reading.add(index);
    const out = await run(index, ['status'], STATUS_MS);
    reading.delete(index);
    const status = readStatus(view.name, out ?? '');
    const { notify, ...shown } = status;
    Object.assign(view, shown);
    if (view.busy === 'checking') view.busy = null;
    if (again.delete(index)) {
      void refresh(index);
      return;
    }
    if (notify !== lastNotify.get(index)) tell(view, notify);
    lastNotify.set(index, notify);
  };

  return {
    views: () => views.map((view) => ({ ...view })),
    stop: () => stopping.abort(),
    refresh,
    act(index, id) {
      const view = views[index];
      if (view === undefined) return { ok: false, error: 'no such button' };
      const action = view.actions.find((one) => one.id === id);
      if (action === undefined) return { ok: false, error: 'no such action' };
      if (view.busy !== null) return { ok: false, error: `${view.name} is busy: ${view.busy}` };
      view.busy = action.label;
      void (async () => {
        const out = await run(index, ['action', id], ACTION_MS);
        const answer = out === null ? null : answerOf(out);
        tell(view, answer === null ? `${action.label}: no answer` : clip(answer['notify']));
        view.busy = null;
        await refresh(index, true);
      })();
      return { ok: true };
    },
  };
}

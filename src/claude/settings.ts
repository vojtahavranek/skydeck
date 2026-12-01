// Claude Code's user-level settings file as far as skydeck touches it: the two hook entries that
// `skydeck install` adds and `skydeck uninstall` removes (design 5.1, 8), and `cleanupPeriodDays`.
// Everything else in the file is carried through untouched, in its order.
import { join } from 'node:path';

import { SkydeckError } from '../platform/errors.ts';
import { sanitize } from '../text/sanitize.ts';

export const HOOK_EVENTS = ['SessionStart', 'SessionEnd'] as const;
export type HookEvent = 'SessionStart' | 'SessionEnd';

/** <claudeHome>/settings.json */
export function settingsPath(claudeHome: string): string {
  return join(claudeHome, 'settings.json');
}

/**
 * The command install writes now (design 5.1): `'<hookPath>' SessionStart 2>/dev/null || true`,
 * which lets the hook's one line of context through on stdout, and
 * `'<hookPath>' SessionEnd >/dev/null 2>&1 || true`. Both drop stderr and cannot fail. Throws
 * SkydeckError when hookPath contains a quote.
 */
export function hookCommand(hookPath: string, event: HookEvent): string {
  const quoted = quotedHookPath(hookPath);
  return event === 'SessionStart'
    ? `${quoted} ${event} 2>/dev/null || true`
    : `${quoted} ${event} >/dev/null 2>&1 || true`;
}

/** `'<hookPath>'`; SkydeckError when hookPath contains a quote. */
function quotedHookPath(hookPath: string): string {
  if (hookPath.includes("'")) {
    throw new SkydeckError(
      `the hook path ${hookPath} contains a quote, which the hook command cannot quote`,
    );
  }
  return `'${hookPath}'`;
}

/**
 * The commands an earlier install wrote for `event` that are still skydeck's (design 8): for
 * SessionStart the form from before the hook could print its line of context,
 * `'<hookPath>' SessionStart >/dev/null 2>&1 || true`; for SessionEnd none. A form install ever
 * wrote is added here and never removed, so that install, uninstall and doctor always know it.
 * Throws SkydeckError when hookPath contains a quote.
 */
function olderHookCommands(hookPath: string, event: HookEvent): string[] {
  const quoted = quotedHookPath(hookPath);
  return event === 'SessionStart' ? [`${quoted} ${event} >/dev/null 2>&1 || true`] : [];
}

/** The matcher group of design 5.1: { hooks: [ { type: 'command', command, timeout: 5 } ] }. */
export function hookEntry(
  hookPath: string,
  event: HookEvent,
): { hooks: [{ type: 'command'; command: string; timeout: 5 }] } {
  return { hooks: [{ type: 'command', command: hookCommand(hookPath, event), timeout: 5 }] };
}

/**
 * What `skydeck install` shows of an entry on one line (design 8): its command and its timeout,
 * when that is all the entry holds — exactly `{ hooks: [{ type: 'command', command, timeout }] }`
 * with a finite timeout — and the command reads on a terminal as it is in the file (sanitising
 * leaves it as it is, and it has no space at either end). null otherwise: install then shows the
 * entry as JSON, so that the question never shows less than what is written.
 */
export function hookEntryLine(entry: unknown): { command: string; timeout: number } | null {
  if (!hasExactly(entry, ['hooks']) || !Array.isArray(entry['hooks'])) {
    return null;
  }
  const hooks: unknown[] = entry['hooks'];
  return hooks.length === 1 ? hookLine(hooks[0]) : null;
}

/**
 * The same for one hook object, as install shows a hook whose command it replaces: its command and
 * its timeout when the hook is exactly `{ type: 'command', command, timeout }` with a finite
 * timeout and a command that reads on a terminal as it is in the file; null otherwise.
 */
export function hookLine(hook: unknown): { command: string; timeout: number } | null {
  if (!hasExactly(hook, ['type', 'command', 'timeout']) || hook['type'] !== 'command') {
    return null;
  }
  const { command, timeout } = hook;
  if (typeof command !== 'string' || typeof timeout !== 'number' || !Number.isFinite(timeout)) {
    return null;
  }
  if (command === '' || command.trim() !== command || sanitize(command) !== command) {
    return null;
  }
  return { command, timeout };
}

/** An object with exactly these keys, no more and no fewer. */
function hasExactly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isObject(value)) {
    return false;
  }
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** A hook of an older form whose command addHookEntries replaces in place. */
export interface ReplacedHook {
  event: HookEvent;
  /** The hook object as the file has it, and as it will be: the same but for `command`. */
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface SettingsEdit {
  /** The new file content; equal to the input when !changed. */
  text: string;
  changed: boolean;
  /** Events whose entry was appended (add) or that lost an entry (remove). */
  events: HookEvent[];
  /** add: the hooks of an older form whose command is replaced in place; [] from remove. */
  replaced: ReplacedHook[];
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A JSON.parse reviver. Node 24.12 and later pass the source text of a primitive value as the
 * third argument; the TypeScript library has no type for it yet.
 */
type Reviver = (
  this: unknown,
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;

/** The top-level object of a settings file that has to be edited; SkydeckError when it is not one. */
function parseObject(text: string, reviver?: Reviver): Json {
  let settings: unknown;
  try {
    settings = JSON.parse(text, reviver);
  } catch (error) {
    throw new SkydeckError(`settings.json is not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(settings)) {
    throw new SkydeckError('settings.json must hold a JSON object');
  }
  return settings;
}

/**
 * Parses a settings file that has to be edited: a JSON object whose `hooks`, when present, is an
 * object, and whose `hooks.<event>`, when present, is an array.
 */
function parseForEdit(text: string): { settings: Json; hooks: Json | null } {
  const settings = parseObject(text);
  const hooks = settings['hooks'];
  if (hooks === undefined) {
    return { settings, hooks: null };
  }
  if (!isObject(hooks)) {
    throw new SkydeckError('settings.json: "hooks" must be an object');
  }
  for (const event of HOOK_EVENTS) {
    if (hooks[event] !== undefined && !Array.isArray(hooks[event])) {
      throw new SkydeckError(`settings.json: "hooks.${event}" must be an array`);
    }
  }
  return { settings, hooks };
}

/** The top-level object of a settings file, or null when there is none or it cannot be read. */
function parseLoosely(text: string | null): Json | null {
  if (text === null) {
    return null;
  }
  try {
    const settings: unknown = JSON.parse(text);
    return isObject(settings) ? settings : null;
  } catch {
    return null;
  }
}

function isHookEvent(name: string): name is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(name);
}

function serialize(settings: Json): string {
  return JSON.stringify(settings, null, 2) + '\n';
}

export interface RewriteReport {
  /** Writing the file back unchanged would not give the same bytes: the rest of it is reformatted. */
  reformatted: boolean;
  /**
   * Where the numbers are that would not come back with their digits (content, not formatting):
   * integers a double cannot hold, decimals with more digits than it keeps, numbers too large for
   * it. Each place once, in file order, as a path: `env.TOKEN_ID`, `a.b[1]`; a key that is empty or
   * holds a dot, a bracket, a quote or white space is written as a JSON string (`""`, `x."a.b"`).
   */
  lossyPaths: string[];
}

/** A key as a segment of a path: as it is when it is plain, else as a JSON string. */
function segment(key: string): string {
  return /^[^\s.[\]"]+$/.test(key) ? key : JSON.stringify(key);
}

/** The path of `key` in `holder`, which is at `holderPath` (the root is at ''). */
function childPath(holder: unknown, holderPath: string, key: string): string {
  if (Array.isArray(holder)) {
    return `${holderPath}[${key}]`;
  }
  return holderPath === '' ? segment(key) : `${holderPath}.${segment(key)}`;
}

/** The path of every object and array in `root`. */
function pathsOf(root: unknown): Map<object, string> {
  const paths = new Map<object, string>();
  const visit = (node: unknown, path: string): void => {
    if (typeof node !== 'object' || node === null) {
      return;
    }
    paths.set(node, path);
    for (const [key, child] of Object.entries(node)) {
      visit(child, childPath(node, path, key));
    }
  };
  visit(root, '');
  return paths;
}

/** A number literal as sign, digits without zeros at either end, and exponent: equal literals are equal numbers. */
function canonicalNumber(literal: string): string | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  if (match === null) {
    return null;
  }
  const [, sign = '', whole = '', fraction = '', exponent = '0'] = match;
  const digits = (whole + fraction).replace(/^0+/, '');
  const trimmed = digits.replace(/0+$/, '');
  if (trimmed === '') {
    return '0';
  }
  return `${sign}${trimmed}e${Number(exponent) - fraction.length + (digits.length - trimmed.length)}`;
}

/**
 * What `serialize(parse(text))`, which is what install and uninstall write, would change besides
 * the entries: the bytes of the rest of the file (indentation, a missing newline at the end,
 * number spellings, a duplicate key that collapses), and the numbers whose digits would not
 * survive. Throws SkydeckError like the editing functions when the text is not a JSON object.
 */
export function rewriteReport(text: string): RewriteReport {
  const lossy: { holder: unknown; key: string }[] = [];
  const settings = parseObject(text, function (key, value, context) {
    const source = context?.source;
    if (
      typeof value === 'number' &&
      source !== undefined &&
      canonicalNumber(JSON.stringify(value)) !== canonicalNumber(source)
    ) {
      lossy.push({ holder: this, key }); // `this` is the object or array that holds the number
    }
    return value;
  });
  const paths = pathsOf(settings);
  const lossyPaths = new Set<string>();
  for (const { holder, key } of lossy) {
    const holderPath =
      typeof holder === 'object' && holder !== null ? paths.get(holder) : undefined;
    if (holderPath !== undefined) {
      lossyPaths.add(childPath(holder, holderPath, key));
    }
  }
  return { reformatted: serialize(settings) !== text, lossyPaths: [...lossyPaths] };
}

/** The hook objects of the matcher groups in `groups`. Odd shapes are skipped. */
function hooksIn(groups: unknown): unknown[] {
  if (!Array.isArray(groups)) {
    return [];
  }
  return (groups as unknown[]).flatMap((group) =>
    isObject(group) && Array.isArray(group['hooks']) ? (group['hooks'] as unknown[]) : [],
  );
}

/** The two forms a hook that install wrote can have: what it writes now, and what it wrote before. */
type OwnForm = 'current' | 'older';

/**
 * Whether `hook`, found under `event`, is one that install wrote, and in which form: its command is
 * exactly hookCommand(hookPath, event) ('current') or one of olderHookCommands ('older'), the
 * whole command and not a part of it; null for any other hook. The one test behind install's
 * "already installed" and its replacing, doctor's "present" and uninstall's removal, so that the
 * three can never disagree about what is skydeck's (principle 2: nothing else is ever touched).
 * Throws SkydeckError like hookCommand when hookPath contains a quote.
 */
function ownForm(hook: unknown, event: string, hookPath: string): OwnForm | null {
  if (!isHookEvent(event) || !isObject(hook)) {
    return null;
  }
  const command = hook['command'];
  if (command === hookCommand(hookPath, event)) {
    return 'current';
  }
  return olderHookCommands(hookPath, event).some((older) => older === command) ? 'older' : null;
}

/** Is `hook`, found under `event`, one that install wrote, in either form (ownForm)? */
function isOwnHook(hook: unknown, event: string, hookPath: string): boolean {
  return ownForm(hook, event, hookPath) !== null;
}

/**
 * For each event: when it has no hook that install wrote (ownForm), appends hookEntry to
 * hooks.<event>; when the hooks of skydeck's it has are all of an older form, sets the command of
 * the first of them to hookCommand(hookPath, event) where it is (its group, its place, the group's
 * matcher and other hooks, and the hook's other keys, a timeout the user changed among them, all
 * stay; a further older one stays as it is); when one is of the current form, nothing.
 * settingsText null = no file (start from {}). Output is JSON.stringify(settings, null, 2) + '\n';
 * key order of the input is kept. Throws SkydeckError when the text is not a JSON object, or
 * `hooks` / `hooks.<event>` has the wrong type.
 */
export function addHookEntries(settingsText: string | null, hookPath: string): SettingsEdit {
  const { settings, hooks } = parseForEdit(settingsText ?? '{}');
  const added: HookEvent[] = [];
  const replaced: ReplacedHook[] = [];
  const target: Json = hooks ?? {};
  for (const event of HOOK_EVENTS) {
    const groups = target[event] as unknown[] | undefined;
    const own = hooksIn(groups).flatMap((hook) => {
      const form = ownForm(hook, event, hookPath);
      return form === null || !isObject(hook) ? [] : [{ hook, form }];
    });
    const older = own[0];
    if (older === undefined) {
      target[event] = [...(groups ?? []), hookEntry(hookPath, event)];
      added.push(event);
    } else if (!own.some(({ form }) => form === 'current')) {
      const before = { ...older.hook };
      older.hook['command'] = hookCommand(hookPath, event);
      replaced.push({ event, before, after: { ...older.hook } });
    }
  }
  if (added.length === 0 && replaced.length === 0 && settingsText !== null) {
    return { text: settingsText, changed: false, events: [], replaced: [] };
  }
  settings['hooks'] = target;
  return { text: serialize(settings), changed: true, events: added, replaced };
}

/**
 * Removes, from each hooked event, the hook objects that install wrote, now or before (isOwnHook:
 * the command is exactly hookCommand(hookPath, event) or one of olderHookCommands); then drops matcher groups left with no hooks, event arrays
 * left empty, and `hooks` when left empty. Nothing else changes: another hook that merely names
 * the path, a hook under another event, a group or array that was empty before, all stay. `events`
 * names the events that lost an entry; `changed` is true when anything went. Throws SkydeckError
 * when hookPath is empty or blank. A hookPath with a quote cannot be in any command install wrote,
 * so nothing is removed.
 */
export function removeHookEntries(settingsText: string, hookPath: string): SettingsEdit {
  if (hookPath.trim() === '') {
    throw new SkydeckError('the hook path is empty, so no hook entry can be told apart');
  }
  const { settings, hooks } = parseForEdit(settingsText);
  const unchanged: SettingsEdit = { text: settingsText, changed: false, events: [], replaced: [] };
  if (hooks === null || hookPath.includes("'")) {
    return unchanged;
  }
  const removed: HookEvent[] = [];
  for (const event of HOOK_EVENTS) {
    const groups = hooks[event] as unknown[] | undefined;
    if (groups === undefined) {
      continue;
    }
    const kept: unknown[] = [];
    let touched = false;
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group['hooks'])) {
        kept.push(group);
        continue;
      }
      const all = group['hooks'] as unknown[];
      const left = all.filter((hook) => !isOwnHook(hook, event, hookPath));
      if (left.length === all.length) {
        kept.push(group);
        continue;
      }
      touched = true;
      if (left.length > 0) {
        kept.push({ ...group, hooks: left });
      }
    }
    if (!touched) {
      continue;
    }
    removed.push(event);
    if (kept.length > 0) {
      hooks[event] = kept;
    } else {
      delete hooks[event];
    }
  }
  if (removed.length === 0) {
    return unchanged;
  }
  if (Object.keys(hooks).length === 0) {
    delete settings['hooks'];
  }
  return { text: serialize(settings), changed: true, events: removed, replaced: [] };
}

/** Per event: an entry of the form install writes now, only entries of an older form, or none. */
export type HookState = 'present' | 'older' | 'missing';

/**
 * For each event (ownForm): 'present' when a hook of the form install writes now exists, 'older'
 * when hooks that install wrote exist and all are of an older form, else 'missing'. Settings that
 * cannot be read, or whose hooks have the wrong shape, have no entries. When hookPath contains a
 * quote, hookCommand's SkydeckError is thrown as soon as a hook of one of the two events is
 * compared with it: for settings that have no such hook the answer is 'missing' and nothing is
 * thrown.
 */
export function hookStatus(
  settingsText: string | null,
  hookPath: string,
): Record<HookEvent, HookState> {
  const status: Record<HookEvent, HookState> = { SessionStart: 'missing', SessionEnd: 'missing' };
  const hooks = parseLoosely(settingsText)?.['hooks'];
  for (const event of HOOK_EVENTS) {
    const forms = isObject(hooks)
      ? hooksIn(hooks[event]).map((hook) => ownForm(hook, event, hookPath))
      : [];
    if (forms.includes('current')) {
      status[event] = 'present';
    } else if (forms.includes('older')) {
      status[event] = 'older';
    }
  }
  return status;
}

/**
 * cleanupPeriodDays when it is a positive safe integer, else 30 (task 10 turns it into a BigInt
 * duration). Unparsable or null text → 30.
 */
export function cleanupPeriodDays(settingsText: string | null): number {
  const days = parseLoosely(settingsText)?.['cleanupPeriodDays'];
  return typeof days === 'number' && Number.isSafeInteger(days) && days > 0 ? days : 30;
}

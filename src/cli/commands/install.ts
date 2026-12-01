// `skydeck install` (design 8): the directories and the database, three links, the two hook entries
// in Claude Code's settings file (shown and asked first, with a backup), a first refresh, and the
// one-time offer to mark old sessions as done (7.1, D20). Running it again changes nothing. It
// writes nothing for the window (S2 16.1): it only says so when python3 3.9 or newer, which the
// window's keepers need, is not found. Last, it offers to turn off Claude Code's ← shortcut
// (follow-up F11, S2 7.9). On a system without a boot id (macOS, for now) it does none of this: it
// says that skydeck cannot work there and stops (follow-up F23).
//
// The settings file is the one place where skydeck changes Claude Code's configuration on its own
// account (principle 2), so that step adds nothing but the two entries (or sets the command of
// its own entry of an older form, where it is), never touches other hooks, never writes over a
// change it did not show, and records what uninstall needs to undo exactly this change. Every
// check that can stop install runs before anything is created, so a refusal, or a no to
// `Add them?`, leaves nothing behind (ruled by the plan owner). The ← step is the user's own
// choice made through skydeck: after a yes it sets that one key in Claude Code's global config
// file, and it never changes install's result.
//
// What it prints comes in sections (design 8): a heading, its explanation indented by two spaces,
// each question on a line of its own that starts `> `, and short results under it; then a summary
// of the files this run changed, `skydeck is installed` and what to do next. Explanations and
// questions go to stderr, results to stdout, as before the sections.
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import {
  LEFT_ARROW_KEY,
  LEFT_ARROW_LABEL,
  readLeftArrow,
  turnLeftArrowOff,
} from '../../claude/global-config.ts';
import {
  HOOK_EVENTS,
  addHookEntries,
  hookEntry,
  hookEntryLine,
  hookLine,
  rewriteReport,
  settingsPath,
} from '../../claude/settings.ts';
import type { HookEvent, RewriteReport, SettingsEdit } from '../../claude/settings.ts';
import { SkydeckError } from '../../platform/errors.ts';
import type { Places } from '../../platform/paths.ts';
import { NS_PER_DAY } from '../../platform/time.ts';
import type { Files, Platform } from '../../platform/types.ts';
import type { Deck } from '../../sessions/deck.ts';
import { resolveDeckPlaces } from '../../sessions/deck.ts';
import { isListed } from '../../sessions/list.ts';
import { loadRows } from '../../sessions/load.ts';
import { markDone } from '../../sessions/meta.ts';
import { describeError } from '../../sessions/problems.ts';
import type { Store } from '../../store/store.ts';
import { sanitize } from '../../text/sanitize.ts';
import { parseCommandArgs } from '../args.ts';
import type { ArgSpec } from '../args.ts';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import { refreshWithProgress, withDeck } from '../deck.ts';
import { EXIT } from '../exit.ts';
import { jsonText } from '../json.ts';
import { PYTHON3_NEEDED, probePython3 } from '../python.ts';
import { backupBase, createBackup, nextBackupName } from '../settings-backup.ts';
import { styleFor } from '../style.ts';
import type { Style } from '../style.ts';

const SPEC: ArgSpec = {
  usage:
    'skydeck install\n' +
    '\n' +
    "Creates skydeck's directories and database, links the hook, the skydeck command\n" +
    "(~/.local/bin/skydeck) and Node.js, adds the two hook entries to Claude Code's\n" +
    'settings file after showing them and asking, or replaces its SessionStart entry of an\n' +
    'older form after asking, reads in what is there, offers once to mark old sessions as\n' +
    "done, and offers to turn off Claude Code's ← shortcut. Running it again changes\n" +
    'nothing.\n',
  flags: {},
  min: 0,
  max: 0,
};

/** kv settings_backup when there was no settings file: uninstall then removes the file. */
const NO_FILE = 'none';

interface Link {
  path: string;
  target: string;
}

/** What install found before it changed anything. */
interface Prepared {
  settingsPath: string;
  /** The settings file's text when it was read (and shown), null when there was none. */
  text: string | null;
  edit: SettingsEdit;
  /** What writing the file back would change besides the entries; null when there is no file. */
  rewrite: RewriteReport | null;
  /**
   * The name of the backup, without `-2`, `-3`, …: made when the question is asked, so that the
   * path the question names is the one the backup gets however long the answer takes. null when
   * there is no file to keep.
   */
  backupBase: string | null;
  links: Link[];
}

/** One file this run changed, for the summary: what it holds, its path, and its backup if any. */
interface Change {
  what: string;
  path: string;
  note?: string;
  backup?: string;
}

/**
 * How install writes (design 8). Every line that holds foreign text, a path above all, is
 * sanitised here; colour goes around it afterwards, decided for each stream on its own.
 */
interface Output {
  /** A heading line: bold, with a blank line before it unless it is the first. */
  heading(stream: Stream, title: string): void;
  /** A line of explanation, indented by two spaces. */
  text(stream: Stream, line: string): void;
  /** Lines written as they are (the hook entries), only sanitised by the caller. */
  raw(stream: Stream, text: string): void;
  /**
   * A blank line, then the question on its own line, `> ` before it; true for a yes. When no
   * answer was echoed (end of input, or input that is not a terminal), the line is closed, so that
   * what follows starts on a line of its own.
   */
  ask(question: string): Promise<boolean>;
  /**
   * A result under a question on stdout: `word`, padded to `width` so that the results of one
   * question line up, then the text. Backup and link lines are dim.
   */
  result(width: number, word: string, text: string, dim?: boolean): void;
  /** A result line on stderr, for what went wrong in a step that does not end install. */
  failure(width: number, word: string, text: string): void;
}

type Stream = 'stdout' | 'stderr';

function output(ctx: Context): Output {
  const { io } = ctx;
  const styles: Record<Stream, Style> = {
    stdout: styleFor(io, ctx.platform.env, 'stdout'),
    stderr: styleFor(io, ctx.platform.env, 'stderr'),
  };
  const write = (stream: Stream, text: string): void => {
    io[stream](text);
  };
  const resultLine = (width: number, word: string, text: string): string =>
    `  ${word.padEnd(width)}  ${sanitize(text)}`;
  let first = true;
  return {
    heading(stream, title) {
      write(stream, `${first ? '' : '\n'}${styles[stream].bold(sanitize(title))}\n`);
      first = false;
    },
    text(stream, line) {
      write(stream, `  ${sanitize(line)}\n`);
    },
    raw: write,
    async ask(question) {
      write('stderr', '\n');
      const answer = await io.readLine(`${styles.stderr.bold(`> ${question}`)} `);
      if (answer === null || !io.isTTY.stdin) {
        write('stderr', '\n');
      }
      return isYes(answer);
    },
    result(width, word, text, dim = false) {
      const line = resultLine(width, word, text);
      write('stdout', `${dim ? styles.stdout.dim(line) : line}\n`);
    },
    failure(width, word, text) {
      write('stderr', `${resultLine(width, word, text)}\n`);
    },
  };
}

/** The width of the Hooks section's result words: `linked`, `backup`, `added`, `set`, `kept`. */
const HOOKS_WIDTH = 6;

export const command: Command = {
  name: 'install',
  summary: 'Install the hooks and links',
  async run(args, ctx) {
    const parsed = parseCommandArgs(args, SPEC);
    if (parsed.help) {
      ctx.io.stdout(SPEC.usage);
      return EXIT.ok;
    }
    if (!hasBootId(ctx.platform)) {
      ctx.io.stderr(`${NO_BOOT_ID}\n`);
      return EXIT.failure;
    }
    const { places } = resolveDeckPlaces(ctx.platform);
    const prepared = prepare(ctx.platform, places);
    const out = output(ctx);
    const changes: Change[] = [];
    const { edit } = prepared;
    // Something missing (perhaps beside an older entry): one question, whose no ends the install.
    // Only an older entry: its own question, whose no keeps the entry and goes on (design 8).
    let write = false;
    if (edit.events.length > 0) {
      showChange(ctx, out, places.hookPath, prepared);
      if (!(await out.ask('Add them? [y/N]'))) {
        ctx.io.stderr('settings not changed\n');
        return EXIT.failure;
      }
      requireUnchanged(ctx.platform.files, prepared);
      write = true;
    } else if (edit.replaced.length > 0) {
      showChange(ctx, out, places.hookPath, prepared);
      write = await out.ask('Replace it? [y/N]');
      if (write) {
        requireUnchanged(ctx.platform.files, prepared);
      } else {
        out.result(
          HOOKS_WIDTH,
          'kept',
          `the ${replacedEvents(edit)} as it is: a session in the window is not told about ` +
            'skydeck doctor (skydeck install asks again)',
        );
      }
    } else {
      out.heading('stdout', 'Hooks');
      out.text('stdout', `hook entries already present in ${prepared.settingsPath}`);
    }
    const newDatabase = isMissing(ctx.platform.files, places.dbPath);
    return withDeck(ctx, { refresh: false }, async (deck) => {
      if (newDatabase) {
        changes.push({ what: 'database', path: deck.store.path, note: 'new' });
      }
      makeLinks(out, deck.platform.files, prepared.links, changes);
      if (write) {
        writeSettings(out, deck, prepared, changes);
      }
      refreshWithProgress(ctx, deck);
      await offerFirstRun(out, deck);
      // S2 16.1: the commands do not need python3, so this is said and nothing else changes.
      if ((await probePython3(deck.platform)).kind !== 'found') {
        out.heading('stdout', 'Window');
        out.text('stdout', PYTHON3_NEEDED);
      }
      await offerLeftArrowOff(out, deck, changes);
      summary(out, changes);
      out.heading('stdout', 'skydeck is installed');
      out.heading('stdout', 'Next');
      const steps = nextSteps(deck.platform);
      const guide = steps.pop() ?? '';
      steps.forEach((step, index) => {
        out.text('stdout', `${index + 1}. ${step}`);
      });
      out.text('stdout', guide);
      return EXIT.ok;
    });
  },
};

/**
 * Follow-up F22: what a new user does next, after `skydeck is installed` — on every install that
 * succeeds, also one that found everything in place. Each line is shorter than 100 characters but
 * the guide's, which names the README of this checkout.
 */
function nextSteps(platform: Platform): string[] {
  return [
    'Open a new terminal: skydeck is found there (if not, add ~/.local/bin to your PATH).',
    'skydeck doctor checks the installation.',
    'skydeck ls lists the sessions: those Claude Code already has, and new ones as they start.',
    'skydeck window opens the window, from a terminal of your own, not from inside Claude Code.',
    `The guide: ${join(platform.appRoot, 'README.md')}`,
  ];
}

/** Each link and where install points it (uninstall.ts removes exactly these). */
function linksFor(platform: Platform, places: Places): Link[] {
  return [
    { path: places.hookPath, target: join(platform.appRoot, 'bin', 'skydeck-hook') },
    { path: places.binLink, target: join(platform.appRoot, 'bin', 'skydeck') },
    { path: places.nodeLink, target: platform.nodePath },
  ];
}

/** Where the boot id is read (src/platform/real.ts). */
const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id';

const NO_BOOT_ID =
  'skydeck works on Linux and on Windows with WSL2 (run inside WSL) only: this system has no ' +
  `${BOOT_ID_FILE} (macOS is not supported yet); nothing was changed`;

/**
 * Follow-up F23: whether this system has a boot id. skydeck judges every process by it (design
 * 5.5) and ingest drops a hook event without one, so on a system that has none (macOS, for now)
 * skydeck would record nothing and never show a session as running. Install asks this first of
 * all: before any question, before config.json is read, before anything is created. It is decided
 * by the boot id, not by the system's name. A boot id that cannot be read for another reason
 * (EACCES …) stops install too, naming the cause.
 */
function hasBootId(platform: Platform): boolean {
  try {
    return platform.proc.bootId() !== null;
  } catch (error) {
    throw new SkydeckError(
      `cannot read ${BOOT_ID_FILE} (${describeError(error)}), which skydeck needs to tell which ` +
        'sessions are running; nothing was changed',
    );
  }
}

/**
 * Every check that can stop install, after the boot id's (hasBootId) and before anything is
 * created (ruled by the plan owner): a link path that holds something that is not a symbolic link
 * (never replaced: it is not skydeck's); a settings file that cannot be read or is not JSON; a
 * settings path that is a symbolic link to nothing (never replaced by a file); no settings file
 * and no Claude Code directory (never made up: most likely claudeHome or CLAUDE_CONFIG_DIR names
 * the wrong place).
 */
function prepare(platform: Platform, places: Places): Prepared {
  const { files } = platform;
  const links = linksFor(platform, places);
  for (const { path } of links) {
    refuseNonLink(files, path);
  }
  const path = settingsPath(places.claudeHome);
  const text = readSettings(files, path);
  if (text === null && files.lstat(path)?.kind === 'symlink') {
    throw new SkydeckError(
      `${path} is a symbolic link to ${files.readlink(path) ?? '?'}, which does not exist; ` +
        'create that file or remove the link, then run skydeck install again',
    );
  }
  if (text === null && files.stat(places.claudeHome)?.kind !== 'dir') {
    throw new SkydeckError(
      `Claude Code's directory ${places.claudeHome} does not exist; run claude once, or set claudeHome`,
    );
  }
  return {
    settingsPath: path,
    text,
    edit: addHookEntries(text, places.hookPath),
    rewrite: text === null ? null : rewriteReport(text),
    backupBase: text === null ? null : backupBase(path, platform.clock),
    links,
  };
}

/** Something at a link path that is not a symbolic link is not skydeck's: it is never replaced. */
function refuseNonLink(files: Files, path: string): void {
  const info = files.lstat(path);
  if (info !== null && info.kind !== 'symlink') {
    throw new SkydeckError(
      `${path} exists and is not a symbolic link; move it away and run skydeck install again`,
    );
  }
}

function readSettings(files: Files, path: string): string | null {
  try {
    return files.readText(path);
  } catch (error) {
    throw new SkydeckError(`cannot read ${path} (${describeError(error)})`);
  }
}

/**
 * The exact groups that will be appended, by event: each entry on one line, its event, its whole
 * command and its timeout (hookEntryLine); then a hook of an older form whose command is replaced,
 * as it is and as it will be, and why (showReplaced). An entry the line cannot show whole, a
 * command with a character a terminal would act on above all, is shown as JSON instead: jsonText
 * escapes, rather than drops, such a character, so what is shown is what is written (principle 2).
 *
 * The file does not go back as it was, only with the entries added: it is parsed and written in
 * skydeck's formatting. When that would change more than the entries, one more line says so and
 * names the backup (ruled by the plan owner; no refusal: Claude Code rewrites the file in the same
 * formatting whenever it saves a setting). A number that would lose digits is the one case where
 * content, not formatting, changes: its key is named.
 */
function showChange(ctx: Context, out: Output, hookPath: string, prepared: Prepared): void {
  const { files } = ctx.platform;
  const { events, replaced } = prepared.edit;
  out.heading('stderr', 'Hooks');
  if (events.length > 0) {
    out.text('stderr', `skydeck adds these hook entries to ${prepared.settingsPath}`);
    out.text('stderr', prepared.text === null ? '(a new file):' : '(the file is backed up first):');
    out.raw('stderr', '\n');
    showEntries(out, hookPath, events);
  }
  if (replaced.length > 0) {
    if (events.length > 0) {
      out.raw('stderr', '\n');
      out.text('stderr', `and replaces its ${replacedEvents(prepared.edit)} there:`);
    } else {
      out.text(
        'stderr',
        `skydeck replaces its ${replacedEvents(prepared.edit)} in ${prepared.settingsPath}`,
      );
      out.text('stderr', '(the file is backed up first):');
    }
    out.raw('stderr', '\n');
    for (const { before, after } of replaced) {
      showReplaced(out, before, after);
    }
    out.raw('stderr', '\n');
    for (const line of WHY_REPLACE) {
      out.text('stderr', line);
    }
  }
  const { rewrite, backupBase: base } = prepared;
  if (rewrite?.reformatted === true && base !== null) {
    const lost =
      rewrite.lossyPaths.length === 0
        ? ''
        : ` and ${rewrite.lossyPaths.join(', ')} would lose digits`;
    const backup = nextBackupName(files, prepared.settingsPath, base);
    out.raw('stderr', '\n');
    out.text(
      'stderr',
      `the rest of the file will be rewritten in skydeck's formatting${lost}; ` +
        `the file as it is now is kept in ${backup}`,
    );
  }
}

/** Why install replaces an entry of the older form, under the entry as it is and as it will be. */
const WHY_REPLACE = [
  'With the new entry the hook can tell a session that starts in a skydeck window terminal,',
  'in one line of context, that skydeck doctor says why a command fails only there.',
];

/** `SessionStart hook entry`: the events whose hook of an older form is replaced. */
function replacedEvents(edit: SettingsEdit): string {
  const events = edit.replaced.map(({ event }) => event);
  return `${events.join(' and ')} hook ${events.length === 1 ? 'entry' : 'entries'}`;
}

/**
 * A hook whose command is replaced, as it is and as it will be: each on one line (hookLine), the
 * commands lined up, or, when either cannot be shown whole on a line, each label on a line of its
 * own and the hook object under it as JSON, as an entry is shown (showEntries).
 */
function showReplaced(out: Output, before: unknown, after: unknown): void {
  const was = hookLine(before);
  const will = hookLine(after);
  if (was === null || will === null) {
    for (const [label, hook] of [
      [AS_IT_IS, before],
      [AS_IT_WILL_BE, after],
    ] as const) {
      const json = jsonText(hook).replace(/\n$/, '').replaceAll('\n', '\n      ');
      out.raw('stderr', `    ${label}\n      ${json}\n`);
    }
    return;
  }
  const commandWidth = Math.max(was.command.length, will.command.length);
  for (const [label, { command, timeout }] of [
    [AS_IT_IS, was],
    [AS_IT_WILL_BE, will],
  ] as const) {
    const shown = command.padEnd(commandWidth);
    out.raw(
      'stderr',
      `    ${label.padEnd(AS_IT_WILL_BE.length)}  ${shown}  timeout ${timeout} s\n`,
    );
  }
}

const AS_IT_IS = 'as it is';
const AS_IT_WILL_BE = 'as it will be';

/**
 * The entries appended for `events`, each on one line (hookEntryLine) or as JSON when the line
 * cannot show it whole.
 */
function showEntries(out: Output, hookPath: string, events: readonly HookEvent[]): void {
  const entries = events.map((event) => {
    const entry = hookEntry(hookPath, event);
    return { event, entry, line: hookEntryLine(entry) };
  });
  const eventWidth = Math.max(...entries.map(({ event }) => event.length));
  const commandWidth = Math.max(...entries.map(({ line }) => line?.command.length ?? 0));
  for (const { event, entry, line } of entries) {
    if (line === null) {
      const json = jsonText([entry]).replace(/\n$/, '').replaceAll('\n', '\n      ');
      out.raw('stderr', `    ${event}\n      ${json}\n`);
    } else {
      const command = line.command.padEnd(commandWidth);
      out.raw('stderr', `    ${event.padEnd(eventWidth)}  ${command}  timeout ${line.timeout} s\n`);
    }
  }
}

/**
 * The settings file must still be what was read and shown: the user may have saved it while the
 * question was open (or another session's /model did), and writing the old text plus the entries
 * would undo that change.
 */
function requireUnchanged(files: Files, prepared: Prepared): void {
  if (readSettings(files, prepared.settingsPath) !== prepared.text) {
    throw new SkydeckError(
      `${prepared.settingsPath} changed while the question was open, so skydeck left it as it ` +
        'is; run skydeck install again',
    );
  }
}

/**
 * Creates the links, or points a link left by another checkout at this one. A link that already
 * points where it should is not touched. prepare() refused anything that is not a link; each path
 * is looked at again here, since the question was open in between.
 */
function makeLinks(out: Output, files: Files, links: readonly Link[], changes: Change[]): void {
  for (const { path, target } of links) {
    if (files.readlink(path) === target) {
      continue;
    }
    refuseNonLink(files, path);
    try {
      files.mkdirp(dirname(path));
      files.symlink(target, path);
    } catch (error) {
      throw new SkydeckError(`cannot create the link ${path} (${describeError(error)})`);
    }
    out.result(HOOKS_WIDTH, 'linked', `${path} -> ${target}`, true);
    changes.push({ what: 'link', path });
  }
}

/**
 * Design 8 (3) after the yes: checks once more, right before writing, that the file is what was
 * shown; keeps it in a new backup; writes the entries; records what uninstall needs (record). A
 * write that fails is an ordinary error naming the file, and the backup this run made of the
 * unchanged file is removed again.
 */
function writeSettings(out: Output, deck: Deck, prepared: Prepared, changes: Change[]): void {
  const { files } = deck.platform;
  const { settingsPath: path, text, edit } = prepared;
  requireUnchanged(files, prepared);
  const backup =
    text === null || prepared.backupBase === null
      ? NO_FILE
      : createBackup(files, path, prepared.backupBase, text);
  try {
    files.writeText(path, edit.text);
  } catch (error) {
    let kept = '';
    if (backup !== NO_FILE) {
      try {
        files.remove(backup);
      } catch {
        kept = `; its backup stays in ${backup}`;
      }
    }
    throw new SkydeckError(
      `cannot write ${path} (${describeError(error)}); it was not changed${kept}`,
    );
  }
  record(deck.store, text, edit, backup);
  if (backup === NO_FILE) {
    out.result(HOOKS_WIDTH, 'added', `the hook entries to ${path} (a new file)`);
    changes.push({ what: 'hook entries', path, note: 'a new file' });
    return;
  }
  if (edit.events.length > 0) {
    out.result(HOOKS_WIDTH, 'added', `the hook entries to ${path}`);
  }
  if (edit.replaced.length > 0) {
    out.result(HOOKS_WIDTH, 'set', `the new command of the ${replacedEvents(edit)} in ${path}`);
  }
  out.result(HOOKS_WIDTH, 'backup', backup, true);
  changes.push({ what: 'hook entries', path, backup });
}

/**
 * Design 8: what uninstall needs to undo install's change, after a write. A fresh install (the
 * file held no entry of skydeck's, or there was none) records its backup (or `none`) and the hash
 * of the new text. Any other write keeps the recorded backup and records the new hash when the
 * text read still had the recorded hash: nothing but skydeck's own entries changed since, so that
 * backup is still the file from before skydeck. Otherwise both keys go, and uninstall removes the
 * entries from the file as it is. The backup this write made is never the recorded one then: it
 * holds an entry of skydeck's, which restoring it would bring back.
 */
function record(store: Store, read: string | null, edit: SettingsEdit, backup: string): void {
  store.transaction(() => {
    const hash = store.getKv('settings_hash');
    const recorded = store.getKv('settings_backup');
    if (edit.events.length === HOOK_EVENTS.length) {
      store.setKv('settings_backup', backup);
      store.setKv('settings_hash', sha256(edit.text));
    } else if (hash !== null && recorded !== null && read !== null && sha256(read) === hash) {
      store.setKv('settings_hash', sha256(edit.text));
    } else {
      store.deleteKv('settings_backup');
      store.deleteKv('settings_hash');
    }
  });
}

/** Follow-up F22: what the first-run question's "done" means, for someone new to skydeck. */
const DONE_ONLY_HIDES = [
  '"Done" only hides a session from skydeck\'s list: nothing is deleted,',
  'it can still be resumed, and skydeck ls --all shows it.',
];

/**
 * Design 7.1 "First run", once (D20): the listed sessions that are not running, not parked (F44)
 * and whose last activity is older than firstRunDoneAfterDays may be marked as done. Nothing
 * changes without a yes.
 */
async function offerFirstRun(out: Output, deck: Deck): Promise<void> {
  const { store, config } = deck;
  if (store.getKv('first_run_offered') !== null) {
    return;
  }
  const now = deck.platform.clock.nowNs();
  const days = config.firstRunDoneAfterDays;
  const before = now - BigInt(days) * NS_PER_DAY;
  const old = loadRows(deck).filter(
    (row) =>
      isListed(row, false) &&
      // F44: a parking is a mark the user set on purpose; a bulk yes must not end it.
      !row.parked &&
      row.state === 'not-running' &&
      row.lastActivityNs < before,
  );
  let mark = false;
  if (old.length > 0) {
    out.heading('stderr', 'Old sessions');
    for (const line of DONE_ONLY_HIDES) {
      out.text('stderr', line);
    }
    mark = await out.ask(
      `Mark ${count(old.length, 'session')} older than ${count(days, 'day')} as done? [y/N]`,
    );
  }
  store.transaction(() => {
    if (mark) {
      for (const row of old) {
        markDone(deck, row.id);
      }
    }
    store.setKv('first_run_offered', '1');
  });
  if (mark) {
    out.result(
      'marked'.length,
      'marked',
      `${count(old.length, 'session')} as done (skydeck ls --all shows them)`,
    );
  }
}

/** How the user turns the shortcut off without skydeck. */
const IN_CLAUDE_CODE = `/config in Claude Code ("${LEFT_ARROW_LABEL}")`;

/**
 * Follow-up F11 (S2 7.9): when Claude Code's ← shortcut is on, says what it does and why it bites
 * in the window, and asks; after a yes, sets leftArrowOpensAgents to false in the global config
 * file, with a backup made as for the settings file. Off: one line. Cannot be told: one line that
 * names the file, left alone. It runs after every other step has succeeded and never changes
 * install's result: whatever goes wrong is one line on stderr. No line holds a value of the file.
 */
async function offerLeftArrowOff(out: Output, deck: Deck, changes: Change[]): Promise<void> {
  const { platform, places } = deck;
  const path = places.claudeGlobalConfig;
  let shown = false;
  const section = (stream: Stream): void => {
    if (!shown) {
      out.heading(stream, LEFT_ARROW_SECTION);
      shown = true;
    }
  };
  const note = (text: string): void => {
    out.result(LEFT_ARROW_WIDTH, 'note', text);
  };
  try {
    const reading = readLeftArrow(platform.files, platform.uid, path);
    if (reading.state === 'off') {
      section('stdout');
      out.text('stdout', OFF_LINE);
      return;
    }
    if (reading.state === 'unknown') {
      section('stdout');
      out.text('stdout', leftAlone(path, reading.reason ?? 'it cannot be read'));
      return;
    }
    section('stderr');
    for (const line of [
      'It is on: ← on an empty prompt sends the session to the background and opens',
      "agent view. ← also closes a group in skydeck's list, so a ← meant for the list",
      "can send a window terminal's session away. Turning it off sets only",
      `${LEFT_ARROW_KEY} in ${path}, after a backup;`,
      'agent view itself stays (claude agents, /bg).',
    ]) {
      out.text('stderr', line);
    }
    if (!(await out.ask('Turn the shortcut off? [y/N]'))) {
      note(
        `the ← shortcut stays on; to turn it off later: ${IN_CLAUDE_CODE}, or skydeck install again`,
      );
      return;
    }
    const base = backupBase(path, platform.clock);
    const result = turnLeftArrowOff(platform.files, platform.uid, path, (text) =>
      createBackup(platform.files, path, base, text),
    );
    switch (result.kind) {
      case 'written':
        out.result(LEFT_ARROW_WIDTH, 'turned off', `the ← shortcut in ${path}`);
        out.result(LEFT_ARROW_WIDTH, 'backup', result.backup, true);
        note(
          'only for sessions started from now on; a session already running keeps it until it is started again',
        );
        changes.push({ what: '← shortcut', path, backup: result.backup });
        return;
      case 'off':
        note('it is off already');
        return;
      case 'unknown':
        note(leftAlone(path, result.reason));
        return;
      case 'kept-changing':
        note(
          `${path} kept changing while skydeck wrote it, so skydeck left it as it is; to turn the ← shortcut off: ${IN_CLAUDE_CODE}`,
        );
        return;
    }
  } catch (error) {
    section('stderr');
    out.failure(
      LEFT_ARROW_WIDTH,
      'note',
      `could not turn Claude Code's ← shortcut off: ${stepFailure(error)}; to turn it off: ${IN_CLAUDE_CODE}`,
    );
  }
}

const LEFT_ARROW_SECTION = "Claude Code's ← shortcut";

/** The width of the result words of the ← section: `turned off`, `backup`, `note`. */
const LEFT_ARROW_WIDTH = 'turned off'.length;

const OFF_LINE = 'It is off.';

function leftAlone(path: string, reason: string): string {
  return `left ${path} alone (${reason}); to turn it off: ${IN_CLAUDE_CODE}`;
}

/**
 * Design 8: before `skydeck is installed`, every file this run changed, and the backup of each it
 * changed rather than created; one line when it changed nothing. The database counts only when
 * this run created it: every run writes to it.
 */
function summary(out: Output, changes: readonly Change[]): void {
  if (changes.length === 0) {
    out.heading('stdout', 'nothing was changed');
    return;
  }
  out.heading('stdout', 'Changed');
  const width = Math.max(...changes.map(({ what }) => what.length), 'backup'.length);
  for (const { what, path, note, backup } of changes) {
    out.result(width, what, note === undefined ? path : `${path} (${note})`, what === 'link');
    if (backup !== undefined) {
      out.result(width, 'backup', backup, true);
    }
  }
}

/**
 * What went wrong, without a value of the file: a SkydeckError's own message (the writer's and the
 * backup's name the path and an error code only). Anything else did not come from the write (which
 * turns every failure of its own into a SkydeckError) but from the question, the clock or the
 * output, perhaps after the write: its code or its name, and no claim about the file.
 */
function stepFailure(error: unknown): string {
  if (error instanceof SkydeckError) {
    return error.message;
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  let what = error instanceof Error ? error.name : typeof error;
  if (typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)) {
    what = code;
  }
  return `an unexpected error (${what}); skydeck doctor says whether it is off`;
}

/** For the summary only: a path that cannot be looked at is not counted as missing. */
function isMissing(files: Files, path: string): boolean {
  try {
    return files.lstat(path) === null;
  } catch {
    return false;
  }
}

function isYes(answer: string | null): boolean {
  const word = answer?.trim().toLowerCase();
  return word === 'y' || word === 'yes';
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

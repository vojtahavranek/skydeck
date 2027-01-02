/**
 * The shortcut in the Windows Start menu (S2 5.6): where it and its icon are, what it must say,
 * whose the one at the place is, writing both files and taking them away. Nothing here starts a
 * program, and nothing is written but by writeShortcut and removeShortcut. The command's words are
 * src/cli/shortcut.ts's; what the page's row says too (S2 12.13) is here, once for both.
 *
 * There is one Start menu per Windows user, and several distributions or checkouts can share it. So
 * a file at the place is judged twice: whether a skydeck wrote it at all, and whether it starts
 * THIS skydeck.
 */

import { join } from 'node:path';

import type { WindowConfig } from '../platform/config.ts';
import { SkydeckError } from '../platform/errors.ts';
import type { FileInfo, Platform } from '../platform/types.ts';
import { describeError } from '../sessions/problems.ts';
import { sanitize } from '../text/sanitize.ts';
import { readablePath } from './drive.ts';
import type { ShortcutPayload } from './protocol.ts';
import { buildShellLink, readShellLink } from './shell-link.ts';
import { windowsUser } from './windows.ts';

/** What the shortcut starts; Windows puts its own folder there. */
export const TARGET = '%windir%\\System32\\wsl.exe';
/** Its description, by which skydeck knows a shortcut of its own (with the form of the arguments). */
const NAME = 'Starts WSL and opens the skydeck window';
/** What runs in WSL, below the checkout. */
const SCRIPT = 'bin/skydeck-shortcut';
/** The icon, below the checkout: copied, since Windows would read one in WSL and could start it. */
const ICON = 'web/icons/favicon.ico';
/** A shortcut file is about 1,200 bytes: a bigger one is not read. */
const MAX_LINK_BYTES = 64 * 1024;

/** How the user pins it: no program can. */
export const PIN_STEPS = 'open Start, type skydeck, right-click it, Pin to taskbar';

/** The words of a refusal. */
export function notWritten(why: string): string {
  return `no shortcut was written: ${why}`;
}

/** One word of wsl.exe's options, which take it without quotes; Windows reads `%` as a variable. */
const WORD = /^[^\s"%\x00-\x1f\x7f-\x9f-][^\s"%\x00-\x1f\x7f-\x9f]*$/;
/** What the quoted path must not hold: a quote's end, an escape, a variable of Windows. */
const NOT_IN_PATH = /["%\\\x00-\x1f\x7f-\x9f]/;
/** Exactly what shortcutArguments writes. */
const ARGUMENTS = /^-d (\S+) -u (\S+) --exec \/bin\/sh "(\/[^"]*)\/bin\/skydeck-shortcut"$/;

/** What a shortcut of skydeck's starts, read out of its arguments. */
export interface Started {
  args: string;
  distribution: string;
  user: string;
  checkout: string;
}

/** A path of the Windows side: as the commands read it here, and as Windows says it. */
interface Place {
  path: string;
  windows: string;
}

export interface Places {
  /** `AppData\Local`, which must be there for the icon's folder to be made in it. */
  local: Place;
  /** The Start menu's folder, which skydeck never makes. */
  programs: Place;
  link: Place;
  /** The folder of the icon, beside the derived profile folder (S2 5.4). */
  iconFolder: Place;
  icon: Place;
}

/** Where the shortcut goes, for the Windows user of the window's profile. */
export function shortcutPlaces(
  platform: Pick<Platform, 'env' | 'files' | 'system'>,
  window: WindowConfig,
): { ok: true; places: Places } | { ok: false; why: string } {
  if (platform.system === 'mac') return { ok: false, why: 'a Mac has no Start menu' };
  const user = windowsUser(platform, window.profileDir);
  if (!user.ok) return user;
  const place = (...parts: string[]): Place => ({
    path: join(user.folder, ...parts),
    windows: ['C:', 'Users', user.name, ...parts].join('\\'),
  });
  const programs = ['AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'];
  const iconFolder = ['AppData', 'Local', 'skydeck'];
  return {
    ok: true,
    places: {
      local: place('AppData', 'Local'),
      programs: place(...programs),
      link: place(...programs, 'skydeck.lnk'),
      iconFolder: place(...iconFolder),
      icon: place(...iconFolder, 'skydeck-shortcut.ico'),
    },
  };
}

/** The arguments of this skydeck's shortcut, or why they cannot be written. */
export function shortcutArguments(
  platform: Pick<Platform, 'env' | 'userName' | 'appRoot'>,
): { ok: true; args: string } | { ok: false; why: string } {
  const { appRoot, userName } = platform;
  const distribution = platform.env['WSL_DISTRO_NAME'] ?? '';
  if (distribution === '') {
    return {
      ok: false,
      why: 'WSL_DISTRO_NAME is not set, so the distribution the shortcut must start is not known',
    };
  }
  for (const [what, word] of [
    ["the distribution's name", distribution],
    ['the user name', userName],
  ] as const) {
    if (!WORD.test(word)) {
      return {
        ok: false,
        why: `${what} ${JSON.stringify(word)} cannot stand in a shortcut (white space, '"', '%', a control character or a '-' at its start)`,
      };
    }
  }
  if (NOT_IN_PATH.test(appRoot)) {
    return {
      ok: false,
      why: `skydeck's folder ${JSON.stringify(appRoot)} cannot stand in a shortcut ('"', '%', '\\' or a control character)`,
    };
  }
  return {
    ok: true,
    args: `-d ${distribution} -u ${userName} --exec /bin/sh "${appRoot}/${SCRIPT}"`,
  };
}

/** The shortcut file at the place: none, this skydeck's, another skydeck's, or not skydeck's. */
export type Found =
  | { kind: 'none' }
  | { kind: 'this' | 'other'; started: Started; icon: string }
  | { kind: 'foreign' };

/** `fn()`; a failure of the file system is a SkydeckError that begins with `what`. */
function attempt<T>(what: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new SkydeckError(`${what} (${describeError(error)})`);
  }
}

function isFolder(platform: Platform, place: Place): boolean {
  return attempt(
    `cannot look at ${place.windows}`,
    () => platform.files.stat(place.path)?.kind === 'dir',
  );
}

/** The regular file at a place whole, `null` when nothing is there, 'other' for anything else. */
function readPlace(platform: Platform, place: Place, max: number): Uint8Array | null | 'other' {
  return attempt(`cannot read ${place.windows}`, () => {
    const info: FileInfo | null = platform.files.lstat(place.path);
    if (info === null) return null;
    if (info.kind !== 'file' || info.size > max) return 'other';
    return platform.files.readBytes(place.path, 0, info.size);
  });
}

/**
 * Judges the file at the place. 'this' when a skydeck wrote it and its arguments are the ones this
 * skydeck would write; without WSL_DISTRO_NAME that cannot be told and counts as 'other'. A
 * SkydeckError when the file cannot be read.
 */
export function findShortcut(platform: Platform, places: Places): Found {
  const bytes = readPlace(platform, places.link, MAX_LINK_BYTES);
  if (bytes === null) return { kind: 'none' };
  const link = bytes === 'other' ? null : readShellLink(bytes);
  const match = link?.name === NAME ? ARGUMENTS.exec(link.args) : null;
  if (link === null || match === null) return { kind: 'foreign' };
  const [args, distribution = '', user = '', checkout = ''] = match;
  const wanted = shortcutArguments(platform);
  return {
    kind: wanted.ok && wanted.args === args ? 'this' : 'other',
    started: { args, distribution, user, checkout },
    icon: link.icon,
  };
}

/** The bytes of skydeck's icon. */
function ownIcon(platform: Platform): Uint8Array {
  const path = join(platform.appRoot, ICON);
  return attempt(`cannot read ${path}`, () =>
    platform.files.readBytes(path, 0, Number.MAX_SAFE_INTEGER),
  );
}

/**
 * The icon file at the place: skydeck's when it holds skydeck's bytes, or when the shortcut there
 * is a skydeck's and names it (another version's icon).
 */
function findIcon(platform: Platform, places: Places, found: Found): 'none' | 'ours' | 'foreign' {
  const named = 'icon' in found && found.icon === places.icon.windows;
  const own = ownIcon(platform);
  const bytes = readPlace(platform, places.icon, named ? Number.MAX_SAFE_INTEGER : own.length);
  if (bytes === null) return 'none';
  if (bytes === 'other') return 'foreign';
  return named || Buffer.from(bytes).equals(own) ? 'ours' : 'foreign';
}

/** What writeShortcut did, or the one line that says why it wrote nothing. */
export type Written =
  | {
      ok: true;
      places: Places;
      args: string;
      /** What the shortcut at the place started before, when it was another skydeck's. */
      before: string | null;
      renewed: boolean;
      madeFolder: boolean;
    }
  | { ok: false; why: string };

/**
 * Writes the icon and then the shortcut, or renews them. Everything that can be refused is refused
 * before anything is written: what is there and is not a skydeck's is never replaced, and another
 * skydeck's only with `takeOver`. A SkydeckError when a file cannot be read or written.
 */
export function writeShortcut(
  platform: Platform,
  window: WindowConfig,
  { takeOver }: { takeOver: boolean },
): Written {
  const { files } = platform;
  const wanted = shortcutArguments(platform);
  if (!wanted.ok) return wanted;
  const at = shortcutPlaces(platform, window);
  if (!at.ok) return at;
  const { places } = at;
  if (!isFolder(platform, places.programs)) {
    return {
      ok: false,
      why: `the Start menu's folder ${places.programs.windows} is not there (a company's policy can move it); skydeck does not make it`,
    };
  }
  const found = findShortcut(platform, places);
  if (found.kind === 'foreign') {
    return { ok: false, why: notOurs(places.link, 'a shortcut') };
  }
  if (found.kind === 'other' && !takeOver) {
    return { ok: false, why: anothers(found.started) };
  }
  if (findIcon(platform, places, found) === 'foreign') {
    return { ok: false, why: notOurs(places.icon, 'an icon') };
  }
  const madeFolder = !isFolder(platform, places.iconFolder);
  if (madeFolder && !isFolder(platform, places.local)) {
    return { ok: false, why: `the folder ${places.local.windows} is not there` };
  }
  const icon = ownIcon(platform);
  const link = buildShellLink({
    target: TARGET,
    args: wanted.args,
    name: NAME,
    icon: places.icon.windows,
  });
  if (madeFolder) {
    attempt(`cannot make the folder ${places.iconFolder.windows}`, () => {
      files.mkdirp(places.iconFolder.path);
    });
  }
  attempt(`cannot write ${places.icon.windows}`, () => {
    files.writeBytes(places.icon.path, icon);
  });
  attempt(`cannot write ${places.link.windows}`, () => {
    files.writeBytes(places.link.path, link);
  });
  return {
    ok: true,
    places,
    args: wanted.args,
    before: found.kind === 'other' ? found.started.args : null,
    renewed: found.kind === 'this',
    madeFolder,
  };
}

function notOurs(place: Place, what: string): string {
  return `${place.windows} is not ${what} skydeck wrote${what === 'a shortcut' ? ' (Edge may have made it for the app)' : ''}: move or rename it, then run skydeck window --shortcut again`;
}

function anothers({ checkout, distribution }: Started): string {
  return `the shortcut in the Start menu starts another skydeck (${checkout} in ${distribution}); to take it over, run skydeck window --shortcut`;
}

/** What removeShortcut did; `found` is what was at the place. */
export interface Removed {
  found: Found;
  /** The Windows paths of the files it removed. */
  removed: string[];
  /** Why a file that was to go is still there, or why it could not be looked at. */
  failed: string | null;
}

/**
 * Takes this skydeck's shortcut away, then its icon and the icon's folder when that is empty. A
 * shortcut that is another skydeck's or not a skydeck's stays, and the icon with it; with none
 * there, an icon left over goes when it holds exactly skydeck's bytes. Never throws for a file
 * that cannot be read or removed: `failed` says it, beside what was removed before.
 */
export function removeShortcut(platform: Platform, places: Places): Removed {
  const { files } = platform;
  const result: Removed = { found: { kind: 'none' }, removed: [], failed: null };
  const remove = (place: Place): void => {
    attempt(`cannot remove ${place.windows}`, () => {
      files.remove(place.path);
    });
    result.removed.push(place.windows);
  };
  try {
    const found = findShortcut(platform, places);
    result.found = found;
    if (found.kind === 'other' || found.kind === 'foreign') return result;
    // The shortcut first: an icon that cannot be judged must not keep it.
    if (found.kind === 'this') remove(places.link);
    const icon = findIcon(platform, places, found);
    if (icon === 'ours') {
      remove(places.icon);
      try {
        files.rmdir(places.iconFolder.path);
      } catch {
        // Not empty (Edge's profile is in it), or not to be removed: it stays.
      }
    }
  } catch (error) {
    if (!(error instanceof SkydeckError)) throw error;
    result.failed = error.message;
  }
  return result;
}

/** Whether the icon the shortcut needs is there. */
export function iconIsThere(platform: Platform, places: Places): boolean {
  return readPlace(platform, places.icon, Number.MAX_SAFE_INTEGER) !== null;
}

/**
 * Whether what a shortcut starts is known to be gone: it names this distribution, and its script
 * is not there. False when that cannot be told.
 */
export function checkoutIsGone(platform: Platform, started: Started): boolean {
  if (started.distribution !== platform.env['WSL_DISTRO_NAME']) return false;
  const script = readablePath(platform.env, `${started.checkout}/${SCRIPT}`);
  if (script === null) return false;
  try {
    return platform.files.stat(script) === null;
  } catch {
    return false;
  }
}

/** Whether this skydeck's shortcut is in the Start menu; false when that cannot be told. */
export function hasShortcut(platform: Platform, window: WindowConfig): boolean {
  try {
    const at = shortcutPlaces(platform, window);
    return at.ok && findShortcut(platform, at.places).kind === 'this';
  } catch {
    return false;
  }
}

/** What the settings screen says of the shortcut (S2 12.13), sanitised. Never throws a SkydeckError. */
export function shortcutPayload(platform: Platform, window: WindowConfig): ShortcutPayload {
  const cannot = (why: string): ShortcutPayload => ({ state: 'cannot', why: sanitize(why) });
  const wanted = shortcutArguments(platform);
  if (!wanted.ok) return cannot(wanted.why);
  const at = shortcutPlaces(platform, window);
  if (!at.ok) return cannot(at.why);
  try {
    const found = findShortcut(platform, at.places);
    switch (found.kind) {
      case 'none':
      case 'this':
        return { state: found.kind, why: null };
      case 'other':
        return { state: 'other', why: sanitize(anothers(found.started)) };
      case 'foreign':
        return { state: 'foreign', why: sanitize(notOurs(at.places.link, 'a shortcut')) };
    }
  } catch (error) {
    if (!(error instanceof SkydeckError)) throw error;
    return cannot(error.message);
  }
}

/**
 * The page's click (S2 12.13): the file `skydeck window --shortcut` writes, but another skydeck's
 * is never taken over. `lines` is what to tell the user; a failure is the command's own words.
 */
export function addShortcut(
  platform: Platform,
  window: WindowConfig,
): { ok: true; lines: string[] } | { ok: false; error: string } {
  try {
    const written = writeShortcut(platform, window, { takeOver: false });
    return written.ok
      ? { ok: true, lines: [`To pin it: ${PIN_STEPS}.`] }
      : { ok: false, error: notWritten(written.why) };
  } catch (error) {
    if (!(error instanceof SkydeckError)) throw error;
    return { ok: false, error: error.message };
  }
}

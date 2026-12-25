// The words of the shortcut in the Windows Start menu (S2 5.6): what `skydeck window --shortcut`
// and `--remove-shortcut` print, what `skydeck uninstall` says of it (S2 16.2) and doctor's line
// (S2 16.3). What is done, and to which files, is src/window/shortcut.ts's. Every line is sanitised:
// a shortcut that is not this skydeck's can hold anything.
import type { WindowConfig } from '../platform/config.ts';
import { SkydeckError } from '../platform/errors.ts';
import type { Platform } from '../platform/types.ts';
import { sanitize } from '../text/sanitize.ts';
import {
  checkoutIsGone,
  findShortcut,
  iconIsThere,
  removeShortcut,
  shortcutPlaces,
  TARGET,
  writeShortcut,
} from '../window/shortcut.ts';
import type { Removed } from '../window/shortcut.ts';
import type { Context } from './context.ts';

const NO_INTEROP =
  'WSL_INTEROP is not set: Windows programs cannot be started from this WSL, so a click on the shortcut will start the server but open no window';

/** `skydeck window --shortcut`: writes or renews the shortcut and its icon, and starts nothing. */
export function makeShortcut(ctx: Context, window: WindowConfig): void {
  const { platform, io } = ctx;
  const written = writeShortcut(platform, window);
  if (!written.ok) {
    throw new SkydeckError(sanitize(`no shortcut was written: ${written.why}`));
  }
  const { places, args, before, renewed, madeFolder } = written;
  const verb = renewed ? 'renewed' : 'wrote';
  const say = (line: string): void => io.stdout(`${sanitize(line)}\n`);
  say(`${verb} ${places.link.windows}${before === null ? '' : `; it started ${before} before`}`);
  if (madeFolder) say(`made the folder ${places.iconFolder.windows}`);
  say(`${verb} ${places.icon.windows}`);
  say(`A click on the shortcut runs: ${TARGET} ${args}`);
  say("It starts WSL and the window's server when they do not run, and opens the window.");
  say(
    'To keep it on the taskbar: open Start, type skydeck, right-click it, Pin to taskbar. To take it away: skydeck window --remove-shortcut',
  );
  const interop = platform.env['WSL_INTEROP'];
  if (interop === undefined || interop === '') io.stderr(`skydeck: ${NO_INTEROP}\n`);
}

/** The lines of a removal: each file that went, or the shortcut that was left alone and why. */
function removalLines({ found, removed }: Removed, link: string): string[] {
  if (found.kind === 'other') return [`left ${link} alone: it starts ${found.started.args}`];
  if (found.kind === 'foreign') return [`left ${link} alone: skydeck did not write it`];
  const lines = removed.map((path) => `removed ${path}`);
  if (removed.includes(link)) {
    lines.push(
      'a skydeck you pinned to the taskbar stays there: right-click it, Unpin from taskbar',
    );
  }
  return lines;
}

/** `skydeck window --remove-shortcut`: this skydeck's shortcut and its icon go. */
export function takeShortcutAway(ctx: Context, window: WindowConfig): void {
  const { platform, io } = ctx;
  const at = shortcutPlaces(platform, window);
  if (!at.ok) throw new SkydeckError(sanitize(at.why));
  const done = removeShortcut(platform, at.places);
  const lines = removalLines(done, at.places.link.windows);
  if (lines.length === 0 && done.failed === null) lines.push("there is no shortcut of skydeck's");
  for (const line of lines) io.stdout(`${sanitize(line)}\n`);
  if (done.failed !== null) throw new SkydeckError(sanitize(done.failed));
}

/**
 * The same as a part of `skydeck uninstall`: silent when there is none or no place to look at, and
 * a file that cannot be removed is one line on standard error, never the end of the uninstall.
 */
export function uninstallShortcut(ctx: Context, window: WindowConfig): void {
  const { platform, io } = ctx;
  const at = shortcutPlaces(platform, window);
  if (!at.ok) return;
  const done = removeShortcut(platform, at.places);
  for (const line of removalLines(done, at.places.link.windows)) io.stdout(`${sanitize(line)}\n`);
  if (done.failed !== null) io.stderr(`skydeck: ${sanitize(done.failed)}\n`);
}

/** doctor's one line about the shortcut. */
export function shortcutLine(
  platform: Platform,
  window: WindowConfig,
): { kind: 'ok' | 'info' | 'problem'; text: string } {
  const at = shortcutPlaces(platform, window);
  const info = (text: string): { kind: 'info'; text: string } => ({ kind: 'info', text });
  if (!at.ok) return info(`the shortcut in the Start menu: cannot be told: ${at.why}`);
  const { places } = at;
  const link = places.link.windows;
  try {
    const found = findShortcut(platform, places);
    switch (found.kind) {
      case 'none':
        return info("no shortcut of skydeck's in the Start menu");
      case 'foreign':
        return info(`the shortcut in the Start menu, ${link}: skydeck did not write it`);
      case 'this':
        return iconIsThere(platform, places)
          ? { kind: 'ok', text: `the shortcut in the Start menu: ${link}` }
          : info(
              `the shortcut in the Start menu, ${link}: its icon ${places.icon.windows} is missing`,
            );
      case 'other':
        break;
    }
    const { started } = found;
    if (!platform.env['WSL_DISTRO_NAME']) {
      return info(
        `the shortcut in the Start menu, ${link}, starts ${started.args}; whether that is this skydeck cannot be told: WSL_DISTRO_NAME is not set`,
      );
    }
    return checkoutIsGone(platform, started)
      ? {
          kind: 'problem',
          text: `the shortcut in the Start menu, ${link}, starts skydeck in ${started.checkout}, which is not there any more; run skydeck window --shortcut to renew it`,
        }
      : info(`the shortcut in the Start menu, ${link}, starts another skydeck: ${started.args}`);
  } catch (error) {
    if (!(error instanceof SkydeckError)) throw error;
    return info(`the shortcut in the Start menu: cannot be told: ${error.message}`);
  }
}

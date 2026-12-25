/**
 * The shortcut in the Start menu (S2 5.6) on the stand-in C: drive of a server's sandbox
 * (`serverSandbox`, started with a WSL_DISTRO_NAME), written as `skydeck window --shortcut` does.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Platform } from '../../src/platform/types.ts';
import { writeShortcut } from '../../src/window/shortcut.ts';
import type { ServerSandbox } from './window.ts';

const PROGRAMS = 'Users/me/AppData/Roaming/Microsoft/Windows/Start Menu/Programs';

export function shortcutPath(d: ServerSandbox): string {
  return join(d.cDrive, PROGRAMS, 'skydeck.lnk');
}

/** Writes it for the sandbox's skydeck, or for the one `platform` changes that into. */
export function putShortcut(d: ServerSandbox, platform: Partial<Platform> = {}): void {
  mkdirSync(join(d.cDrive, PROGRAMS), { recursive: true });
  mkdirSync(join(d.cDrive, 'Users/me/AppData/Local/Microsoft/Edge'), { recursive: true });
  const written = writeShortcut({ ...d.platform, ...platform }, d.deck.config.window, {
    takeOver: true,
  });
  assert.ok(written.ok, written.ok ? '' : written.why);
}

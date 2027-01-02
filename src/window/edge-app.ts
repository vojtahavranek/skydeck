/**
 * skydeck installed as an app in the window's Edge profile (S2 5.3): the app's id, whether that app
 * is there, and which app `skydeck window` opens. Nothing here starts a program or writes: one
 * folder of the profile is looked at. An id that is not installed must never reach Edge, which
 * opens an empty window for it.
 */

import { createHash } from 'node:crypto';
import { join } from 'node:path';

import type { WindowConfig } from '../platform/config.ts';
import type { FileInfo, Platform } from '../platform/types.ts';
import { driveC, readableWindowsPath } from './drive.ts';
import type { AppPayload } from './protocol.ts';
import { deriveProfileDirUnder } from './windows.ts';

/** Where Edge keeps an installed app's icons, one folder per app, below the profile folder. */
const APPS = 'Default\\Web Applications\\Manifest Resources';

/** `window.appId` that always opens the plain window. */
export const APP_OFF = 'off';

/**
 * The id Edge gives skydeck installed from `http://127.0.0.1:<port>/`: the first 16 bytes of the
 * SHA-256 of the SHA-256 of the manifest's id (that address), each half byte as a letter a to p.
 */
export function edgeAppId(port: number): string {
  const once = createHash('sha256').update(`http://127.0.0.1:${port}/`).digest();
  const twice = createHash('sha256').update(once).digest();
  let id = '';
  for (const byte of twice.subarray(0, 16)) {
    id += String.fromCharCode(0x61 + (byte >> 4), 0x61 + (byte & 15));
  }
  return id;
}

/**
 * Whether the app `id` is installed in the profile folder `profileDir` (a Windows path): its folder
 * is there with something in it. `unknown` when that cannot be told: a folder on a drive WSL does
 * not show, or one that cannot be read.
 */
export function appState(
  platform: Pick<Platform, 'env' | 'files'>,
  profileDir: string,
  id: string,
): 'installed' | 'absent' | 'unknown' {
  const root = readableWindowsPath(platform.env, profileDir.slice(0, 3));
  const folder = readableWindowsPath(platform.env, `${profileDir}\\${APPS}\\${id}`);
  if (root === null || folder === null) return 'unknown';
  const isFolder = (info: FileInfo | null): boolean => info?.kind === 'dir';
  try {
    if (!isFolder(platform.files.stat(root))) return 'unknown';
    return isFolder(platform.files.stat(folder)) && platform.files.list(folder).length > 0
      ? 'installed'
      : 'absent';
  } catch {
    return 'unknown';
  }
}

/**
 * The app `skydeck window` opens, null for the plain window, and what to tell the user about it.
 * `window.appId` "off": never an app. An id there: that app, unless it is known not to be in the
 * profile. null: the app of this port, when it is known to be there.
 */
export function appToOpen(
  platform: Pick<Platform, 'env' | 'files'>,
  window: WindowConfig,
  profileDir: string,
  port: number,
): { id: string | null; note: string | null } {
  if (window.appId === APP_OFF) return { id: null, note: null };
  if (window.appId === null) {
    const id = edgeAppId(port);
    return { id: appState(platform, profileDir, id) === 'installed' ? id : null, note: null };
  }
  if (appState(platform, profileDir, window.appId) === 'absent') {
    return {
      id: null,
      note: "window.appId names an app that is not installed in the window's profile: opening the plain window",
    };
  }
  return { id: window.appId, note: null };
}

/** The window's profile folder: `window.profileDir`, or derived (S2 5.4); null when it cannot be. */
function profileDirOf(
  platform: Pick<Platform, 'env' | 'files'>,
  window: WindowConfig,
): string | null {
  if (window.profileDir !== null) return window.profileDir;
  const drive = driveC(platform.env);
  if (drive === null) return null;
  const derived = deriveProfileDirUnder(platform.files, join(drive, 'Users'));
  return derived.ok ? derived.dir : null;
}

/** `text` as a property list holds it. */
function plistText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * On a Mac (S2 5.3): the app a Chromium browser wrote for skydeck's page installed in the profile
 * folder `profileDir`, in `~/Applications/<browser> Apps.localized`; null when there is none. Its
 * property list names the profile (by its real path) and the id, so the same page installed from
 * the user's own browser is not taken for it. What cannot be read is passed over.
 */
export function macApp(
  { files, homeDir }: Pick<Platform, 'files' | 'homeDir'>,
  profileDir: string,
  port: number,
): string | null {
  const readable = <T>(read: () => T | null, otherwise: T): T => {
    try {
      return read() ?? otherwise;
    } catch {
      return otherwise;
    }
  };
  const profile = readable(() => files.realpath(profileDir), profileDir);
  const inProfile = `<string>${plistText(profile)}/`;
  const ofPage = `/_crx_${edgeAppId(port)}</string>`;
  const applications = join(homeDir, 'Applications');
  const inside = (folder: string, end: string): string[] =>
    readable(() => files.list(folder), [])
      .filter((name) => name.endsWith(end))
      .map((name) => join(folder, name));
  return (
    inside(applications, ' Apps.localized')
      .flatMap((folder) => inside(folder, '.app'))
      .find((app) =>
        readable(() => files.readText(join(app, 'Contents', 'Info.plist')), '')
          .split('\n')
          .some((line) => line.includes(inProfile) && line.includes(ofPage)),
      ) ?? null
  );
}

/** What the settings screen says of the app (S2 12.13): that of `window.appId`, or the port's. */
export function appPayload(
  platform: Pick<Platform, 'env' | 'files'>,
  window: WindowConfig,
  port: number,
): AppPayload {
  const off = window.appId === APP_OFF;
  const profileDir = profileDirOf(platform, window);
  if (profileDir === null) return { installed: null, off };
  const id = window.appId === null || off ? edgeAppId(port) : window.appId;
  const state = appState(platform, profileDir, id);
  return { installed: state === 'unknown' ? null : state === 'installed', off };
}

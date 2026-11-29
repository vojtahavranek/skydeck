/**
 * Issue #205 (S2 7.2, 4.2): the window's light or dark, in `<stateDir>/theme`, for a program that
 * cannot ask a terminal (a status line, a script: they run without one). The file holds one word and
 * a newline, `light\n` or `dark\n`, and nothing else.
 *
 * The word is the one of the background colour the server answers OSC 11 from (the page that had
 * focus last, `TerminalHub.setTheme`), only when that colour is exactly `#rrggbb`: dark when its
 * perceived brightness, (299 R + 587 G + 114 B) / 1000, is below 128, else light. Another colour
 * leaves the file as it is, and so does a server with no page yet: the file holds the last known
 * word, also while no window is open.
 *
 * At each report of a usable colour the file is looked at, and written when it does not hold
 * exactly that word and a newline — whoever changed it since (a hand edit, a removal, another
 * server on the same state folder: each writes the word of its own window, the latest report
 * wins). Nothing is remembered between reports, and nothing is read at the start. Only a regular
 * file is read (`lstat` first): anything else at the path — a symbolic link, a named pipe, whose
 * read would never return, a folder — has no word, so the write is tried, and replaces a link or a
 * pipe with the regular file (a folder makes it fail). The write is whole: a temporary file beside
 * it, mode 600, then a rename over it. A write that fails changes nothing else: one line is logged
 * for a run of failures (the next after a write that worked), and the next report tries again.
 * Nothing here throws.
 */
import type { Files } from '../platform/types.ts';
import { failureKind } from './auth.ts';
import type { ThemePayload } from './protocol.ts';

export type ThemeWord = 'light' | 'dark';

/** As the other files skydeck writes in the state folder (its logs, a note being edited). */
const MODE = 0o600;

/** The word of a background colour: null for one that is not exactly `#rrggbb`. */
export function themeWordOf(bg: string): ThemeWord | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(bg)) return null;
  const channel = (at: number): number => Number.parseInt(bg.slice(at, at + 2), 16);
  // Compared in thousandths, so that no rounding decides a colour at the boundary.
  return 299 * channel(1) + 587 * channel(3) + 114 * channel(5) < 128_000 ? 'dark' : 'light';
}

export interface ThemeFile {
  /** The colours the server answers OSC 10 and 11 from now; writes their word when the file does
   *  not hold it. */
  report(theme: ThemePayload): void;
}

export interface ThemeFileDeps {
  files: Files;
  /** `<stateDir>/theme`. */
  path: string;
  /** server.log; must not throw. */
  log: (line: string) => void;
}

export function createThemeFile(deps: ThemeFileDeps): ThemeFile {
  const { files, path, log } = deps;
  let failing = false;
  return {
    report(theme) {
      const word = themeWordOf(theme.bg);
      if (word === null) return;
      const text = `${word}\n`;
      if (holds(files, path, text)) return;
      let temp: string | null = null;
      try {
        temp = files.createTempBeside(path, text, MODE);
        files.rename(temp, path);
        temp = null;
        failing = false;
      } catch (error) {
        if (!failing) log(`theme: ${path} was not written (${failureKind(error)})`);
        failing = true;
      } finally {
        if (temp !== null) {
          try {
            files.remove(temp);
          } catch {
            // The failure is logged; a leftover temporary is skydeck's own (uninstall --purge).
          }
        }
      }
    },
  };
}

/** Whether `path` is a regular file that holds exactly `text`; false when it cannot be told. */
function holds(files: Files, path: string, text: string): boolean {
  try {
    const info = files.lstat(path);
    if (info?.kind !== 'file' || info.size !== text.length) return false;
    return files.readText(path) === text;
  } catch {
    return false; // Not readable: the write is tried (and a failure logged).
  }
}

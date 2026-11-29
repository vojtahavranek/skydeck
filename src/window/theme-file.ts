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
 * The file is written only when the word differs from the one written last (read from the file
 * once, when the server starts), whole: a temporary file beside it, mode 600, then a rename over it.
 * A write that fails changes nothing else: it is logged once (one line for a run of failures, the
 * next after a write that worked), and the next report of a word other than the last written tries
 * again. Nothing here throws.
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
  /** The colours the server answers OSC 10 and 11 from now; writes the file when its word is new. */
  report(theme: ThemePayload): void;
}

export interface ThemeFileDeps {
  files: Files;
  /** `<stateDir>/theme`. */
  path: string;
  /** server.log; must not throw. */
  log: (line: string) => void;
}

/** Reads the file once, now: the word it holds is the one written last. */
export function createThemeFile(deps: ThemeFileDeps): ThemeFile {
  const { files, path, log } = deps;
  let written: ThemeWord | null = readWord(files, path);
  let failing = false;
  return {
    report(theme) {
      const word = themeWordOf(theme.bg);
      if (word === null || word === written) return;
      let temp: string | null = null;
      try {
        temp = files.createTempBeside(path, `${word}\n`, MODE);
        files.rename(temp, path);
        temp = null;
        written = word;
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

function readWord(files: Files, path: string): ThemeWord | null {
  try {
    const text = files.readText(path);
    if (text === 'light\n') return 'light';
    if (text === 'dark\n') return 'dark';
    return null;
  } catch {
    return null; // Not readable: the first word is written (or that fails, and is logged).
  }
}

/**
 * Parsing of what the kernel exposes under /proc/<pid>/, and of the start a Mac's `ps` prints
 * (design 5.3, 5.5). Pure: no file I/O.
 */

/** Index of field 4 (ppid) among the fields after the command name (field 3 is index 0). */
const PARENT_INDEX = 1;
/** Index of field 22 among the fields after the command name (field 3 is index 0). */
const START_INDEX = 19;

/**
 * One numeric field of a /proc/<pid>/stat line, counted after the LAST ')' — the command name
 * (field 2) is parenthesised and may itself contain spaces and parentheses. null when the field is
 * absent, not digits, or too large to be compared exactly (not a safe integer).
 */
function numericField(line: string, index: number): number | null {
  const close = line.lastIndexOf(')');
  if (close === -1) return null;
  const fields = line
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const field = fields[index];
  if (field === undefined || !/^[0-9]+$/.test(field)) return null;
  const value = Number(field);
  return Number.isSafeInteger(value) ? value : null;
}

/** Field 22 (starttime) of a /proc/<pid>/stat line; null as `numericField` says. */
export function procStartFromStat(line: string): number | null {
  return numericField(line, START_INDEX);
}

/** Field 4 (ppid) of a /proc/<pid>/stat line, 0 for a process without a parent; null as `numericField` says. */
export function parentPidFromStat(line: string): number | null {
  return numericField(line, PARENT_INDEX);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
/** `Thu Nov  5 09:12:33 2026`: a one-digit day after two spaces. */
const LSTART =
  /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( [1-9]|[1-3][0-9]) ([0-2][0-9]):([0-5][0-9]):([0-5][0-9]) ([0-9]{4})$/;

/**
 * A process's start as a Mac gives it, the text of `ps -o lstart=` in the C locale's English, to
 * whole seconds since 1970; null for anything else, a weekday that is not the date's included.
 * skydeck's own readings (Node, the hook, the keeper) ask `ps` with `TZ=UTC`, and so does Claude
 * Code for its live-session file: 'utc'. 'local' reads the machine's local time, where an hour
 * that comes twice is the earlier of the two.
 */
export function procStartFromLstart(text: string, zone: 'utc' | 'local'): number | null {
  const match = LSTART.exec(text.trim());
  if (match === null) return null;
  const [, weekday = '', monthName = '', ...numbers] = match;
  const month = MONTHS.indexOf(monthName);
  const [day = 0, hour = 0, minute = 0, second = 0, year = 0] = numbers.map(Number);
  const utc = new Date(Date.UTC(year, month, day, hour, minute, second));
  // A day or an hour out of range rolls over into another date.
  if (
    month === -1 ||
    utc.getUTCDate() !== day ||
    utc.getUTCHours() !== hour ||
    WEEKDAYS[utc.getUTCDay()] !== weekday
  ) {
    return null;
  }
  const at = zone === 'utc' ? utc : new Date(year, month, day, hour, minute, second);
  const seconds = at.getTime() / 1000;
  return seconds >= 0 ? seconds : null;
}

// A byte-order mark is a character like any other in an argument: keep it.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * /proc/<pid>/cmdline bytes → arguments: UTF-8 decode, split on NUL, drop the last element when
 * empty (the kernel terminates every argument with NUL). [] for empty input.
 */
export function argvFromCmdline(bytes: Uint8Array): string[] {
  const parts = utf8.decode(bytes).split('\0');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

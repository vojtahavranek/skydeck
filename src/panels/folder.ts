/**
 * Panels on disk (design 9.1): each folder of `<configDir>/panels/` is one, with `panel.html`, its
 * page, and `panel.json`, its title and, if it needs data, its program. A look reads no page, and
 * `panel.json` again only when the file changed, since the window's server looks every two seconds;
 * the page is read when the panel is opened. A folder that is not right is listed with one sentence
 * that says why. Nothing of a panel runs here.
 */
import { join } from 'node:path';

import type { FileInfo, Files } from '../platform/types.ts';
import { sanitize } from '../text/sanitize.ts';

export const PANEL_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** More folders than this are not listed. */
export const MAX_PANELS = 50;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 16 * 1024;
/** In characters (code points), once sanitised. */
export const MAX_TITLE_LENGTH = 60;
export const MAX_PROGRAM_WORDS = 32;
export const MAX_WORD_LENGTH = 1024;

const PAGE = 'panel.html';
export const MANIFEST = 'panel.json';

export interface Panel {
  /** The folder's name: foreign text while `problem` is not null. */
  name: string;
  /** Sanitised; the folder's name while there is none. */
  title: string;
  /** The program and its arguments; null for a panel that is only a page. */
  program: string[] | null;
  /** The inode of the folder, of what it leads to for a symbolic link. */
  ino: bigint;
  /** Why it cannot be turned on or opened; null when it can. */
  problem: string | null;
  /** What `panel.json` held at this look, and the file it was read from: for the next look. */
  manifest: ManifestLook | null;
}

interface ManifestLook {
  file: FileInfo;
  read: Manifest;
}

interface Manifest {
  title: string | null;
  program: string[] | null;
  problem: string | null;
}

/**
 * The panels in `dir`, by name, at most MAX_PANELS; none when there is no such directory. Names
 * that start with `.` and what is no folder are skipped. `last` is what the look before returned.
 * Throws only when the directory itself cannot be read.
 */
export function readPanels(
  files: Files,
  dir: string,
  uid: number,
  last: readonly Panel[] = [],
): Panel[] {
  const parent = files.stat(dir);
  if (parent?.kind !== 'dir') return [];
  const unsafe = unsafeFolder(parent, uid, 'the panels folder');
  const panels: Panel[] = [];
  for (const name of files.list(dir)) {
    if (panels.length === MAX_PANELS) break;
    if (name.startsWith('.')) continue;
    const before = last.find((panel) => panel.name === name);
    const panel = readPanel(files, join(dir, name), name, uid, before);
    if (panel !== null) panels.push(unsafe === null ? panel : { ...panel, problem: unsafe });
  }
  return panels;
}

/** The panel in the folder `path`, under the name `name`; null when `path` is no folder. */
export function readPanel(
  files: Files,
  path: string,
  name: string,
  uid: number,
  before?: Panel,
): Panel | null {
  let folder: FileInfo | null;
  try {
    folder = files.stat(path);
  } catch {
    return null; // a link that leads back to itself
  }
  if (folder?.kind !== 'dir') return null;
  const panel = { name, title: name, program: null, ino: folder.ino, manifest: null };
  const unsafe =
    (PANEL_NAME.test(name)
      ? null
      : "the folder's name may hold small letters, digits and - only, at most 40, and not start with -") ??
    unsafeFolder(folder, uid, 'the folder');
  if (unsafe !== null) return { ...panel, problem: unsafe };
  try {
    const manifest = readManifest(files, join(path, MANIFEST), before?.manifest ?? null);
    if (typeof manifest === 'string') return { ...panel, problem: manifest };
    const { title, program, problem } = manifest.read;
    return {
      ...panel,
      title: title ?? name,
      program,
      problem: problem ?? fileProblem(files.lstat(join(path, PAGE)), PAGE, MAX_PAGE_BYTES),
      manifest,
    };
  } catch (error) {
    return { ...panel, problem: `the folder cannot be read (${codeOf(error)})` };
  }
}

/** The page of the panel `name` of `dir`, read now, or why it cannot be shown. */
export function readPage(
  files: Files,
  dir: string,
  name: string,
): { html: string } | { problem: string } {
  const path = join(dir, name, PAGE);
  try {
    const problem = fileProblem(files.lstat(path), PAGE, MAX_PAGE_BYTES);
    if (problem !== null) return { problem };
    const html = textOf(files.readBytes(path, 0, MAX_PAGE_BYTES));
    return html === null ? { problem: `${PAGE} is not UTF-8` } : { html };
  } catch (error) {
    return { problem: `${PAGE} cannot be read (${codeOf(error)})` };
  }
}

function codeOf(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';
}

/** Another user who can write there could put a program of theirs into a panel that is on. */
function unsafeFolder(folder: FileInfo, uid: number, what: string): string | null {
  if (folder.uid !== uid) return `${what} belongs to another user`;
  if ((folder.mode & 0o002) !== 0) return `${what} can be written by every user`;
  return null;
}

/** By `lstat`: a link could lead anywhere, and opening a FIFO would stop the whole server. */
function fileProblem(info: FileInfo | null, name: string, maxBytes: number): string | null {
  if (info === null) return `${name} is missing`;
  if (info.kind !== 'file') return `${name} is not a plain file`;
  if (info.size > maxBytes) return `${name} is larger than ${sizeText(maxBytes)}`;
  return null;
}

const sizeText = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${bytes / 1024} KB` : `${bytes / 1024 / 1024} MB`;

function textOf(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** `panel.json` at `path`, `before` when the file is the one read then; or why there is none. */
function readManifest(
  files: Files,
  path: string,
  before: ManifestLook | null,
): ManifestLook | string {
  const file = files.lstat(path);
  const problem = fileProblem(file, MANIFEST, MAX_MANIFEST_BYTES);
  if (file === null || problem !== null) return problem ?? `${MANIFEST} is missing`;
  if (
    before !== null &&
    before.file.ino === file.ino &&
    before.file.mtimeNs === file.mtimeNs &&
    before.file.size === file.size
  ) {
    return before;
  }
  const text = textOf(files.readBytes(path, 0, MAX_MANIFEST_BYTES));
  return { file, read: text === null ? broken(`${MANIFEST} is not UTF-8`) : parseManifest(text) };
}

const broken = (problem: string, title: string | null = null): Manifest => ({
  title,
  program: null,
  problem,
});

/** Keys this version does not know are left alone: a later one may add some. */
function parseManifest(text: string): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return broken(`${MANIFEST} is not JSON`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return broken(`${MANIFEST} is not a JSON object`);
  }
  const { title: given, program } = value as { title?: unknown; program?: unknown };
  if (typeof given !== 'string') return broken(`${MANIFEST} has no "title" that is a text`);
  const title = sanitize(given.toWellFormed()).trim();
  const length = [...title].length;
  if (length < 1 || length > MAX_TITLE_LENGTH) {
    return broken(`the "title" in ${MANIFEST} must have 1 to ${MAX_TITLE_LENGTH} characters`);
  }
  if (program === undefined) return { title, program: null, problem: null };
  if (!Array.isArray(program) || program.length < 1 || program.length > MAX_PROGRAM_WORDS) {
    const what = `a list of 1 to ${MAX_PROGRAM_WORDS} words`;
    return broken(`the "program" in ${MANIFEST} must be ${what}`, title);
  }
  if (!program.every(isWord)) {
    const what = `a text of 1 to ${MAX_WORD_LENGTH} characters without NUL`;
    return broken(`each word of the "program" in ${MANIFEST} must be ${what}`, title);
  }
  return { title, program, problem: null };
}

function isWord(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.length <= MAX_WORD_LENGTH &&
    !value.includes('\0')
  );
}

/**
 * Panels from GitHub (design 7.5): `skydeck panel add`, `update` and `remove`. A repository is
 * cloned into a folder of its own beside the panels; the panel, which is the whole repository or the
 * one top-level folder of it that was named, is looked at as the window looks at a panel, and only
 * then renamed into its place, turned off. Nothing of a panel is run here, and nothing the
 * user may have written is deleted at once: what an update replaces or a removal takes away stays
 * in `panels/.previous/<name>` until the next one of that name.
 */
import { join } from 'node:path';

import { SkydeckError } from '../platform/errors.ts';
import { NS_PER_DAY } from '../platform/time.ts';
import type { Files, Platform } from '../platform/types.ts';
import { describeError } from '../sessions/problems.ts';
import type { Store } from '../store/store.ts';
import { commitOf, gitEnv, gitOn } from '../update/git.ts';
import type { Git } from '../update/git.ts';
import { MANIFEST, MAX_PANELS, PANEL_NAME, readPanel, readPanels } from './folder.ts';
import type { Panel } from './folder.ts';
import { OBJECT_ID, forget, originOf, readRecord, setOrigin } from './record.ts';
import type { Origin, OriginFolder } from './record.ts';

export interface PanelsPlace {
  platform: Platform;
  store: Store;
  /** `<configDir>/panels`. */
  dir: string;
}

/** An owner and a repository as GitHub allows them; what `.` and `..` would mean is refused below. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const PREVIOUS = '.previous';
/** A clone that has not been looked at yet. */
const ADDING = /^\.adding-[0-9a-f]{12}$/;

/** Where on GitHub a panel is. */
export interface Source {
  /** `<owner>/<repository>`. */
  repo: string;
  /** A top-level folder of it, which has a panel's name; null for the whole repository. */
  folder: string | null;
}

/** `text` as `<owner>/<repository>` or `<owner>/<repository>/<folder>`; null for all else. */
export function sourceOf(text: string): Source | null {
  const [owner = '', name = '', folder = null, ...more] = text.split('/');
  const repo = `${owner}/${name}`;
  if (more.length > 0 || !REFERENCE.test(repo) || name === '.' || name === '..') return null;
  return folder === null || PANEL_NAME.test(folder) ? { repo, folder } : null;
}

const sourceText = ({ repo, folder }: Source): string =>
  folder === null ? repo : `${repo}/${folder}`;

export interface Fetched {
  panel: Panel;
  from: Origin;
}

/** The panels in the folders at the top of a repository that is none itself. */
export interface Listed {
  kind: 'listed';
  /** By name, at most MAX_PANELS; also those that could not be added, with their `problem`. */
  panels: Panel[];
  /** How many more there are. */
  more: number;
}

/**
 * Fetches `source` as the panel `name`, turned off. Both have been checked. A repository that only
 * holds panels in folders is not guessed about: they are listed, and nothing is added.
 */
export async function addPanel(
  place: PanelsPlace,
  source: Source,
  name: string,
): Promise<({ kind: 'added' } & Fetched) | Listed> {
  const { files, uid } = place.platform;
  const path = join(place.dir, name);
  const refuseTaken = (): void => {
    if (files.lstat(path) === null) return;
    throw new SkydeckError(
      `there is a panel "${name}" already; update it with skydeck panel update ${name}, or give this one another name with --name`,
    );
  };
  refuseTaken();
  if (readPanels(files, place.dir, uid).length >= MAX_PANELS) {
    throw new SkydeckError(`there are ${MAX_PANELS} panels already, the most skydeck shows`);
  }
  const unchanged = 'nothing was added';
  return withClone(place, source, unchanged, (clone) => {
    const listed = source.folder === null ? panelsIn(place, clone.path) : null;
    if (listed !== null) return listed;
    refuseUnusable(place, source, clone, name, unchanged);
    refuseTaken(); // it may have come while git ran
    attempt(`cannot put the panel at ${path}`, () => files.rename(clone.path, path));
    return { kind: 'added', ...keepOrigin(place, name, clone.at) };
  });
}

/**
 * The top-level folders of the clone `root` that hold a `panel.json`; null when it holds one itself
 * or none does. A link is no folder here: it could lead out of the clone.
 */
function panelsIn({ platform: { files, uid } }: PanelsPlace, root: string): Listed | null {
  if (files.lstat(join(root, MANIFEST)) !== null) return null;
  const names = files.list(root).filter((name) => {
    const path = join(root, name);
    if (name.startsWith('.') || files.lstat(path)?.kind !== 'dir') return false;
    return files.lstat(join(path, MANIFEST)) !== null;
  });
  if (names.length === 0) return null;
  const panels = names
    .slice(0, MAX_PANELS)
    .map((name) => readPanel(files, join(root, name), name, uid))
    .filter((panel) => panel !== null);
  return { kind: 'listed', panels, more: names.length - panels.length };
}

export type Updated =
  { kind: 'same'; from: Origin } | ({ kind: 'updated'; previous: string } & Fetched);

/**
 * Fetches a panel that was added again. The same commit, for a folder of a repository the same
 * content of that folder, changes nothing, and it stays on.
 */
export async function updatePanel(place: PanelsPlace, name: string): Promise<Updated> {
  const { platform, store, dir } = place;
  const { files } = platform;
  const path = pathOf(place, name);
  const folder = files.stat(path);
  const from = folder === null ? null : originOf(folder, readRecord(store).get(name));
  if (from === null) {
    throw new SkydeckError(
      `skydeck did not fetch the panel "${name}", so it cannot update it; its files are in ${path}`,
    );
  }
  if (files.lstat(path)?.kind === 'symlink') {
    throw new SkydeckError(
      `${path} is a symbolic link; skydeck updates only a folder that is in ${dir} itself`,
    );
  }
  const source = { repo: from.repo, folder: from.folder?.name ?? null };
  const unchanged = 'nothing was changed';
  return withClone<Updated>(place, source, unchanged, (clone) => {
    refuseUnusable(place, source, clone, name, unchanged);
    const { commit, folder } = clone.at;
    const same = folder === undefined ? commit === from.commit : folder.tree === from.folder?.tree;
    if (same) return { kind: 'same', from };
    const previous = setAside(place, name);
    try {
      files.rename(clone.path, path);
    } catch (error) {
      files.rename(previous, path);
      throw new SkydeckError(
        `cannot put the new version at ${path} (${describeError(error)}); nothing was changed`,
      );
    }
    return { kind: 'updated', previous, ...keepOrigin(place, name, clone.at) };
  });
}

export type Removed = { kind: 'moved'; previous: string } | { kind: 'link'; target: string };

/** Takes any panel away: its folder is moved, of a symbolic link only the link goes. */
export function removePanel(place: PanelsPlace, name: string): Removed {
  const { files } = place.platform;
  const path = pathOf(place, name);
  const target = files.readlink(path);
  let removed: Removed;
  if (target === null) {
    removed = { kind: 'moved', previous: setAside(place, name) };
  } else {
    attempt(`cannot remove ${path}`, () => files.remove(path));
    removed = { kind: 'link', target };
  }
  forget(place.store, [name]);
  return removed;
}

/** The path of a panel that is there. A name that is no entry of the folder leads nowhere else. */
function pathOf({ platform: { files }, dir }: PanelsPlace, name: string): string {
  const path = join(dir, name);
  const there = !name.startsWith('.') && files.list(dir).includes(name);
  const kind = there ? files.lstat(path)?.kind : undefined;
  if (kind !== 'dir' && kind !== 'symlink') {
    throw new SkydeckError(`there is no panel "${name}" in ${dir}`);
  }
  return path;
}

/** Moves the panel's folder to `.previous/<name>`, where the one before it goes for good. */
function setAside({ platform: { files }, dir }: PanelsPlace, name: string): string {
  const path = join(dir, name);
  const previous = join(dir, PREVIOUS, name);
  attempt(`cannot move ${path} to ${previous}`, () => {
    files.mkdirp(join(dir, PREVIOUS), 0o700);
    // As what it is: removeTree leaves a symbolic link that leads nowhere in place (Node.js 24.12).
    if (files.lstat(previous)?.kind === 'dir') files.removeTree(previous);
    else files.remove(previous);
    files.rename(path, previous);
  });
  return previous;
}

/** Writes down where the panel just put in its place came from; that also turns it off. */
function keepOrigin({ platform, store, dir }: PanelsPlace, name: string, at: Clone['at']): Fetched {
  const panel = readPanel(platform.files, join(dir, name), name, platform.uid);
  if (panel === null) throw new SkydeckError(`${join(dir, name)} is gone again`);
  const from = { ...at, atNs: platform.clock.nowNs(), ino: panel.ino };
  setOrigin(store, name, from);
  return { panel, from };
}

/** A fetched repository, not looked at yet. */
interface Clone {
  /** What would be the panel: the clone's folder, or the named one in it. */
  path: string;
  at: Pick<Origin, 'repo' | 'commit' | 'folder'>;
}

/** Throws when the clone holds no panel that could be turned on. */
function refuseUnusable(
  { platform: { files, uid } }: PanelsPlace,
  source: Source,
  { path }: Clone,
  name: string,
  unchanged: string,
): void {
  const panel = readPanel(files, path, name, uid);
  if (panel !== null && panel.problem === null) return;
  throw unusable(source, panel?.problem ?? 'it holds no folder', unchanged);
}

const unusable = (source: Source, problem: string, unchanged: string): SkydeckError =>
  new SkydeckError(`${sourceText(source)} cannot be used as a panel: ${problem}; ${unchanged}`);

const TREE = /^040000 tree ([0-9a-f]+)\t/;

/**
 * The folder `name` at the top of the clone, or why it is none. By git's own entry, which tells a
 * folder from a file, a link and another repository; and by `lstat` of what git wrote, since a
 * link there would lead out of the clone, into any folder of the user's.
 */
async function folderOf(files: Files, git: Git, name: string): Promise<OriginFolder | string> {
  const entry = await git.output(['ls-tree', '-z', 'HEAD', name]);
  if (entry === '') return 'the repository has no such folder';
  const tree = TREE.exec(entry)?.[1] ?? '';
  const isFolder = OBJECT_ID.test(tree) && files.lstat(join(git.root, name))?.kind === 'dir';
  return isFolder ? { name, tree } : 'it is not a plain folder of the repository';
}

/**
 * Clones the repository of `source` into a new folder in `dir`, without its history, and hands it
 * to `use`; the folder is gone afterwards, or what `use` left of it. git has the terminal, so
 * that it can ask for a login, and the user's own settings, but takes no hook template along.
 */
async function withClone<T>(
  { platform, dir }: PanelsPlace,
  source: Source,
  unchanged: string,
  use: (clone: Clone) => T,
): Promise<T> {
  const { files, runner, clock, env } = platform;
  const { repo } = source;
  attempt(`cannot create the directory ${dir}`, () => files.mkdirp(dir, 0o700));
  removeOldClones(files, dir, clock.nowNs() - NS_PER_DAY);
  const temp = join(dir, `.adding-${Buffer.from(platform.randomBytes(6)).toString('hex')}`);
  try {
    const url = `https://github.com/${repo}.git`;
    const code = await runner.runInteractive(
      'git',
      ['clone', '--quiet', '--depth', '1', '--no-tags', '--template=', '--', url, temp],
      { cwd: dir, env: gitEnv(env) },
    );
    if (code !== 0) {
      const why = code === null ? 'it was ended, or is not on PATH' : `exit ${code}`;
      throw new SkydeckError(`git could not fetch ${repo} (${why}); ${unchanged}`);
    }
    const git = gitOn(platform, temp);
    const at = { repo, commit: await commitOf(git, 'HEAD') };
    if (source.folder !== null) {
      const folder = await folderOf(files, git, source.folder);
      if (typeof folder === 'string') throw unusable(source, folder, unchanged);
      return use({ path: join(temp, folder.name), at: { ...at, folder } });
    }
    files.removeTree(join(temp, '.git'));
    return use({ path: temp, at });
  } finally {
    try {
      files.removeTree(temp);
    } catch {
      // What happened before says more; removeOldClones tries again.
    }
  }
}

/** What an `add` that was cut off left. */
function removeOldClones(files: Files, dir: string, beforeNs: bigint): void {
  for (const entry of files.list(dir)) {
    if (!ADDING.test(entry)) continue;
    const path = join(dir, entry);
    try {
      const info = files.lstat(path);
      if (info?.kind === 'dir' && info.mtimeNs < beforeNs) files.removeTree(path);
    } catch {
      // It takes only room.
    }
  }
}

function attempt(what: string, act: () => void): void {
  try {
    act();
  } catch (error) {
    throw new SkydeckError(`${what} (${describeError(error)})`);
  }
}

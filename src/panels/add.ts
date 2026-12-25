/**
 * Panels from GitHub (design 7.5): `skydeck panel add`, `update` and `remove`. A repository is
 * cloned into a folder of its own beside the panels, looked at as the window looks at a panel, and
 * only then renamed into its place, turned off. Nothing of a panel is run here, and nothing the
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
import { MAX_PANELS, readPanel, readPanels } from './folder.ts';
import type { Panel } from './folder.ts';
import { forget, originOf, readRecord, setOrigin } from './record.ts';
import type { Origin } from './record.ts';

export interface PanelsPlace {
  platform: Platform;
  store: Store;
  /** `<configDir>/panels`. */
  dir: string;
}

/** An owner and a repository as GitHub allows them; what `.` and `..` would mean is refused below. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/([A-Za-z0-9._-]{1,100})$/;
const PREVIOUS = '.previous';
/** A clone that has not been looked at yet. */
const ADDING = /^\.adding-[0-9a-f]{12}$/;

/** `text` as `<owner>/<repository>`: the repository's name; null when it is no such thing. */
export function repositoryOf(text: string): string | null {
  const name = REFERENCE.exec(text)?.[1];
  return name === undefined || name === '.' || name === '..' ? null : name;
}

export interface Fetched {
  panel: Panel;
  from: Origin;
}

/** Fetches `repo` as the panel `name`, turned off. Both have been checked. */
export async function addPanel(place: PanelsPlace, repo: string, name: string): Promise<Fetched> {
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
  return withClone(place, repo, name, 'nothing was added', (temp, commit) => {
    refuseTaken(); // it may have come while git ran
    attempt(`cannot put the panel at ${path}`, () => files.rename(temp, path));
    return keepOrigin(place, repo, name, commit);
  });
}

export type Updated =
  { kind: 'same'; from: Origin } | ({ kind: 'updated'; previous: string } & Fetched);

/** Fetches a panel that was added again. The same commit changes nothing, and it stays on. */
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
  return withClone<Updated>(place, from.repo, name, 'nothing was changed', (temp, commit) => {
    if (commit === from.commit) return { kind: 'same', from };
    const previous = setAside(place, name);
    try {
      files.rename(temp, path);
    } catch (error) {
      files.rename(previous, path);
      throw new SkydeckError(
        `cannot put the new version at ${path} (${describeError(error)}); nothing was changed`,
      );
    }
    return { kind: 'updated', previous, ...keepOrigin(place, from.repo, name, commit) };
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
function keepOrigin(
  { platform, store, dir }: PanelsPlace,
  repo: string,
  name: string,
  commit: string,
): Fetched {
  const panel = readPanel(platform.files, join(dir, name), name, platform.uid);
  if (panel === null) throw new SkydeckError(`${join(dir, name)} is gone again`);
  const from = { repo, commit, atNs: platform.clock.nowNs(), ino: panel.ino };
  setOrigin(store, name, from);
  return { panel, from };
}

/**
 * Clones `repo` into a new folder in `dir`, without its history, and hands it to `use` when it
 * holds a panel; the folder is gone afterwards, unless `use` moved it. git has the terminal, so
 * that it can ask for a login, and the user's own settings, but takes no hook template along.
 */
async function withClone<T>(
  { platform, dir }: PanelsPlace,
  repo: string,
  name: string,
  unchanged: string,
  use: (temp: string, commit: string) => T,
): Promise<T> {
  const { files, runner, clock, env, uid } = platform;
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
    const commit = await commitOf(gitOn(platform, temp), 'HEAD');
    files.removeTree(join(temp, '.git'));
    const panel = readPanel(files, temp, name, uid);
    if (panel === null || panel.problem !== null) {
      const problem = panel?.problem ?? 'it holds no folder';
      throw new SkydeckError(`${repo} cannot be used as a panel: ${problem}; ${unchanged}`);
    }
    return use(temp, commit);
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

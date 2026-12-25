/**
 * Which panels are turned on, and where the fetched ones came from (S2 10.2): one `kv` entry,
 * `panels`, a JSON object by name. A panel is on only while the `rev` kept when the user turned it
 * on is the one computed now: another program, repository, commit or folder turns it off by
 * itself, a changed page or program file does not. The origin is kept here and not in the folder,
 * where a repository could ship a false one, and counts only for the folder it was kept for.
 *
 * Every write reads the entry first, in one transaction, and leaves the other panels as they are.
 */
import { createHash } from 'node:crypto';

import type { Ns } from '../platform/types.ts';
import type { Store } from '../store/store.ts';
import { PANEL_NAME } from './folder.ts';
import type { Panel } from './folder.ts';

export interface OriginFolder {
  name: string;
  /** The full id of its git tree: another one means that something in the folder changed. */
  tree: string;
}

export interface Origin {
  /** `<owner>/<repository>` on GitHub. */
  repo: string;
  /** The full id of the commit it was fetched at. */
  commit: string;
  /** The repository's top-level folder that is the panel; absent when the whole repository is. */
  folder?: OriginFolder;
  /** When it was fetched. */
  atNs: Ns;
  /** The inode of the folder it was put into. */
  ino: bigint;
}

export interface PanelEntry {
  /** The `rev` that was turned on; null while it is off. */
  on: string | null;
  from: Origin | null;
}

export type PanelRecord = ReadonlyMap<string, PanelEntry>;

/** `new`: never turned on or off, nor fetched. `changed`: turned on once, as something else. */
export type PanelState = 'new' | 'off' | 'on' | 'changed';

type Folder = Pick<Panel, 'name' | 'program' | 'ino' | 'problem'>;

const REV = /^[0-9a-f]{16}$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
/** A commit's or a tree's full id. */
export const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const NUMBER = /^\d{1,20}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** undefined for one that is malformed. */
function parseFolder(value: unknown): OriginFolder | undefined {
  if (!isObject(value)) return undefined;
  const { name, tree } = value;
  const right =
    typeof name === 'string' &&
    PANEL_NAME.test(name) &&
    typeof tree === 'string' &&
    OBJECT_ID.test(tree);
  return right ? { name, tree } : undefined;
}

/** null for no origin, undefined for one that is malformed. */
function parseOrigin(value: unknown): Origin | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const { repo, commit, atNs, ino } = value;
  const right =
    typeof repo === 'string' &&
    REPO.test(repo) &&
    typeof commit === 'string' &&
    OBJECT_ID.test(commit) &&
    typeof atNs === 'string' &&
    NUMBER.test(atNs) &&
    typeof ino === 'string' &&
    NUMBER.test(ino);
  if (!right) return undefined;
  const from = { repo, commit, atNs: BigInt(atNs), ino: BigInt(ino) };
  if (value['folder'] === undefined) return from;
  const folder = parseFolder(value['folder']);
  return folder === undefined ? undefined : { ...from, folder };
}

/** What the store holds; an entry that is malformed is none, so its panel counts as new. */
export function readRecord(store: Pick<Store, 'getKv'>): Map<string, PanelEntry> {
  const record = new Map<string, PanelEntry>();
  let value: unknown;
  try {
    value = JSON.parse(store.getKv('panels') ?? '{}');
  } catch {
    return record;
  }
  if (!isObject(value)) return record;
  for (const [name, entry] of Object.entries(value)) {
    if (!PANEL_NAME.test(name) || !isObject(entry)) continue;
    const { on } = entry;
    const from = parseOrigin(entry['from']);
    if (from === undefined) continue;
    if (on === null || (typeof on === 'string' && REV.test(on))) record.set(name, { on, from });
  }
  return record;
}

function writeRecord(store: Store, record: PanelRecord): void {
  if (record.size === 0) {
    store.deleteKv('panels');
    return;
  }
  // Both numbers are bigints, which JSON refuses.
  const plain = Object.fromEntries(record);
  store.setKv(
    'panels',
    JSON.stringify(plain, (_, value: unknown) =>
      typeof value === 'bigint' ? String(value) : value,
    ),
  );
}

/** Reads the record, lets `change` alter it and writes it when `change` says so. */
function update(store: Store, change: (record: Map<string, PanelEntry>) => boolean): boolean {
  return store.transaction(() => {
    const record = readRecord(store);
    const changed = change(record);
    if (changed) writeRecord(store, record);
    return changed;
  });
}

/** Where the panel came from, as far as skydeck knows: null for a folder it did not fetch. */
export function originOf(panel: Pick<Folder, 'ino'>, entry: PanelEntry | undefined): Origin | null {
  const from = entry?.from ?? null;
  return from !== null && from.ino === panel.ino ? from : null;
}

/** The origin as the user reads it: `owner/repo at 1a2b3c4`, or `owner/repo/folder at 1a2b3c4`. */
export function originText({ repo, folder, commit }: Origin): string {
  return `${folder === undefined ? repo : `${repo}/${folder.name}`} at ${commit.slice(0, 7)}`;
}

/** What the user agrees to when they turn the panel on: 16 hex digits. */
export function revOf(panel: Pick<Folder, 'program' | 'ino'>, from: Origin | null): string {
  const origin = from !== null && from.ino === panel.ino ? from : null;
  const what = [panel.program, origin?.repo ?? null, origin?.commit ?? null, String(panel.ino)];
  // Added only where there is one: a panel turned on before there were folders stays on.
  if (origin?.folder !== undefined) what.push(origin.folder.name, origin.folder.tree);
  return createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 16);
}

/** Says nothing of a `problem`, which keeps also a panel that is on from being opened. */
export function stateOf(
  panel: Pick<Folder, 'program' | 'ino'>,
  entry: PanelEntry | undefined,
): PanelState {
  if (entry === undefined) return 'new';
  if (entry.on === null) return 'off';
  return entry.on === revOf(panel, entry.from) ? 'on' : 'changed';
}

/**
 * Turns the panel on as `rev`, what the user was shown. False, nothing written, when that is not
 * what the panel is now, or when it has a problem.
 */
export function turnOn(store: Store, panel: Folder, rev: string): boolean {
  return update(store, (record) => {
    const from = originOf(panel, record.get(panel.name));
    if (panel.problem !== null || rev !== revOf(panel, from)) return false;
    record.set(panel.name, { on: rev, from });
    return true;
  });
}

/** False when it was not turned on. */
export function turnOff(store: Store, name: string): boolean {
  return update(store, (record) => {
    const entry = record.get(name);
    if (entry === undefined || entry.on === null) return false;
    record.set(name, { ...entry, on: null });
    return true;
  });
}

/** Keeps where a panel was just fetched from, turned off. */
export function setOrigin(store: Store, name: string, from: Origin): void {
  update(store, (record) => {
    record.set(name, { on: null, from });
    return true;
  });
}

/** Drops the entries of folders that are gone. */
export function forget(store: Store, names: readonly string[]): void {
  update(store, (record) => names.filter((name) => record.delete(name)).length > 0);
}

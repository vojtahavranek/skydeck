/** Panels of a test (design 9.1): their folders, their programs, and that none is left running. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { procStartOf, stillRuns, until } from './keeper.ts';

/** A program as `sh` runs `text`, in the panel's folder. */
export const sh = (text: string): string[] => ['/bin/sh', '-c', text];

/** Writes the panel `name` into `dir`, a panels folder; its folder. */
export function writePanel(
  dir: string,
  name: string,
  panel: { title?: string; program?: string[]; html?: string },
): string {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  const { title = name, program, html = '<p>a panel</p>' } = panel;
  writeFileSync(join(folder, 'panel.json'), JSON.stringify({ title, program }));
  writeFileSync(join(folder, 'panel.html'), html);
  return folder;
}

/** The start of a program that writes its own pid, and that of a child it leaves, to `pids`. */
export const PIDS = '/bin/sleep 120 & echo $$ $! >> pids;';

/** The processes whose pids the program in `folder` wrote; killed when the test ends. */
export async function programPids(
  t: TestContext,
  folder: string,
  runs = 1,
): Promise<{ alive(): number }> {
  const file = join(folder, 'pids');
  const lines = (): string[] =>
    existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : [];
  await until(() => lines().length >= runs, `${runs} run(s) of the program`, 20_000);
  const processes = (lines()[runs - 1] ?? '').split(' ').map((word) => {
    const pid = Number(word);
    assert.ok(pid > 1, word);
    return { pid, start: procStartOf(pid) };
  });
  const alive = () => processes.filter(({ pid, start }) => start !== null && stillRuns(pid, start));
  t.after(() => {
    for (const { pid } of alive()) process.kill(pid, 'SIGKILL');
  });
  return { alive: () => alive().length };
}

/** The guide for whoever writes a panel. */
export const GUIDE = readFileSync(new URL('../../docs/panels.md', import.meta.url), 'utf8');

/** The files of the guide's example, by name, taken out of its text. */
export function guideExample(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [, name = '', text = ''] of GUIDE.matchAll(/^`([\w.]+)`:\n\n```\w+\n([^]*?)^```$/gm)) {
    files[name] = text;
  }
  files['panel.json'] = /`panel\.json` is\n`(\{[^`]+\})`/.exec(GUIDE)?.[1] ?? '';
  assert.deepEqual(Object.keys(files).sort(), ['data.py', 'panel.html', 'panel.json']);
  return files;
}

/** Writes the guide's example into `dir`, a panels folder, as a reader of the guide would. */
export function writeExample(dir: string, name: string): string {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  for (const [file, text] of Object.entries(guideExample()))
    writeFileSync(join(folder, file), text);
  return folder;
}

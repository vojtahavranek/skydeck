// `npm run vendor` (S2 16.6; plan A3): copies the files of xterm.js the window uses from the
// installed development dependencies into vendor/xterm/<package directory>/<path in the package>,
// writes a `.d.mts` shim beside each bundle and vendor/MANIFEST.json. Users run what is committed;
// nothing is fetched at install time. test/vendor/vendor.test.ts fails when the two drift apart.
//
// Usage: node scripts/vendor.ts [<directory>]   (writes <directory>/vendor/; the checkout by default)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ManifestEntry } from '../src/window/vendor.ts';

/** A package `@xterm/<dir>` and the paths inside it that are vendored (besides its licence). */
interface VendoredPackage {
  dir: string;
  files: string[];
}

const PACKAGES: VendoredPackage[] = [
  { dir: 'xterm', files: ['lib/xterm.mjs', 'css/xterm.css', 'typings/xterm.d.ts'] },
  { dir: 'headless', files: ['lib-headless/xterm-headless.mjs', 'typings/xterm-headless.d.ts'] },
  ...['addon-serialize', 'addon-fit', 'addon-search', 'addon-unicode-graphemes'].map((dir) => ({
    dir,
    files: [`lib/${dir}.mjs`, `typings/${dir}.d.ts`],
  })),
];

/** The package whose licence file stands in for a package that ships none (A3, ruling 1). */
const LICENSE_SOURCE = '@xterm/xterm';
const LICENSE_REASON = `no LICENSE in the package; its package.json declares MIT and the repository of ${LICENSE_SOURCE}`;

/**
 * Code that @xterm/addon-unicode-graphemes bundles without a notice of its own (ruling on #38):
 * the licence of each package exactly as its LICENSE file is published on npm. Checked for the
 * bundle of `UNICODE_GRAPHEMES_CHECKED`; another version must be checked again (the script
 * refuses it until then).
 */
const UNICODE_GRAPHEMES_CHECKED = '0.4.0';
const NOTICES_PATH = 'vendor/xterm/THIRD-PARTY-NOTICES';
const THIRD_PARTY: Array<{ header: string; license: string }> = [
  {
    header: '======== tiny-inflate 1.0.3 (npm), its LICENSE file ========',
    license: `MIT License

Copyright (c) 2015-present Devon Govett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`,
  },
  {
    header: '======== unicode-trie 2.0.0 (npm), its LICENSE file ========',
    license: `Copyright 2018

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

`,
  },
];
/** A change skydeck makes to one vendored file (S2 16.6). */
interface Patch {
  path: string;
  package: string;
  /** The version, and the sha256 of the file as that version ships it, the patch was written for. */
  version: string;
  upstreamSha256: string;
  /** What the patch changes and why; the manifest's `patch`. */
  note: string;
  /** Exact texts and their replacements, each text found exactly once. */
  replacements: Array<[string, string]>;
}

/**
 * @xterm/addon-serialize 0.14.0's `_diffStyle` (ruled on #48). The minified clauses read, in
 * the source (addons/addon-serialize/src/SerializeAddon.ts):
 * `if (cell.isBold() !== oldCell.isBold()) { sgrSeq.push(cell.isBold() ? 1 : 22); }` and the same
 * for dim with 2. Unfixed on xterm.js's master on 2026-11-13 (0.15.0 betas included): drop the
 * patch when a release fixes it.
 */
const PATCHES: Patch[] = [
  {
    path: 'vendor/xterm/addon-serialize/lib/addon-serialize.mjs',
    package: '@xterm/addon-serialize',
    version: '0.14.0',
    upstreamSha256: '6c93dff90bef3b7aac8664fa4c1cb4026bf4b701f3014a1fb88edde943dab906',
    note: 'skydeck: _diffStyle turned bold off and dim off both with SGR 22, which turns off both, so a rebuilt cell lost its bold after a dim one, or one of bold and dim when only the other went off. Patched: when bold or dim changes and either goes off, SGR 22 first, then 1 and 2 for what the cell has; otherwise only the codes that go on. Unfixed upstream on 2026-11-13; drop the patch when a release fixes it.',
    replacements: [
      [
        'e.isBold()!==r.isBold()&&t.push(e.isBold()?1:22),',
        '(e.isBold()!==r.isBold()||e.isDim()!==r.isDim())&&(!e.isBold()&&r.isBold()||!e.isDim()&&r.isDim()?(t.push(22),e.isBold()&&t.push(1),e.isDim()&&t.push(2)):(e.isBold()!==r.isBold()&&t.push(1),e.isDim()!==r.isDim()&&t.push(2))),',
      ],
      [',e.isDim()!==r.isDim()&&t.push(e.isDim()?2:22)', ''],
    ],
  },
  /**
   * @xterm/xterm 6.0.0's Linkifier (src/browser/Linkifier.ts): its `mouseleave` listener drops the
   * link under the pointer but keeps the cell it was last over (`_lastBufferCell`), and a move
   * looks for a link only when the cell changes. A pointer that leaves the terminal (over a bar
   * of the view, say) and comes back to that cell finds no link until it reaches another one,
   * so a click there activates nothing. Its `onResize` listener does the same: after a resize a
   * pointer that stays in its cell finds no link. Unfixed on xterm.js's master on 2026-12-04.
   */
  {
    path: 'vendor/xterm/xterm/lib/xterm.mjs',
    package: '@xterm/xterm',
    version: '6.0.0',
    upstreamSha256: 'b336ec65a086c056d4804b3d4c2347da5663d3f23c3f25be866467bd8857ad59',
    note: 'skydeck: the Linkifier forgot the link under the pointer when the pointer left the terminal, and when the terminal was resized, but not the cell it was over, and looks for a link only when that cell changes, so a pointer that came back to the same cell, or stayed in it, found no link and a click there activated nothing. Patched: leaving the terminal also forgets the cell and the row, a resize the cell, so the next move looks the link up afresh. Unfixed upstream on 2026-12-04; drop the patch when a release fixes it.',
    replacements: [
      [
        'L(this._element,"mouseleave",()=>{this._isMouseOut=!0,this._clearCurrentLink()})',
        'L(this._element,"mouseleave",()=>{this._isMouseOut=!0,this._lastBufferCell=void 0,this._activeLine=-1,this._clearCurrentLink()})',
      ],
      [
        'this._register(this._bufferService.onResize(()=>{this._clearCurrentLink(),this._wasResized=!0}))',
        'this._register(this._bufferService.onResize(()=>{this._clearCurrentLink(),this._lastBufferCell=void 0,this._wasResized=!0}))',
      ],
    ],
  },
  /**
   * @xterm/addon-unicode-graphemes 0.4.0 decodes its width table with `Buffer.from(…, 'base64')`
   * (in Node; a browser takes `atob`), and Node may give it a view into the middle of a shared
   * pool. The table's header is then read with `new DataView(e.buffer)`, which starts at the
   * pool's first byte: the import throws "Data error", or could read wrong values, depending on
   * what was allocated before. Fixed on xterm.js's master on 2026-10-29 by the same change
   * (xtermjs/xterm.js#6080), in no stable release on 2026-12-29 (only the 0.5.0 betas have it).
   */
  {
    path: 'vendor/xterm/addon-unicode-graphemes/lib/addon-unicode-graphemes.mjs',
    package: '@xterm/addon-unicode-graphemes',
    version: UNICODE_GRAPHEMES_CHECKED,
    upstreamSha256: '8844a07489b9f23a4aa80b7e1667efe799088bfe17ec2d8d7050ba8679efbaa5',
    note: 'skydeck: the header of the width table was read with a DataView of the whole ArrayBuffer under the decoded table, not of the table: Node may decode it into the middle of a shared pool, and the import then threw "Data error" (or could read wrong values). Patched: the DataView starts where the table does and has its length. Fixed upstream on 2026-10-29 (xtermjs/xterm.js#6080), in no stable release on 2026-12-29; drop the patch when a release has the fix.',
    replacements: [['new DataView(e.buffer)', 'new DataView(e.buffer,e.byteOffset,e.byteLength)']],
  },
];

/** `text` with each replacement made; throws unless each old text occurs exactly once. */
export function applyPatch(
  text: string,
  replacements: ReadonlyArray<readonly [string, string]>,
): string {
  let out = text;
  for (const [old, replacement] of replacements) {
    const count = out.split(old).length - 1;
    if (count !== 1) {
      throw new Error(`a text of the patch occurs ${count} times, not once: ${old}`);
    }
    out = out.replace(old, () => replacement);
  }
  return out;
}

const NOTICES = [
  'Third-party code in the vendored xterm.js files',
  '',
  'vendor/xterm/addon-serialize/lib/addon-serialize.mjs, the bundle of @xterm/addon-serialize',
  '0.14.0, is modified by skydeck (scripts/vendor.ts): its _diffStyle turned bold off and dim off',
  'both with SGR 22, which turns off both; it now writes SGR 22 first when either goes off, then',
  'SGR 1 and 2 for what the cell keeps. Everything else in the file is as the package ships it.',
  '',
  'vendor/xterm/xterm/lib/xterm.mjs, the bundle of @xterm/xterm 6.0.0, is modified by skydeck',
  '(scripts/vendor.ts): when the pointer leaves the terminal, or the terminal is resized, its',
  'Linkifier now also forgets the cell the pointer was over (on leaving, its row too), so that a',
  'pointer in the same cell finds the link there again. Everything else in the file is as the',
  'package ships it.',
  '',
  'vendor/xterm/addon-unicode-graphemes/lib/addon-unicode-graphemes.mjs, the bundle of',
  `@xterm/addon-unicode-graphemes ${UNICODE_GRAPHEMES_CHECKED}, contains adapted copies of two packages by Devon Govett:`,
  'tiny-inflate and unicode-trie (in xterm.js: addons/addon-unicode-graphemes/src/third-party/).',
  'The package ships no notice for them; its LICENSE names only the xterm.js authors. Their',
  'licences follow, each exactly as the package publishes its LICENSE file on npm. unicode-trie',
  'is cited at 2.0.0, the line that decompresses with tiny-inflate as the copy does; every',
  'published version of unicode-trie has the same LICENSE. tiny-inflate says in its readme that',
  "it is a port of Joergen Ibsen's tinf.",
  '',
  'The same file is modified by skydeck (scripts/vendor.ts): it read the header of its width table',
  'from the start of the ArrayBuffer under the decoded bytes, and now reads it where the table',
  'is. Everything else in the file is as the package ships it.',
  '',
  'Written by scripts/vendor.ts.',
  '',
  ...THIRD_PARTY.flatMap(({ header, license }) => [header, license]),
].join('\n');

export interface VendorOptions {
  /** The directory whose `node_modules/@xterm/*` is copied. */
  from: string;
  /** The directory that receives `vendor/`. */
  to: string;
}

interface PackageJson {
  version: string;
  license?: unknown;
  repository?: unknown;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * `host/owner/repository` of a package.json `repository` (a string or `{ url }`), lowercase, or
 * null. Ignores `git+`, the scheme, a user, `.git`, a `#branch` and a path inside the repository,
 * so `https://github.com/o/r/tree/master/addons/a` and `git+https://github.com/o/r.git#master`
 * are both `github.com/o/r`.
 */
function repositoryKey(repository: unknown): string | null {
  const url =
    typeof repository === 'string'
      ? repository
      : typeof repository === 'object' && repository !== null && 'url' in repository
        ? repository.url
        : null;
  if (typeof url !== 'string') {
    return null;
  }
  const rest = url
    .trim()
    .toLowerCase()
    .replace(/^git\+/, '')
    .replace(/#.*$/, '')
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '') // scheme
    .replace(/^[^@/]+@/, '') // user
    .replace(/^([^/:]+):/, '$1/') // git@host:owner/repository
    .replace(/^www\./, '');
  const [host, owner, repo] = rest.split('/');
  const name = repo?.replace(/\.git$/, '');
  return host && owner && name ? `${host}/${owner}/${name}` : null;
}

/** The file as `patch` changes it, after checking that it is the file the patch was written for. */
function patched(patch: Patch, version: string, bytes: Uint8Array): Uint8Array {
  if (version !== patch.version) {
    throw new Error(
      `${patch.package} ${version} is not the version the patch of ${patch.path} was written for (${patch.version}): check whether it still needs the patch and update scripts/vendor.ts`,
    );
  }
  if (createHash('sha256').update(bytes).digest('hex') !== patch.upstreamSha256) {
    throw new Error(
      `${patch.package} ${version}: ${patch.path} is not the file the patch was written for; run npm ci`,
    );
  }
  return Buffer.from(applyPatch(Buffer.from(bytes).toString('utf8'), patch.replacements), 'utf8');
}

/** The manifest entries and bytes of everything `vendor/` will hold, checked, nothing written. */
function collect(from: string): Array<{ entry: ManifestEntry; bytes: Uint8Array }> {
  const read = (name: string, path: string): Uint8Array | null => {
    try {
      return readFileSync(join(from, 'node_modules', name, path));
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
  };
  const needed = (name: string, path: string): Uint8Array => {
    const bytes = read(name, path);
    if (bytes === null) {
      throw new Error(`${name} has no ${path}; run npm ci`);
    }
    return bytes;
  };
  const packageJson = (name: string): PackageJson => {
    const json = JSON.parse(Buffer.from(needed(name, 'package.json')).toString('utf8')) as unknown;
    if (typeof json !== 'object' || json === null || !('version' in json)) {
      throw new Error(`${name}: package.json has no version`);
    }
    return json as PackageJson;
  };
  const sourceRepository = repositoryKey(packageJson(LICENSE_SOURCE).repository);

  const out: Array<{ entry: ManifestEntry; bytes: Uint8Array }> = [];
  const add = (path: string, bytes: Uint8Array, name: string, version: string): ManifestEntry => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const entry: ManifestEntry = { path, package: name, version, sha256 };
    out.push({ entry, bytes });
    return entry;
  };

  // Before the copy, whose own version check (the patch's) would hide this one.
  const graphemes = packageJson('@xterm/addon-unicode-graphemes').version;
  if (graphemes !== UNICODE_GRAPHEMES_CHECKED) {
    throw new Error(
      `@xterm/addon-unicode-graphemes ${graphemes} is not the version whose bundle ${NOTICES_PATH} was written for (${UNICODE_GRAPHEMES_CHECKED}): check the third-party code it bundles and update the notices in scripts/vendor.ts`,
    );
  }
  for (const { dir, files } of PACKAGES) {
    const name = `@xterm/${dir}`;
    const { version, license, repository } = packageJson(name);
    const base = `vendor/xterm/${dir}`;
    const typings = files.find((f) => f.endsWith('.d.ts'));
    for (const file of files) {
      const path = `${base}/${file}`;
      const patch = PATCHES.find((p) => p.path === path);
      if (patch === undefined) {
        add(path, needed(name, file), name, version);
      } else {
        const entry = add(path, patched(patch, version, needed(name, file)), name, version);
        entry.upstreamSha256 = patch.upstreamSha256;
        entry.patch = patch.note;
      }
      if (file.endsWith('.mjs') && typings !== undefined) {
        // The bundle's types are the package's typings, re-exported by the package's name (the
        // typings of the addons import '@xterm/xterm' by name and augment their own module, so a
        // relative re-export would find nothing). A tsconfig can map each name to the vendored
        // typings with "paths"; without that, tsc finds the same bytes in node_modules.
        const shim = file.replace(/\.mjs$/, '.d.mts');
        const text = [
          `// Written by scripts/vendor.ts. The types of ${basename(file)}, so that tsc never reads the bundle:`,
          `// the package's typings, by its name; they are vendored in ${relative(dirname(shim), typings)}.`,
          `export * from '${name}';`,
          '',
        ].join('\n');
        add(`${base}/${shim}`, Buffer.from(text, 'utf8'), 'skydeck', '-');
      }
    }
    const own = read(name, 'LICENSE');
    if (own !== null) {
      add(`${base}/LICENSE`, own, name, version);
      continue;
    }
    if (name === LICENSE_SOURCE) {
      throw new Error(`${name} has no LICENSE`);
    }
    if (license !== 'MIT') {
      throw new Error(
        `${name} has no LICENSE and its package.json does not declare the MIT licence`,
      );
    }
    if (sourceRepository === null || repositoryKey(repository) !== sourceRepository) {
      throw new Error(
        `${name} has no LICENSE and its package.json does not name the repository of ${LICENSE_SOURCE}`,
      );
    }
    const entry = add(`${base}/LICENSE`, needed(LICENSE_SOURCE, 'LICENSE'), name, version);
    entry.licenseFrom = LICENSE_SOURCE;
    entry.licenseReason = LICENSE_REASON;
  }
  add(NOTICES_PATH, Buffer.from(NOTICES, 'utf8'), 'skydeck', '-');
  return out.sort((a, b) =>
    a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0,
  );
}

/**
 * Replaces `<to>/vendor/xterm/` and `<to>/vendor/MANIFEST.json` with the files of A3 from
 * `<from>/node_modules`. Throws, before writing anything, when a file is missing or a licence
 * cannot be vouched for. Returns the manifest's entries.
 */
export function vendor({ from, to }: VendorOptions): ManifestEntry[] {
  const files = collect(from);
  rmSync(join(to, 'vendor/xterm'), { recursive: true, force: true });
  for (const { entry, bytes } of files) {
    const path = join(to, entry.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  const entries = files.map((f) => f.entry);
  writeFileSync(
    join(to, 'vendor/MANIFEST.json'),
    `${JSON.stringify({ files: entries }, null, 2)}\n`,
  );
  return entries;
}

if (import.meta.main) {
  const checkout = fileURLToPath(new URL('..', import.meta.url));
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error('usage: node scripts/vendor.ts [<directory>]');
    process.exitCode = 2;
  } else {
    const to = resolve(args[0] ?? checkout);
    try {
      const entries = vendor({ from: checkout, to });
      console.log(
        `vendor: wrote ${entries.length} files and the manifest to ${join(to, 'vendor')}`,
      );
    } catch (error) {
      console.error(`vendor: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}

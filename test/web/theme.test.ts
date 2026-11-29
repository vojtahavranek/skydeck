// The window's theme (follow-up F13; S2 12.1; chosen in Settings' Appearance from F39): its three
// modes and the stored value each stands for, their order and words (web/theme-text.js, pure); the script that applies the stored choice before the first paint (web/theme-early.js, a
// classic script, run here in a VM context of its own) reads exactly what theme-text.js reads; and
// every style sheet of web/ that has a dark scheme writes it twice — the system's, unless forced
// light, and forced dark — with the same declarations in the same order, so that forced dark is
// exactly the system's dark (the page suite compares the computed values, test-page/theme.test.ts).
// The colour themes likewise: each scheme's themes and stored values, their order, the words; the early script applies each scheme's stored theme by the
// same rule; and each theme of style.css and terminal-view.css is laid over its scheme as style.css
// says (a light one ahead of the dark scheme and within its properties, a dark one a block and its
// twin).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';

import {
  MODES,
  PALETTE_KEYS,
  paletteOf,
  PALETTES,
  paletteWord,
  THEME_KEY,
  themeOf,
  themeWord,
} from '../../web/theme-text.js';
import type { Palette, Scheme } from '../../web/theme-text.js';

const WEB = new URL('../../web/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, WEB), 'utf8');

/** Stored values that are neither `light` nor `dark`: each means the system's. */
const NOT_A_CHOICE: unknown[] = [
  null,
  undefined,
  '',
  'system',
  'auto',
  'Dark',
  'LIGHT',
  ' dark',
  'light ',
  '"dark"',
  'dark\n',
  'null',
  'true',
  1,
  {},
];

describe('the modes and their words (web/theme-text.js)', () => {
  test('one key of the page’s localStorage', () => {
    assert.equal(THEME_KEY, 'skydeck-theme');
  });

  test('a stored `light` or `dark` is that state; anything else — none, another word, another case, white space — is the system’s', () => {
    assert.equal(themeOf('light'), 'light');
    assert.equal(themeOf('dark'), 'dark');
    for (const value of NOT_A_CHOICE) {
      assert.equal(themeOf(value), 'system', JSON.stringify(value) ?? String(value));
    }
  });

  test('the screen offers Auto, Light and Dark, in this order', () => {
    assert.deepEqual(MODES, ['system', 'light', 'dark']);
    assert.deepEqual(MODES.map(themeWord), ['Auto', 'Light', 'Dark']);
  });
});

/** Stored values that are no theme of either scheme: each means the default. */
const NO_THEME: unknown[] = [
  ...NOT_A_CHOICE,
  'default',
  'Iris',
  'PLEIADES',
  ' iris',
  'iris ',
  'Fomalhaut',
  'FOMALHAUT',
  ' fomalhaut',
  'fomalhaut ',
  'light',
  'dark',
];

describe('the colour themes and their words (web/theme-text.js)', () => {
  test('one key of the page’s localStorage for each scheme', () => {
    assert.deepEqual(PALETTE_KEYS, {
      light: 'skydeck-palette-light',
      dark: 'skydeck-palette-dark',
    });
  });

  test('the themes of each scheme, the default first: Iris and Fomalhaut in both, Pleiades in dark only', () => {
    assert.deepEqual(PALETTES, {
      light: ['default', 'iris', 'fomalhaut'],
      dark: ['default', 'iris', 'pleiades', 'fomalhaut'],
    });
  });

  test('a stored theme of the scheme is that theme; anything else — none, another word, another case, white space, a theme of the other scheme only — is the default', () => {
    assert.equal(paletteOf('light', 'iris'), 'iris');
    assert.equal(paletteOf('dark', 'iris'), 'iris');
    assert.equal(paletteOf('light', 'fomalhaut'), 'fomalhaut');
    assert.equal(paletteOf('dark', 'fomalhaut'), 'fomalhaut');
    assert.equal(paletteOf('dark', 'pleiades'), 'pleiades');
    assert.equal(paletteOf('light', 'pleiades'), 'default', 'Pleiades has no light colours');
    for (const scheme of ['light', 'dark'] as const) {
      for (const value of NO_THEME) {
        assert.equal(paletteOf(scheme, value), 'default', JSON.stringify(value) ?? String(value));
      }
    }
  });

  test('the name of each theme', () => {
    assert.equal(paletteWord('default'), 'Default');
    assert.equal(paletteWord('iris'), 'Iris');
    assert.equal(paletteWord('fomalhaut'), 'Fomalhaut');
    assert.equal(paletteWord('pleiades'), 'Pleiades');
  });
});

/** What theme-early.js leaves on `<html>` (its `data-theme` and the two colour themes' attributes,
 *  each null when not set) for `storage` in its window. */
function early(storage: () => unknown): {
  theme: string | null;
  light: string | null;
  dark: string | null;
} {
  const dataset: Record<string, string> = {};
  const window: Record<string, unknown> = {
    document: { documentElement: { dataset } },
  };
  Object.defineProperty(window, 'localStorage', { get: storage });
  runInNewContext(read('theme-early.js'), window);
  assert.deepEqual(
    Object.keys(dataset).filter(
      (name) => name !== 'theme' && name !== 'paletteLight' && name !== 'paletteDark',
    ),
    [],
    'it sets nothing else',
  );
  return {
    theme: dataset['theme'] ?? null,
    light: dataset['paletteLight'] ?? null,
    dark: dataset['paletteDark'] ?? null,
  };
}

describe('the choice before the first paint (web/theme-early.js)', () => {
  /** A localStorage that holds `value` under THEME_KEY (and `stored`'s values under their keys)
   *  and records which keys are read. */
  const holding =
    (value: unknown, asked: unknown[], stored: Record<string, unknown> = {}) =>
    () => ({
      getItem: (key: unknown) => {
        asked.push(key);
        if (key === THEME_KEY) return value;
        return typeof key === 'string' && key in stored ? stored[key] : null;
      },
    });

  test('a stored `light` or `dark` is put on <html> as data-theme; it reads THEME_KEY and the two colour themes’ keys only', () => {
    for (const value of ['light', 'dark']) {
      const asked: unknown[] = [];
      assert.equal(early(holding(value, asked)).theme, value);
      assert.deepEqual(asked, [THEME_KEY, PALETTE_KEYS.light, PALETTE_KEYS.dark]);
    }
  });

  test('each scheme’s stored theme is put on <html> as data-palette-light or data-palette-dark exactly when theme-text.js reads it as a theme but the default; the scheme choice does not matter', () => {
    const values = [...new Set<unknown>([...PALETTES.light, ...PALETTES.dark, ...NO_THEME])];
    for (const theme of [null, 'light', 'dark']) {
      for (const scheme of ['light', 'dark'] as const) {
        for (const value of values) {
          const left = early(holding(theme, [], { [PALETTE_KEYS[scheme]]: value }));
          const palette: Palette = paletteOf(scheme, value);
          const other: Scheme = scheme === 'light' ? 'dark' : 'light';
          const label = `${String(theme)} ${scheme} ${JSON.stringify(value) ?? String(value)}`;
          assert.equal(left[scheme], palette === 'default' ? null : palette, label);
          assert.equal(left[other], null, `${label}: the other scheme's stays the default`);
        }
      }
    }
    assert.deepEqual(
      early(holding('dark', [], { [PALETTE_KEYS.light]: 'iris', [PALETTE_KEYS.dark]: 'pleiades' })),
      { theme: 'dark', light: 'iris', dark: 'pleiades' },
      'all three at once',
    );
  });

  test('a stored `fomalhaut` is put on <html> under the key of each scheme it is stored under', () => {
    assert.deepEqual(early(holding(null, [], { [PALETTE_KEYS.light]: 'fomalhaut' })), {
      theme: null,
      light: 'fomalhaut',
      dark: null,
    });
    assert.deepEqual(early(holding(null, [], { [PALETTE_KEYS.dark]: 'fomalhaut' })), {
      theme: null,
      light: null,
      dark: 'fomalhaut',
    });
    assert.deepEqual(
      early(
        holding(null, [], { [PALETTE_KEYS.light]: 'fomalhaut', [PALETTE_KEYS.dark]: 'fomalhaut' }),
      ),
      { theme: null, light: 'fomalhaut', dark: 'fomalhaut' },
    );
  });

  test('every value theme-text.js reads as the system’s leaves <html> without data-theme', () => {
    for (const value of NOT_A_CHOICE) {
      assert.equal(early(holding(value, [])).theme, null, JSON.stringify(value) ?? String(value));
      assert.equal(themeOf(value), 'system');
    }
  });

  test('storage that throws (at reading it, or at its getItem) or is missing: no data-theme, and the script does not throw', () => {
    const denied = (): never => {
      throw new Error('SecurityError: access is denied');
    };
    const none = { theme: null, light: null, dark: null };
    assert.deepEqual(early(denied), none);
    assert.deepEqual(
      early(() => ({ getItem: denied })),
      none,
    );
    assert.deepEqual(
      early(() => undefined),
      none,
    );
    assert.deepEqual(
      early(() => null),
      none,
    );
    assert.deepEqual(
      early(() => ({})),
      none,
    );
  });

  test('a classic script with nothing of its own left global (it is loaded with <script src>, never as a module)', () => {
    const text = read('theme-early.js');
    assert.doesNotMatch(text, /^\s*(import|export)\b/m);
    const window: Record<string, unknown> = {
      document: { documentElement: { dataset: {} } },
      localStorage: { getItem: () => 'dark' },
    };
    const before = new Set(Object.keys(window));
    runInNewContext(text, window);
    assert.deepEqual(
      Object.keys(window).filter((name) => !before.has(name)),
      [],
    );
  });
});

/** A style sheet's declarations of one block, in order, each `name: value` with its spaces closed up. */
function declarations(block: string): string[] {
  return block
    .split(';')
    .map((one) => one.replace(/\s+/g, ' ').trim())
    .filter((one) => one !== '');
}

/** The text of a style sheet without its comments. */
function uncommented(name: string): string {
  return read(name).replaceAll(/\/\*[^]*?\*\//g, '');
}

const SYSTEM_DARK =
  /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme='light'\]\)\s*\{([^}]*)\}\s*\}/g;
const FORCED_DARK = /(?:^|\})\s*:root\[data-theme='dark'\]\s*\{([^}]*)\}/g;
const LIGHT = /(?:^|\})\s*:root\s*\{([^}]*)\}/;

/** A dark colour theme's block (the system's dark, unless forced light) and its twin for forced
 *  dark; a light theme's plain rule. */
const themeDark = (palette: string): RegExp =>
  new RegExp(
    `@media \\(prefers-color-scheme: dark\\)\\s*\\{\\s*:root\\[data-palette-dark='${palette}'\\]:not\\(\\[data-theme='light'\\]\\)\\s*\\{([^}]*)\\}\\s*\\}`,
    'g',
  );
const themeDarkTwin = (palette: string): RegExp =>
  new RegExp(
    `(?:^|\\})\\s*:root\\[data-palette-dark='${palette}'\\]\\[data-theme='dark'\\]\\s*\\{([^}]*)\\}`,
    'g',
  );
const themeLight = (palette: string): RegExp =>
  new RegExp(`(?:^|\\})\\s*:root\\[data-palette-light='${palette}'\\]\\s*\\{([^}]*)\\}`, 'g');

/** The themes of `scheme` but the default, which is the scheme's own rules. */
const themesOf = (scheme: Scheme): Palette[] =>
  PALETTES[scheme].filter((palette) => palette !== 'default');

/** The property names of a block's declarations. */
const namesOf = (block: string): string[] =>
  declarations(block).map((one) => one.split(':')[0] ?? '');

/** The style sheets with colour themes. */
const THEMED = ['style.css', 'terminal-view.css'];

describe('one set of dark values (H4): the media block and its twin', () => {
  const sheets = readdirSync(WEB).filter((name) => name.endsWith('.css'));

  test('the three style sheets with a dark scheme are style.css, terminal-view.css and attention.css', () => {
    assert.deepEqual(
      sheets.filter((name) => uncommented(name).includes('prefers-color-scheme')).sort(),
      ['attention.css', 'style.css', 'terminal-view.css'],
    );
  });

  for (const name of sheets) {
    test(`${name}: every scheme query is a dark one scoped to "not forced light", with one twin for forced dark holding the same declarations in the same order`, () => {
      const css = uncommented(name);
      assert.doesNotMatch(css, /prefers-color-scheme:\s*light/, 'no light query');
      assert.doesNotMatch(css, /light-dark\(/, 'no light-dark()');
      const queries = css.match(/prefers-color-scheme/g)?.length ?? 0;
      const system = [...css.matchAll(SYSTEM_DARK)];
      const forced = [...css.matchAll(FORCED_DARK)];
      // A themed sheet has a dark block and its twin for each dark theme too (below).
      const darkThemes = THEMED.includes(name) ? themesOf('dark').length : 0;
      assert.equal(system.length + darkThemes, queries, 'every query is a scoped dark block');
      assert.equal(forced.length, system.length, 'one forced-dark rule for the default');
      if (queries === 0) {
        assert.doesNotMatch(css, /data-theme/, 'no forced rule without a system one');
        return;
      }
      assert.equal(system.length, 1, 'one default dark block');
      // No other rule reads the mode: what forced dark draws is the twins' variables only.
      assert.equal(
        css.match(/data-theme/g)?.length,
        2 + 2 * darkThemes,
        'data-theme only in the dark blocks and their twins',
      );
      const dark = declarations(system[0]?.[1] ?? '');
      assert.ok(dark.length > 0, 'the dark block declares something');
      assert.deepEqual(declarations(forced[0]?.[1] ?? ''), dark, 'the twin is the same');
      // Forced light is plain :root: every property the dark block sets has its light value there.
      const light = LIGHT.exec(css);
      assert.ok(light !== null, 'a light :root');
      const lightNames = new Set(declarations(light[1] ?? '').map((one) => one.split(':')[0]));
      for (const one of dark) {
        assert.ok(lightNames.has(one.split(':')[0]), `${one.split(':')[0]} has a light value`);
      }
    });
  }

  test('the style sheets with colour themes are style.css and terminal-view.css; no other reads them', () => {
    assert.deepEqual(
      sheets.filter((name) => /data-palette/.test(uncommented(name))).sort(),
      THEMED,
    );
  });

  for (const name of THEMED) {
    test(`${name}: every theme of PALETTES but the default is there, laid over its scheme: a light one a plain rule ahead of the dark scheme, a dark one a scoped dark block with its twin holding the same declarations in the same order; each sets only properties the dark scheme sets, so that the scheme's own rules, and nothing else, decide what it leaves`, () => {
      const css = uncommented(name);
      const system = [...css.matchAll(SYSTEM_DARK)][0];
      assert.ok(system !== undefined, 'a default dark block');
      const darkNames = new Set(namesOf(system[1] ?? ''));
      const light = themesOf('light');
      const dark = themesOf('dark');
      assert.equal(
        css.match(/data-palette-light/g)?.length,
        light.length,
        'one rule per light theme',
      );
      assert.equal(css.match(/data-palette-dark/g)?.length, 2 * dark.length, 'two per dark theme');
      for (const palette of light) {
        const rules = [...css.matchAll(themeLight(palette))];
        assert.equal(rules.length, 1, `light ${palette}: one rule`);
        const rule = rules[0];
        assert.ok(
          rule !== undefined && (rule.index ?? 0) < (system.index ?? 0),
          `light ${palette} ahead of the dark scheme`,
        );
        const names = namesOf(rule[1] ?? '');
        assert.ok(names.length > 0, `light ${palette} declares something`);
        for (const one of names) {
          assert.ok(darkNames.has(one), `light ${palette}: ${one} is the dark scheme's too`);
        }
      }
      for (const palette of dark) {
        const blocks = [...css.matchAll(themeDark(palette))];
        const twins = [...css.matchAll(themeDarkTwin(palette))];
        assert.equal(blocks.length, 1, `dark ${palette}: one block`);
        assert.equal(twins.length, 1, `dark ${palette}: one twin`);
        const declared = declarations(blocks[0]?.[1] ?? '');
        assert.ok(declared.length > 0, `dark ${palette} declares something`);
        assert.deepEqual(
          declarations(twins[0]?.[1] ?? ''),
          declared,
          `dark ${palette}: the twin is the same`,
        );
        for (const one of namesOf(blocks[0]?.[1] ?? '')) {
          assert.ok(darkNames.has(one), `dark ${palette}: ${one} is the dark scheme's too`);
        }
      }
    });
  }

  test('style.css: color-scheme light in :root, dark in the dark block (scroll bars, form controls)', () => {
    const css = uncommented('style.css');
    assert.ok(declarations(LIGHT.exec(css)?.[1] ?? '').includes('color-scheme: light'));
    const dark = [...css.matchAll(SYSTEM_DARK)][0]?.[1] ?? '';
    assert.ok(declarations(dark).includes('color-scheme: dark'));
  });
});

describe('Fomalhaut’s colours (an original palette, in both schemes)', () => {
  /** The declarations of a rule's body, name to value. */
  const named = (body: string): Record<string, string> =>
    Object.fromEntries(
      declarations(body).map((one) => {
        const [prop = '', value = ''] = one.split(/:\s*/);
        return [prop.trim(), value.trim()];
      }),
    );
  /** The declarations of a sheet's light Fomalhaut rule. */
  const fomalhaut = (name: string): Record<string, string> =>
    named(themeLight('fomalhaut').exec(uncommented(name))?.[1] ?? '');
  /** The declarations of a sheet's dark Fomalhaut block and of its twin (one each, else none). */
  const darkFomalhaut = (name: string): Record<string, string>[] => {
    const css = uncommented(name);
    return [themeDark('fomalhaut'), themeDarkTwin('fomalhaut')].map((rule) =>
      [...css.matchAll(rule)].length === 1 ? named([...css.matchAll(rule)][0]?.[1] ?? '') : {},
    );
  };

  test('style.css: the page’s values, the planner’s --card-edge and --faint included', () => {
    assert.deepEqual(fomalhaut('style.css'), {
      '--bg': '#f1ede6',
      '--panel': '#fbf9f5',
      '--panel2': '#f6f2ec',
      '--line': '#e6e0d6',
      '--line2': '#d6cdc0',
      '--edge': '#ece6dd',
      '--card-edge': '#d3c8b8',
      '--text': '#2f2a24',
      '--dim': '#6b6156',
      '--faint': '#958a7c',
      '--sel': '#e3e9d9',
      '--selline': '#6f8a57',
      '--accent': '#5a7547',
      '--kbd': '#ede8df',
      '--term-bg': '#faf7f1',
      '--term-fg': '#2f2a24',
    });
  });

  test('terminal-view.css: the sixteen colours, the selection and the cursor; no --tv-overlay (the light default stays)', () => {
    assert.deepEqual(fomalhaut('terminal-view.css'), {
      '--tv-black': '#2f2a24',
      '--tv-red': '#a8483a',
      '--tv-green': '#5a7547',
      '--tv-yellow': '#8f6b1f',
      '--tv-blue': '#4a6782',
      '--tv-magenta': '#85566f',
      '--tv-cyan': '#44766f',
      '--tv-white': '#7d7366',
      '--tv-bright-black': '#6b6156',
      '--tv-bright-red': '#b8613f',
      '--tv-bright-green': '#6f8a57',
      '--tv-bright-yellow': '#b07a2a',
      '--tv-bright-blue': '#5f7f9c',
      '--tv-bright-magenta': '#9c6a84',
      '--tv-bright-cyan': '#5a8c84',
      '--tv-bright-white': '#a2988a',
      '--tv-selection': '#dfe6d3',
      '--tv-cursor': '#b8613f',
    });
  });

  test('style.css, dark: the block and its twin hold the same 17 values, --on-accent included', () => {
    const values = {
      '--bg': '#272420',
      '--panel': '#2d2925',
      '--panel2': '#312d28',
      '--line': '#39342e',
      '--line2': '#453f38',
      '--edge': '#332f2a',
      '--card-edge': '#524b42',
      '--text': '#d3caba',
      '--dim': '#ada396',
      '--faint': '#7b7266',
      '--sel': '#32382d',
      '--selline': '#93a882',
      '--accent': '#8ca079',
      '--on-accent': '#272420',
      '--kbd': '#3a352f',
      '--term-bg': '#24211c',
      '--term-fg': '#cec5b6',
    };
    const [block, twin] = darkFomalhaut('style.css');
    assert.deepEqual(block, values);
    assert.deepEqual(twin, values);
  });

  test('terminal-view.css, dark: the block and its twin hold the sixteen colours, the selection, the cursor and the overlay', () => {
    const values = {
      '--tv-black': '#39342e',
      '--tv-red': '#c48372',
      '--tv-green': '#99a883',
      '--tv-yellow': '#c1a065',
      '--tv-blue': '#8c9dae',
      '--tv-magenta': '#af90a1',
      '--tv-cyan': '#87a89f',
      '--tv-white': '#c9c1b2',
      '--tv-bright-black': '#92877a',
      '--tv-bright-red': '#cd967c',
      '--tv-bright-green': '#abb995',
      '--tv-bright-yellow': '#ceb17c',
      '--tv-bright-blue': '#a0b1c1',
      '--tv-bright-magenta': '#bfa2b2',
      '--tv-bright-cyan': '#9cb8b0',
      '--tv-bright-white': '#e1dacd',
      '--tv-selection': '#3c4435',
      '--tv-cursor': '#c1a065',
      '--tv-overlay': 'rgba(45, 41, 37, 0.94)',
    };
    const [block, twin] = darkFomalhaut('terminal-view.css');
    assert.deepEqual(block, values);
    assert.deepEqual(twin, values);
  });
});

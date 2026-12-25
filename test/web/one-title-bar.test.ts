// One title bar (S2 12.12, issue #255), the rules of web/style.css that Edge reads and no layout
// shows: what moves the window (`app-region`). Edge's drag regions win over what is drawn on top of
// them, so each layer that can lie over the title bar must be named no-drag; a new one that is not
// fails here. The layout and the clicks are test-page/one-title-bar.test.ts's.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

const WEB = new URL('../../web/', import.meta.url);
const sheets = readdirSync(WEB)
  .filter((name) => name.endsWith('.css'))
  .map((name) => ({
    name,
    css: readFileSync(new URL(name, WEB), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }));

interface Rule {
  sheet: string;
  selectors: string[];
  body: string;
}
/** The innermost rules of every style sheet: a selector list and its declarations. */
const rules: Rule[] = sheets.flatMap(({ name, css }) =>
  [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((match) => ({
    sheet: name,
    selectors: (match[1] ?? '').split(',').map((one) => one.trim()),
    body: match[2] ?? '',
  })),
);
const regions = (value: string): Rule[] =>
  rules.filter((rule) => new RegExp(`(?:^|[;\\s])app-region:\\s*${value};`).test(rule.body));

describe('what moves the window in one title bar', () => {
  test('one rule makes the bar move it and one takes the controls out, both only in that mode', () => {
    const drag = regions('drag');
    const none = regions('no-drag');
    assert.deepEqual(
      drag.map((rule) => rule.selectors),
      [['.titlebar']],
    );
    assert.equal(none.length, 1);
    assert.ok(none[0]?.selectors.includes('.titlebar button'));
    for (const rule of [...drag, ...none]) {
      const value = rule === drag[0] ? 'drag' : 'no-drag';
      assert.match(rule.body, new RegExp(`-webkit-app-region: ${value};`), 'Edge knows this name');
    }
    const style = sheets.find((one) => one.name === 'style.css')?.css ?? '';
    const mode = style.indexOf('@media (display-mode: window-controls-overlay) {');
    assert.ok(mode >= 0);
    assert.ok(style.indexOf('app-region') > mode, 'nothing of it before the mode');
  });

  test('every layer over the page that takes a click is no-drag', () => {
    const noDrag = regions('no-drag').flatMap((rule) => rule.selectors);
    const layers = rules.filter((rule) => /position:\s*fixed/.test(rule.body));
    assert.ok(layers.length >= 9, `the layers are found (${layers.length})`);
    for (const { sheet, selectors, body } of layers) {
      if (/pointer-events:\s*none/.test(body)) continue;
      for (const one of selectors) assert.ok(noDrag.includes(one), `${sheet}: ${one} is no-drag`);
    }
  });
});

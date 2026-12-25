// The panels' words, the panel's width and the check of what a frame posts (S2 12.6, 15.6;
// web/panels-text.js, pure), and that panels.css and the server hold the same numbers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import { MAX_PANEL_LINE_BYTES, parsePageMessage } from '../../src/window/protocol.ts';
import { linkToOpen } from '../../src/window/windows.ts';
import { DEFAULT_WIDTH } from '../../web/list-width-text.js';
import {
  askLines,
  diedOpening,
  BAR_WIDTH,
  DEFAULT_SHARE,
  errorNote,
  frameChords,
  keyboardRule,
  lockOf,
  readTrying,
  held,
  linkOffer,
  MAX_ADDRESS,
  MAX_SEND_BYTES,
  MAX_SENDS_PER_SECOND,
  MIN_WIDTH,
  programText,
  RIGHT_ROOM,
  sendLimit,
  sendLine,
  shownAddress,
  stateText,
  widthOf,
} from '../../web/panels-text.js';
import type { Holding, Seen } from '../../web/panels-text.js';

describe('the panel’s width', () => {
  test('a stored whole number, at least the smallest; anything else is none', () => {
    assert.equal(widthOf('500'), 500);
    assert.equal(widthOf('12'), MIN_WIDTH);
    for (const value of [null, '', '-300', '500px', '500.5', '1e3', '123456', 500]) {
      assert.equal(widthOf(value), null, String(value));
    }
  });

  test('a drag leaves the right side its room, and the panel its smallest width', () => {
    assert.equal(held(300.7, 1400, 400), 300);
    assert.equal(held(5000, 1400, 400), 1400 - 400 - BAR_WIDTH - RIGHT_ROOM);
    assert.equal(held(100, 1400, 400), MIN_WIDTH);
    assert.equal(held(300, 700, 400), MIN_WIDTH, 'a narrow window: the right side gives way');
  });

  test('panels.css shows it with the same numbers', () => {
    const css = readFileSync(new URL('../../web/panels.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    for (const rule of [
      `--list-now: var(--list-shown, ${DEFAULT_WIDTH}px);`,
      `--panel-now: var(--panel-width, (100vw - var(--list-now)) * ${DEFAULT_SHARE});`,
      `${BAR_WIDTH}px max(${MIN_WIDTH}px, min(var(--panel-now), 100vw - var(--list-now) - ${BAR_WIDTH}px - ${RIGHT_ROOM}px));`,
    ]) {
      assert.ok(css.includes(rule), rule);
    }
  });
});

describe('the words of the list', () => {
  test('a program as a command line, quoted where a word needs it', () => {
    assert.equal(programText(['node', './data.mjs', '--a=1']), 'node ./data.mjs --a=1');
    assert.equal(programText(['sh', '-c', "echo 'a b'"]), String.raw`sh -c 'echo '\''a b'\'''`);
    assert.equal(programText(['a', '$HOME', '\\u{1b}[1m']), String.raw`a '$HOME' '\u{1b}[1m'`);
  });

  test('a state, and what turning on means', () => {
    const states = (['new', 'off', 'changed', 'on'] as const).map((state) =>
      stateText({ state }, true),
    );
    assert.deepEqual(states, ['new · off', 'off', 'off: it changed', 'open']);
    assert.equal(stateText({ state: 'on' }, false), 'on');
    assert.deepEqual(askLines({ program: ['a', 'b c'], folder: '~/p', from: 'o/r at 1a2b3c4' }), [
      ['Runs', "a 'b c'"],
      ['In', '~/p'],
      ['From', 'o/r at 1a2b3c4'],
    ]);
    const plain = askLines({ program: null, folder: '~/p', from: null });
    assert.equal(plain[0]?.[1], 'no program, only its page');
    assert.equal(plain[2]?.[1], 'this folder; skydeck did not fetch it');
  });
});

describe('what a frame posts', () => {
  test('a value goes on as JSON the server takes, or not at all', () => {
    assert.equal(MAX_SEND_BYTES, MAX_PANEL_LINE_BYTES);
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    const left = [undefined, 1n, cycle, Symbol.iterator, 'é'.repeat(MAX_SEND_BYTES / 2)];
    for (const value of left) assert.ok('note' in sendLine(value));
    const longest = 'é'.repeat(MAX_SEND_BYTES / 2 - 1);
    for (const value of [null, 0, '', { a: ['x\n'] }, '\ud800', NaN, longest]) {
      const sent = sendLine(value);
      assert.ok('line' in sent, String(value));
      const message = JSON.stringify({ t: 'panel-in', run: 1, line: sent.line });
      assert.equal(parsePageMessage(message).ok, true, sent.line.slice(0, 40));
    }
  });

  test('a link is offered only as a plain https address, and one the server opens', () => {
    const base = 'https://example.com/';
    const longest = `${base}${'a'.repeat(MAX_ADDRESS - base.length)}`;
    for (const url of [base, longest, 'https://example.com/a b?q=é#x']) {
      const offer = linkOffer(url);
      assert.ok('href' in offer, url.slice(0, 40));
      assert.equal(linkToOpen(offer.href), offer.href);
    }
    for (const url of [
      `${longest}a`,
      `${base}${'é'.repeat(400)}`, // longer once encoded
      'http://example.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user@example.com/',
      'https://:secret@example.com/',
      'example.com',
      '',
      5,
      undefined,
    ]) {
      assert.ok('note' in linkOffer(url), String(url).slice(0, 40));
    }
  });

  test('an address is cut in its middle, never in its host', () => {
    assert.equal(shownAddress('https://example.com/a'), 'https://example.com/a');
    const long = `https://example.com/${'a'.repeat(100)}/the-end`;
    assert.equal(shownAddress(long), `${long.slice(0, 40)}…${long.slice(-20)}`);
    const host = `https://github.com.${'x'.repeat(50)}.evil.example/`;
    assert.ok(shownAddress(`${host}${'p'.repeat(100)}`).startsWith(`${host}…`));
  });

  test('at most so many messages in any second', () => {
    const may = sendLimit();
    const passed = Array.from({ length: MAX_SENDS_PER_SECOND + 5 }, (_, n) => may(n));
    assert.equal(passed.filter(Boolean).length, MAX_SENDS_PER_SECOND);
    assert.equal(may(999), false);
    assert.equal(may(1000), true, 'the first one is a second old');
    assert.equal(may(1000), false);
  });

  test('an error’s text is cut, and one that is no text is not shown', () => {
    assert.equal(errorNote('x'.repeat(400)).length, 300);
    assert.equal(errorNote({ toString: 1 }), 'an error in the panel');
  });
});

describe('the keys a frame hands over', () => {
  test('every letter the window takes with Ctrl+Shift, but the browser’s plain paste', () => {
    assert.equal(frameChords(), 'bcfhjlnoprs');
  });
});

describe('a panel does not take the keyboard by itself', () => {
  const inFrame: Seen = { kind: 'look', inFrame: true };
  const outside: Seen = { kind: 'look', inFrame: false };
  const press: Seen = { kind: 'word', down: true };
  const none: Seen = { kind: 'word', down: false };
  const own: Seen = { kind: 'own' };
  const timeout: Seen = { kind: 'timeout' };
  /** The state after `all`, and which of them gave the keyboard back. */
  const run = (...all: Seen[]): [Holding, number[]] => {
    let state: Holding = 'out';
    const back: number[] = [];
    all.forEach((seen, n) => {
      const next = keyboardRule(state, seen);
      state = next.state;
      if (next.giveBack) back.push(n);
    });
    return [state, back];
  };
  for (const [what, seen, state, back] of [
    ['a press of the mouse keeps it', [inFrame, press], 'kept', []],
    ['the page’s own focus() keeps it', [inFrame, own], 'kept', []],
    ['the panel’s own focus() does not', [inFrame, none], 'out', [1]],
    ['no word in time: it goes back', [inFrame, inFrame, timeout], 'out', [2]],
    ['a word that comes late counts for nothing', [inFrame, timeout, outside, press], 'out', [1]],
    ['the user left before the word came', [inFrame, outside, none, timeout], 'out', []],
    [
      'coming back to the window is no taking',
      [inFrame, press, inFrame, none, inFrame, timeout],
      'kept',
      [],
    ],
    ['taken again after the user left', [inFrame, press, outside, inFrame, none], 'out', [4]],
    ['a word while it is outside', [press, none, own, timeout], 'out', []],
  ] as [string, Seen[], Holding, number[]][]) {
    test(what, () => assert.deepEqual(run(...seen), [state, back]));
  }
});

describe('the mark of a panel that is being opened at the start', () => {
  const trying = { name: 'p', window: 'a'.repeat(16), atMs: 1000 };
  test('is read whole or not at all', () => {
    assert.deepEqual(readTrying(JSON.stringify(trying)), trying);
    for (const text of [
      null,
      '',
      '{',
      'null',
      '5',
      '{"name":"p"}',
      '{"name":1,"window":"","atMs":1}',
    ]) {
      assert.equal(readTrying(text), null, String(text));
    }
  });
  test('its window lives while its lock is held and the mark is young', () => {
    const lock = lockOf(trying.window);
    assert.equal(diedOpening(trying, ['x', lock], 1000 + 14_999), false);
    assert.equal(diedOpening(trying, ['x', lock], 1000 + 15_000), true);
    assert.equal(diedOpening(trying, [lock], 999), true, 'a clock that was set back');
    assert.equal(diedOpening(trying, [lockOf('b')], 1001), true);
  });
});

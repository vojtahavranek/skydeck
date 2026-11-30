import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hotkeyParts } from '../../web/hotkey.js';
import { listKey } from '../../web/keys.js';

/** The labels of issue #228 and their keys: header (every label it can show), carry-over bar. */
const LABELS: ReadonlyArray<readonly [label: string, key: string, before: string]> = [
  ['Note', 'n', ''],
  ['Restart', 'r', ''],
  ['Done', 'd', ''],
  ['Undone', 'd', 'Un'],
  ['Park', 'k', 'Par'],
  ['Unpark', 'k', 'Unpar'],
  ['Unread', 'e', 'Unr'],
  ['Read', 'e', 'R'],
  ['+ ticket', 't', '+ '],
  ['Ticket', 't', ''],
  ['+ PR', 'p', '+ '],
  ['Pull requests', 'p', ''],
  ['+ group', 'g', '+ '],
  ['Carry over', 'c', ''],
];

test('#228: each label splits at the first place its key stands, whatever its case', () => {
  for (const [label, key, before] of LABELS) {
    const parts = hotkeyParts(label, key);
    assert.ok(parts !== null, label);
    assert.equal(parts.before, before, label);
    assert.equal(parts.letter.toLowerCase(), key, label);
    assert.equal(parts.before + parts.letter + parts.after, label, `${label}: nothing added`);
  }
});

test('#228: the key of each label is the list key of its button, a letter the list handles', () => {
  const kinds: Record<string, string> = {
    n: 'edit',
    r: 'restart',
    d: 'done',
    k: 'park',
    e: 'unread',
    t: 'edit',
    p: 'edit',
    g: 'edit',
    c: 'carry',
  };
  for (const [label, key] of LABELS) {
    const action = listKey({
      key,
      code: `Key${key.toUpperCase()}`,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
    assert.equal(action?.kind, kinds[key], `${label}: ${key}`);
  }
});

test('the first place, not a later one; upper case matched as lower case', () => {
  assert.deepEqual(hotkeyParts('Kick back', 'k'), { before: '', letter: 'K', after: 'ick back' });
  assert.deepEqual(hotkeyParts('a Bb', 'b'), { before: 'a ', letter: 'B', after: 'b' });
  assert.deepEqual(hotkeyParts('x', 'x'), { before: '', letter: 'x', after: '' });
});

test('a label without the letter: null', () => {
  assert.equal(hotkeyParts('Shell', 'k'), null);
  assert.equal(hotkeyParts('', 'k'), null);
  assert.equal(hotkeyParts('✎', 'g'), null);
});

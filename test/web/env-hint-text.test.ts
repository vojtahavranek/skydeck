// Issue #234 (S2 5.2, 12.1): the words of the bar of a changed startup file (web/env-hint-text.js),
// pure: the file and the command as code, "a new terminal", the time the environment was taken as
// an absolute date in the zone given; without a readable time, no parenthesis.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hintParts } from '../../web/env-hint-text.js';

const NOW = Date.parse('2026-11-15T12:00:00Z');
const TAKEN = String(BigInt(Date.parse('2026-11-12T17:02:00Z')) * 1_000_000n);

test('the parts: the file and the command as code, the date in the zone given, and what to do', () => {
  const parts = hintParts({ file: '~/.bashrc', takenAtNs: TAKEN }, NOW, 'Europe/Prague');
  assert.deepEqual(
    parts.filter((part) => part.code === true).map((part) => part.text),
    ['~/.bashrc', 'skydeck window --restart'],
  );
  const sentence = parts.map((part) => part.text).join('');
  assert.equal(
    sentence,
    "~/.bashrc changed after this window's server took its environment (12 Nov at 18:02). New sessions here do not have the change yet. To apply it, open a new terminal and run skydeck window --restart, then restart the sessions that need it.",
  );
  assert.match(sentence, /a new terminal/);
  assert.deepEqual(
    parts.filter((part) => part.whole === true).map((part) => part.text),
    ['skydeck window --restart'],
    'the command alone is kept on one line; the file may wrap',
  );
  assert.equal(parts[0]?.text, '~/.bashrc', 'the file first');
  assert.match(
    hintParts({ file: '~/.bashrc', takenAtNs: TAKEN }, NOW, 'UTC')
      .map((part) => part.text)
      .join(''),
    /\(12 Nov at 17:02\)/,
  );
});

test('a time that is none: no parenthesis', () => {
  const sentence = hintParts({ file: '~/.profile', takenAtNs: 'soon' }, NOW, 'UTC')
    .map((part) => part.text)
    .join('');
  assert.equal(
    sentence,
    "~/.profile changed after this window's server took its environment. New sessions here do not have the change yet. To apply it, open a new terminal and run skydeck window --restart, then restart the sessions that need it.",
  );
});

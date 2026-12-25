import assert from 'node:assert/strict';
import { test } from 'node:test';

import { asksOf } from '../../src/sessions/asks.ts';
import { holderWith } from '../helpers/derived.ts';

const running = (...holders: ReturnType<typeof holderWith>[]) =>
  asksOf({ state: 'running', holders });

test('asksOf: a holder whose status is waiting asks, with its waitingFor', () => {
  assert.deepEqual(running(holderWith('waiting', 'permission prompt')), {
    asks: true,
    detail: 'permission prompt',
  });
});

test('asksOf: of two holders, one that waits is enough', () => {
  assert.deepEqual(running(holderWith('busy'), holderWith('waiting', 'input needed')), {
    asks: true,
    detail: 'input needed',
  });
});

test('asksOf: no waitingFor, or one that is nothing once sanitised, is no detail', () => {
  for (const waitingFor of [null, '', '  ', '\x1b[2J\x07']) {
    assert.deepEqual(running(holderWith('waiting', waitingFor)), { asks: true, detail: null });
  }
});

test('asksOf: the detail is sanitised and trimmed', () => {
  assert.equal(
    running(holderWith('waiting', ' \x1b[31mdialog\x1b[0m open ')).detail,
    'dialog open',
  );
});

test('asksOf: a session that is not running does not ask', () => {
  assert.deepEqual(asksOf({ state: 'not-running', holders: [] }), { asks: false, detail: null });
});

test('asksOf: a holder that is busy or idle does not ask, whatever its waitingFor says', () => {
  for (const status of ['busy', 'idle']) {
    assert.deepEqual(running(holderWith(status, 'input needed')), { asks: false, detail: null });
  }
  assert.equal(running(holderWith(null), holderWith('idle')).asks, false);
});

test('asksOf: without a live file, or with another status, it is not known', () => {
  assert.deepEqual(running(holderWith(null)), { asks: null, detail: null });
  assert.deepEqual(running(holderWith('shell', 'x')), { asks: null, detail: null });
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  HOOK_EVENTS,
  addHookEntries,
  cleanupPeriodDays,
  hookCommand,
  hookEntry,
  hookEntryLine,
  hookLine,
  hookStatus,
  removeHookEntries,
  rewriteReport,
  settingsPath,
} from '../../src/claude/settings.ts';
import type { HookEvent } from '../../src/claude/settings.ts';
import { SkydeckError } from '../../src/platform/errors.ts';

const H = '/home/dev/.local/share/skydeck/skydeck-hook';
const E = (event: HookEvent) => hookEntry(H, event);

const FOREIGN_GROUP = { matcher: '', hooks: [{ type: 'command', command: 'other' }] };

/** What install wrote for SessionStart before #236, written out (not taken from the code). */
const OLDER = `'${H}' SessionStart >/dev/null 2>&1 || true`;
const NEW_START = `'${H}' SessionStart 2>/dev/null || true`;
const END = `'${H}' SessionEnd >/dev/null 2>&1 || true`;
const olderHook = (fields: Record<string, unknown> = {}) => ({
  type: 'command',
  command: OLDER,
  timeout: 5,
  ...fields,
});
const FOREIGN_INPUT = JSON.stringify({ model: 'opus', hooks: { SessionStart: [FOREIGN_GROUP] } });

/** Parses the text of an edit, which must be valid JSON. */
function parse(text: string): unknown {
  return JSON.parse(text);
}

describe('settings: the constants and the command', () => {
  test('HOOK_EVENTS lists the two hooked events in order', () => {
    assert.deepEqual([...HOOK_EVENTS], ['SessionStart', 'SessionEnd']);
  });

  test('settingsPath is settings.json in the Claude home', () => {
    assert.equal(settingsPath('/c'), '/c/settings.json');
  });

  test('hookCommand quotes the path and names the event; SessionStart lets stdout through, SessionEnd drops it', () => {
    assert.equal(
      hookCommand(H, 'SessionStart'),
      "'/home/dev/.local/share/skydeck/skydeck-hook' SessionStart 2>/dev/null || true",
    );
    assert.equal(
      hookCommand(H, 'SessionEnd'),
      "'/home/dev/.local/share/skydeck/skydeck-hook' SessionEnd >/dev/null 2>&1 || true",
    );
  });

  test('hookCommand refuses a path with a quote in it', () => {
    assert.throws(() => hookCommand("/a'b", 'SessionEnd'), SkydeckError);
  });

  test('hookEntry is one matcher group with one command hook and a timeout of 5', () => {
    assert.deepEqual(hookEntry(H, 'SessionEnd'), {
      hooks: [{ type: 'command', command: hookCommand(H, 'SessionEnd'), timeout: 5 }],
    });
  });
});

describe('settings: addHookEntries', () => {
  test('creates the whole file when there is none: the new SessionStart, the unchanged SessionEnd', () => {
    const edit = addHookEntries(null, H);

    assert.equal(edit.changed, true);
    assert.deepEqual(edit.events, ['SessionStart', 'SessionEnd']);
    assert.deepEqual(edit.replaced, []);
    assert.deepEqual((parse(edit.text) as { hooks: unknown }).hooks, {
      SessionStart: [{ hooks: [{ type: 'command', command: NEW_START, timeout: 5 }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: END, timeout: 5 }] }],
    });
    assert.deepEqual(parse(edit.text), {
      hooks: { SessionStart: [E('SessionStart')], SessionEnd: [E('SessionEnd')] },
    });
    assert.equal(edit.text, JSON.stringify(parse(edit.text), null, 2) + '\n');
  });

  test('foreign settings and foreign hooks survive, in their order', () => {
    const edit = addHookEntries(FOREIGN_INPUT, H);

    const parsed = parse(edit.text) as { hooks: Record<string, unknown> };
    assert.deepEqual(Object.keys(parsed), ['model', 'hooks']);
    assert.deepEqual(parsed.hooks['SessionStart'], [FOREIGN_GROUP, E('SessionStart')]);
    assert.deepEqual(parsed.hooks['SessionEnd'], [E('SessionEnd')]);
  });

  test('installing twice changes the file once', () => {
    const first = addHookEntries(null, H);

    const second = addHookEntries(first.text, H);

    assert.equal(second.changed, false);
    assert.equal(second.text, first.text);
    assert.deepEqual(second.events, []);
  });

  test('a half-installed file gets only the missing entry', () => {
    const half = JSON.stringify({ hooks: { SessionStart: [E('SessionStart')] } });

    const edit = addHookEntries(half, H);

    assert.equal(edit.changed, true);
    assert.deepEqual(edit.events, ['SessionEnd']);
    assert.deepEqual(parse(edit.text), {
      hooks: { SessionStart: [E('SessionStart')], SessionEnd: [E('SessionEnd')] },
    });
  });

  test('an unchanged file is returned byte for byte, not re-formatted', () => {
    const installed = addHookEntries(null, H).text;
    const compact = JSON.stringify(parse(installed));

    const edit = addHookEntries(compact, H);

    assert.equal(edit.changed, false);
    assert.equal(edit.text, compact);
  });

  test('our command inside a group that has a matcher counts as installed', () => {
    const grouped = JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: 'startup', hooks: [E('SessionStart').hooks[0]] }],
        SessionEnd: [E('SessionEnd')],
      },
    });

    const edit = addHookEntries(grouped, H);

    assert.equal(edit.changed, false);
  });

  for (const text of ['not json', '[]', '{"hooks":[]}', '{"hooks":{"SessionStart":{}}}']) {
    test(`malformed settings ${text} throw a SkydeckError`, () => {
      assert.throws(() => addHookEntries(text, H), SkydeckError);
    });
  }

  test('a file that is not valid JSON says so', () => {
    assert.throws(() => addHookEntries('{"hooks":', H), /not valid JSON/);
  });

  test('a hooks object holding other events is kept', () => {
    const text = JSON.stringify({ hooks: { Stop: [FOREIGN_GROUP] } });

    const edit = addHookEntries(text, H);

    const parsed = parse(edit.text) as { hooks: Record<string, unknown> };
    assert.deepEqual(Object.keys(parsed.hooks), ['Stop', 'SessionStart', 'SessionEnd']);
  });
});

describe('settings: addHookEntries replaces an entry of the older form in place', () => {
  test('among foreign groups, inside a group with a matcher and other hooks, with a timeout of its own', () => {
    const other = { type: 'command', command: 'other', timeout: 9 };
    const text = JSON.stringify({
      model: 'opus',
      hooks: {
        Stop: [FOREIGN_GROUP],
        SessionStart: [
          FOREIGN_GROUP,
          { matcher: 'startup', hooks: [other, olderHook({ timeout: 12 }), other] },
          FOREIGN_GROUP,
        ],
        SessionEnd: [E('SessionEnd')],
      },
    });

    const edit = addHookEntries(text, H);

    assert.equal(edit.changed, true);
    assert.deepEqual(edit.events, []);
    assert.deepEqual(edit.replaced, [
      {
        event: 'SessionStart',
        before: olderHook({ timeout: 12 }),
        after: olderHook({ timeout: 12, command: NEW_START }),
      },
    ]);
    assert.deepEqual(parse(edit.text), {
      model: 'opus',
      hooks: {
        Stop: [FOREIGN_GROUP],
        SessionStart: [
          FOREIGN_GROUP,
          {
            matcher: 'startup',
            hooks: [other, olderHook({ timeout: 12, command: NEW_START }), other],
          },
          FOREIGN_GROUP,
        ],
        SessionEnd: [E('SessionEnd')],
      },
    });
    // The keys of the hook keep their order: only the command's value changed.
    const hooks = (parse(edit.text) as { hooks: { SessionStart: { hooks: object[] }[] } }).hooks;
    assert.deepEqual(Object.keys(hooks.SessionStart[1]?.hooks[1] ?? {}), [
      'type',
      'command',
      'timeout',
    ]);

    const again = addHookEntries(edit.text, H);

    assert.equal(again.changed, false);
    assert.equal(again.text, edit.text);
    assert.deepEqual(again.replaced, []);
  });

  test('an older SessionStart beside a missing SessionEnd: the one appended, the other replaced', () => {
    const text = JSON.stringify({ hooks: { SessionStart: [{ hooks: [olderHook()] }] } });

    const edit = addHookEntries(text, H);

    assert.deepEqual(edit.events, ['SessionEnd']);
    assert.deepEqual(edit.replaced, [
      { event: 'SessionStart', before: olderHook(), after: olderHook({ command: NEW_START }) },
    ]);
    assert.deepEqual(parse(edit.text), {
      hooks: { SessionStart: [E('SessionStart')], SessionEnd: [E('SessionEnd')] },
    });
  });

  for (const order of ['older first', 'current first']) {
    test(`an older and a current entry side by side (${order}): unchanged`, () => {
      const older = { hooks: [olderHook()] };
      const groups =
        order === 'older first' ? [older, E('SessionStart')] : [E('SessionStart'), older];
      const text = JSON.stringify({
        hooks: { SessionStart: groups, SessionEnd: [E('SessionEnd')] },
      });

      const edit = addHookEntries(text, H);

      assert.equal(edit.changed, false);
      assert.equal(edit.text, text);
      assert.deepEqual(edit.replaced, []);
    });
  }

  test('the older form twice: the first replaced, the second kept, then unchanged', () => {
    const text = JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [olderHook()] }, { hooks: [olderHook()] }],
        SessionEnd: [E('SessionEnd')],
      },
    });

    const edit = addHookEntries(text, H);

    assert.equal(edit.replaced.length, 1);
    assert.deepEqual(parse(edit.text), {
      hooks: {
        SessionStart: [E('SessionStart'), { hooks: [olderHook()] }],
        SessionEnd: [E('SessionEnd')],
      },
    });
    assert.equal(addHookEntries(edit.text, H).changed, false);
  });

  test('the older SessionStart command under SessionEnd is not ours: SessionEnd gets its entry beside it', () => {
    const text = JSON.stringify({
      hooks: { SessionStart: [E('SessionStart')], SessionEnd: [{ hooks: [olderHook()] }] },
    });

    const edit = addHookEntries(text, H);

    assert.deepEqual(edit.events, ['SessionEnd']);
    assert.deepEqual(edit.replaced, []);
    assert.deepEqual((parse(edit.text) as { hooks: { SessionEnd: unknown[] } }).hooks.SessionEnd, [
      { hooks: [olderHook()] },
      E('SessionEnd'),
    ]);
  });
});

describe('settings: removeHookEntries', () => {
  test('removing what was added leaves an empty object', () => {
    const edit = removeHookEntries(addHookEntries(null, H).text, H);

    assert.equal(edit.changed, true);
    assert.equal(edit.text, '{}\n');
    assert.deepEqual(edit.events, ['SessionStart', 'SessionEnd']);
  });

  test('foreign entries survive removal exactly as they were', () => {
    const added = addHookEntries(FOREIGN_INPUT, H);

    const edit = removeHookEntries(added.text, H);

    assert.deepEqual(parse(edit.text), parse(FOREIGN_INPUT));
    assert.deepEqual(Object.keys(parse(edit.text) as object), ['model', 'hooks']);
  });

  test('a group holding a foreign hook and ours keeps the foreign one', () => {
    const mixed = JSON.stringify({
      hooks: {
        SessionStart: [
          {
            matcher: '',
            hooks: [{ type: 'command', command: 'other' }, E('SessionStart').hooks[0]],
          },
        ],
      },
    });

    const edit = removeHookEntries(mixed, H);

    assert.equal(edit.changed, true);
    assert.deepEqual(edit.events, ['SessionStart']);
    assert.deepEqual(parse(edit.text), {
      hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'other' }] }] },
    });
  });

  test('when nothing is ours the text is returned unchanged', () => {
    const text =
      '{"model":"opus",  "hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"other"}]}]}}';

    const edit = removeHookEntries(text, H);

    assert.equal(edit.changed, false);
    assert.equal(edit.text, text);
    assert.deepEqual(edit.events, []);
  });

  test('an entry whose command merely contains the path is not ours and stays', () => {
    // Not what hookCommand writes: a different quote, no silencing, a longer file name.
    const text = JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: `"${H}" SessionStart` }] },
          { hooks: [{ type: 'command', command: `${hookCommand(H, 'SessionStart')} # mine` }] },
          { hooks: [{ type: 'command', command: `'${H}-notify.sh' SessionStart` }] },
        ],
      },
    });

    const edit = removeHookEntries(text, H);

    assert.equal(edit.changed, false);
    assert.equal(edit.text, text);
    assert.deepEqual(edit.events, []);
  });

  test("a user's own hooks that name the hook path survive, in any event, next to ours", () => {
    const notify = { type: 'command', command: `${H}-notify.sh` };
    const mention = { type: 'command', command: `echo see '${H}' >>/tmp/log` };
    const text = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [notify] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [mention] }],
        SessionStart: [{ hooks: [notify, E('SessionStart').hooks[0], mention] }],
        SessionEnd: [{ hooks: [mention] }, E('SessionEnd')],
      },
    });

    const edit = removeHookEntries(text, H);

    assert.equal(edit.changed, true);
    assert.deepEqual(edit.events, ['SessionStart', 'SessionEnd']);
    assert.deepEqual(parse(edit.text), {
      hooks: {
        Stop: [{ hooks: [notify] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [mention] }],
        SessionStart: [{ hooks: [notify, mention] }],
        SessionEnd: [{ hooks: [mention] }],
      },
    });
  });

  test('an entry written by an install with another hook path is left alone', () => {
    const older = hookEntry('/home/dev/old-checkout/skydeck-hook', 'SessionStart');
    const text = JSON.stringify({ hooks: { SessionStart: [older, E('SessionStart')] } });

    const edit = removeHookEntries(text, H);

    assert.deepEqual(parse(edit.text), { hooks: { SessionStart: [older] } });
  });

  test('a hook path with a quote in it cannot be ours: nothing is removed, nothing throws', () => {
    const text = JSON.stringify({ hooks: { Stop: [FOREIGN_GROUP] } });

    const edit = removeHookEntries(text, "/a'b/skydeck-hook");

    assert.equal(edit.changed, false);
    assert.equal(edit.text, text);
  });

  test('the older SessionStart form is removed, so is the current one, so are both together', () => {
    for (const groups of [
      [{ hooks: [olderHook()] }],
      [E('SessionStart')],
      [{ hooks: [olderHook()] }, E('SessionStart')],
    ]) {
      const text = JSON.stringify({
        model: 'opus',
        hooks: { SessionStart: [FOREIGN_GROUP, ...groups], SessionEnd: [E('SessionEnd')] },
      });

      const edit = removeHookEntries(text, H);

      assert.deepEqual(edit.events, ['SessionStart', 'SessionEnd'], JSON.stringify(groups));
      assert.deepEqual(edit.replaced, []);
      assert.deepEqual(parse(edit.text), {
        model: 'opus',
        hooks: { SessionStart: [FOREIGN_GROUP] },
      });
    }
  });

  test('install, doctor and uninstall agree on what is ours', () => {
    // The same command, in the event it names and in the other one, in the shapes people write;
    // the older SessionStart form, and neighbours of both forms by one character.
    const commands = [
      hookCommand(H, 'SessionStart'),
      hookCommand(H, 'SessionEnd'),
      OLDER,
      `'${H}' SessionStart  2>/dev/null || true`,
      `'${H}' SessionStart 2>/dev/null ||true`,
      `'${H}' SessionStart 2>/dev/null`,
      `'${H}' SessionStart >/dev/null || true`,
      `'${H}' SessionStart 2>/dev/null || true `,
      `'${H}' SessionStart  >/dev/null 2>&1 || true`,
      `'${H}' SessionStart >/dev/null 2>&1 ||true`,
      `'${H}' SessionStart >/dev/null 2>&1`,
      `${OLDER} `,
      `'${H}' SessionEnd 2>/dev/null || true`,
      `'${H}' SessionEnd >/dev/null 2>&1 || true `,
      `'${H}' SessionStart`,
      `"${H}" SessionStart >/dev/null 2>&1 || true`,
      `${hookCommand(H, 'SessionStart')} extra`,
      `${H}-notify.sh`,
      `echo '${H}' SessionStart`,
      ` ${hookCommand(H, 'SessionStart')}`,
    ];
    for (const event of HOOK_EVENTS) {
      for (const command of commands) {
        const text = JSON.stringify({
          hooks: { [event]: [{ hooks: [{ type: 'command', command }] }] },
        });

        const installed = !addHookEntries(text, H).events.includes(event);
        const reported = hookStatus(text, H)[event] !== 'missing';
        const removed = removeHookEntries(text, H).changed;
        const ours =
          command === hookCommand(H, event) || (event === 'SessionStart' && command === OLDER);

        assert.equal(reported, installed, `${event}: ${command}`);
        assert.equal(removed, installed, `${event}: ${command}`);
        assert.equal(installed, ours, `${event}: ${command}`);
      }
    }
  });

  test('other events that already were empty are not touched', () => {
    const text = JSON.stringify({
      hooks: { Stop: [], SessionStart: [E('SessionStart')] },
    });

    const edit = removeHookEntries(text, H);

    assert.deepEqual(parse(edit.text), { hooks: { Stop: [] } });
  });

  test('events come in the order of HOOK_EVENTS whatever the order in the file', () => {
    const reversed = JSON.stringify({
      hooks: { SessionEnd: [E('SessionEnd')], SessionStart: [E('SessionStart')] },
    });

    assert.deepEqual(removeHookEntries(reversed, H).events, ['SessionStart', 'SessionEnd']);
  });

  test('our command under an event it does not name is not ours either', () => {
    const text = JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: hookCommand(H, 'SessionEnd') }] }],
        PreToolUse: [FOREIGN_GROUP],
      },
    });

    const edit = removeHookEntries(text, H);

    assert.equal(edit.changed, false);
    assert.equal(edit.text, text);
  });

  test('a foreign group that was empty already is left alone', () => {
    const emptyGroup = { matcher: 'x', hooks: [] };
    const text = JSON.stringify({
      hooks: { SessionStart: [emptyGroup, E('SessionStart')], Stop: [emptyGroup] },
    });

    const edit = removeHookEntries(text, H);

    assert.deepEqual(edit.events, ['SessionStart']);
    assert.deepEqual(parse(edit.text), {
      hooks: { SessionStart: [emptyGroup], Stop: [emptyGroup] },
    });
  });

  test('an event whose value is not an array is left alone', () => {
    const text = JSON.stringify({ hooks: { Stop: 'x', SessionStart: [E('SessionStart')] } });

    const edit = removeHookEntries(text, H);

    assert.deepEqual(parse(edit.text), { hooks: { Stop: 'x' } });
  });

  test('an empty or blank hook path is refused instead of matching every hook', () => {
    const text = JSON.stringify({ hooks: { Stop: [FOREIGN_GROUP] } });

    assert.throws(() => removeHookEntries(text, ''), SkydeckError);
    assert.throws(() => removeHookEntries(text, '  '), SkydeckError);
  });

  test('settings that are not valid JSON throw a SkydeckError', () => {
    assert.throws(() => removeHookEntries('not json', H), SkydeckError);
    assert.throws(() => removeHookEntries('[]', H), SkydeckError);
    assert.throws(() => removeHookEntries('{"hooks":{"SessionEnd":"x"}}', H), SkydeckError);
  });
});

describe('settings: rewriteReport', () => {
  const in2 = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

  test("a file in skydeck's own formatting would come back as it is", () => {
    const text = in2({ model: 'opus', hooks: { Stop: [FOREIGN_GROUP] }, n: 1.5, big: 1e21 });

    assert.deepEqual(rewriteReport(text), { reformatted: false, lossyPaths: [] });
  });

  for (const [why, text] of [
    ['4-space indentation', JSON.stringify({ model: 'opus', hooks: {} }, null, 4) + '\n'],
    ['no newline at the end', '{\n  "model": "opus"\n}'],
    ['a compact file', '{"model":"opus"}'],
    ['a duplicate key, which collapses', '{\n  "a": 1,\n  "a": 2\n}\n'],
    ['1.50, which comes back as 1.5', '{\n  "price": 1.50\n}\n'],
    ['1E+5, which comes back as 100000', '{\n  "n": 1E+5\n}\n'],
  ] as const) {
    test(`${why}: the bytes would change, no number loses a digit`, () => {
      assert.deepEqual(rewriteReport(text), { reformatted: true, lossyPaths: [] });
    });
  }

  for (const [why, literal] of [
    ['an integer beyond the safe range', '12345678901234567890'],
    ['the first integer a double cannot hold', '9007199254740993'],
    ['a negative one', '-12345678901234567890'],
    ['a decimal with more digits than a double keeps', '0.1000000000000000055511151231257827'],
    ['a number too large for a double, which would be written as null', '1e999'],
  ] as const) {
    test(`${why}: the key is named`, () => {
      const report = rewriteReport(`{\n  "env": {\n    "id": ${literal}\n  }\n}\n`);

      assert.deepEqual(report, { reformatted: true, lossyPaths: ['env.id'] });
    });
  }

  test('an integer a double holds exactly is not lossy, whatever its size', () => {
    for (const literal of ['9007199254740992', '1000000000000000000000', '-0', '0.5e1']) {
      const report = rewriteReport(`{\n  "n": ${literal}\n}\n`);

      assert.deepEqual(report.lossyPaths, [], literal);
    }
  });

  test('a number is named by its path, each once, in file order', () => {
    const big = (n: number): string => `1234567890123456789${n}`;
    const text = `{"a":${big(0)},"b":{"a":${big(1)},"c":[1,{"d":${big(2)}},${big(3)}]},"e":[${big(4)}]}`;

    assert.deepEqual(rewriteReport(text).lossyPaths, ['a', 'b.a', 'b.c[1].d', 'b.c[2]', 'e[0]']);
  });

  test('an empty key is named "" and a key with a dot, a bracket or a quote is quoted', () => {
    const big = '12345678901234567890';
    const text = `{"":${big},"x":{"":${big},"a.b":${big},"c[0]":${big},"q\\"r":${big},"ok-1_$":${big}}}`;

    assert.deepEqual(rewriteReport(text).lossyPaths, [
      '""',
      'x.""',
      'x."a.b"',
      'x."c[0]"',
      'x."q\\"r"',
      'x.ok-1_$',
    ]);
  });

  test('text that is not a JSON object throws like the editing functions do', () => {
    assert.throws(() => rewriteReport('not json'), SkydeckError);
    assert.throws(() => rewriteReport('[]'), SkydeckError);
  });
});

describe('settings: hookStatus', () => {
  const NONE = { SessionStart: 'missing', SessionEnd: 'missing' };

  test('no file means neither event is installed', () => {
    assert.deepEqual(hookStatus(null, H), NONE);
  });

  test('after an add both are present', () => {
    assert.deepEqual(hookStatus(addHookEntries(null, H).text, H), {
      SessionStart: 'present',
      SessionEnd: 'present',
    });
  });

  test('foreign entries only mean neither is installed', () => {
    assert.deepEqual(hookStatus(FOREIGN_INPUT, H), NONE);
  });

  test('half installed is reported per event', () => {
    const half = JSON.stringify({ hooks: { SessionEnd: [E('SessionEnd')] } });

    assert.deepEqual(hookStatus(half, H), { SessionStart: 'missing', SessionEnd: 'present' });
  });

  test('an entry of the older form is told apart: older', () => {
    const older = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [olderHook()] }], SessionEnd: [E('SessionEnd')] },
    });

    assert.deepEqual(hookStatus(older, H), { SessionStart: 'older', SessionEnd: 'present' });
  });

  test('an older entry beside a current one: present', () => {
    const both = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [olderHook()] }, E('SessionStart')] },
    });

    assert.equal(hookStatus(both, H).SessionStart, 'present');
  });

  test('an entry for the other event does not count', () => {
    const swapped = JSON.stringify({
      hooks: { SessionStart: [E('SessionEnd')], SessionEnd: [{ hooks: [olderHook()] }] },
    });

    assert.deepEqual(hookStatus(swapped, H), NONE);
  });

  test('unreadable or oddly shaped settings mean nothing is installed', () => {
    for (const text of ['bad', '[]', '{"hooks":[]}', '{"hooks":{"SessionStart":{}}}']) {
      assert.deepEqual(hookStatus(text, H), NONE, text);
    }
  });
});

describe('settings: cleanupPeriodDays', () => {
  test('is 30 without a file', () => {
    assert.equal(cleanupPeriodDays(null), 30);
  });

  test('reads a positive number', () => {
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":14}'), 14);
  });

  test('falls back to 30 for zero, a negative number, a string or garbage', () => {
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":0}'), 30);
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":-3}'), 30);
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":7.5}'), 30);
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":1e400}'), 30);
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":1e21}'), 30);
    assert.equal(cleanupPeriodDays('{"cleanupPeriodDays":"9"}'), 30);
    assert.equal(cleanupPeriodDays('bad'), 30);
    assert.equal(cleanupPeriodDays('[]'), 30);
    assert.equal(cleanupPeriodDays('null'), 30);
    assert.equal(cleanupPeriodDays('{}'), 30);
  });
});

describe('settings: hookEntryLine, the one line install shows of an entry', () => {
  const COMMAND = hookCommand('/data/skydeck-hook', 'SessionStart');
  const hook = (fields: Record<string, unknown> = {}) => ({
    type: 'command',
    command: COMMAND,
    timeout: 5,
    ...fields,
  });

  test('the entry install writes: its command and timeout, as they are in the file', () => {
    assert.deepEqual(hookEntryLine(hookEntry('/data/skydeck-hook', 'SessionStart')), {
      command: COMMAND,
      timeout: 5,
    });
  });

  const { timeout: _left, ...noTimeout } = hook();
  for (const [why, entry] of [
    ['an extra key on the entry', { hooks: [hook()], matcher: '*' }],
    ['an extra key on the hook', { hooks: [hook({ async: true })] }],
    ['two hooks', { hooks: [hook(), hook()] }],
    ['no hook', { hooks: [] }],
    ['hooks that are not an array', { hooks: hook() }],
    ['a type that is not command', { hooks: [hook({ type: 'prompt' })] }],
    ['no timeout', { hooks: [noTimeout] }],
    ['a timeout that is not finite', { hooks: [hook({ timeout: Infinity })] }],
    ['a timeout that is not a number', { hooks: [hook({ timeout: '5' })] }],
    ['a command with a space at its start', { hooks: [hook({ command: ` ${COMMAND}` })] }],
    ['a command with a space at its end', { hooks: [hook({ command: `${COMMAND} ` })] }],
    ['an empty command', { hooks: [hook({ command: '' })] }],
    ['a command with a control character', { hooks: [hook({ command: `a\u009bb` })] }],
    ['a command with a line break', { hooks: [hook({ command: 'a\nb' })] }],
    ['a command that is not a string', { hooks: [hook({ command: 7 })] }],
    ['not an object', [hook()]],
    ['null', null],
  ] as const) {
    test(`${why}: null, so the entry is shown as JSON`, () => {
      assert.equal(hookEntryLine(entry), null);
    });
  }
});

describe('settings: hookLine, the one line install shows of a hook it replaces', () => {
  test('a hook as install writes it: its command and timeout', () => {
    assert.deepEqual(hookLine(olderHook({ timeout: 12 })), { command: OLDER, timeout: 12 });
  });

  for (const [why, hook] of [
    ['an extra key', olderHook({ async: true })],
    ['no timeout', { type: 'command', command: OLDER }],
    ['a type that is not command', olderHook({ type: 'prompt' })],
    ['a command with a control character', olderHook({ command: `${OLDER}\u009b` })],
    ['an entry rather than a hook', { hooks: [olderHook()] }],
    ['null', null],
  ] as const) {
    test(`${why}: null`, () => {
      assert.equal(hookLine(hook), null);
    });
  }
});

// docs/plans/mac-port.md is followed literally by an AI agent on a person's Mac. Its part 4.2 holds
// one block of shell that starts Claude Code once, scripted, with a throwaway hook. This file runs
// that block, as the plan prints it, in the suite's sandbox with a stand-in `claude` (never the real
// one) and checks what the plan promises the person: the run's flags (with and without a
// `--max-turns` in `claude --help`), that `CLAUDECODE` reaches claude as it is (Claude Code's guard
// against a session inside a session looks at it) while the outer session's other three markers do
// not, that the hook's files hold only names, yes/no answers, words from fixed
// lists and one masked start time (no value, no free text), that nothing is written outside the
// plan's scratch folder at the clone's root (never under .git, a protected path), and that a
// second run refuses.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { sandbox } from './helpers/sandbox.ts';

const PLAN = readFileSync(join(import.meta.dirname, '..', 'docs', 'plans', 'mac-port.md'), 'utf8');

/** The plan's fact-run block: the first `sh` block after the sentence that introduces it. */
function factRunBlock(): string {
  // The sentence may break over lines anywhere.
  const intro = PLAN.search(
    /make\s+the\s+folder,\s+the\s+hook,\s+the\s+settings\s+file\s+and\s+the\s+run\s+script/,
  );
  assert.notEqual(intro, -1, 'the plan no longer introduces its fact-run block');
  const start = PLAN.indexOf('```sh\n', intro);
  const end = PLAN.indexOf('\n```', start + 6);
  assert.ok(start !== -1 && end !== -1, 'no sh block after the introduction');
  return PLAN.slice(start + 6, end) + '\n';
}

// Made-up personal values; none of them may reach the hook's files.
const USER = 'jqdoe-private';
const OUTER_SESSION = '0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e';
const INNER_SESSION = '5f0c2b1e-8d4a-4c3b-9a7e-1f2d3c4b5a69';
const SECRETS = [USER, 'jqdoe', 'acme', 'payroll', 'tok-', OUTER_SESSION, INNER_SESSION, '4242'];

/** The forms every line of the hook's files may take. */
const FORMS = [
  /^event: (SessionStart|SessionEnd)$/,
  /^(CLAUDE\* variable names|input field names):$/,
  /^ {2}[A-Za-z_][A-Za-z0-9_]*$/,
  /^(CLAUDE_CODE_SESSION_ID equals session_id|PATH holds \/usr\/sbin|PATH holds \/bin|CLAUDE_PID is a number): (yes|no)$/,
  /^CLAUDE_CODE_ENTRYPOINT: (cli|sdk-cli|sdk-ts|sdk-py|claude-vscode|claude-desktop|\(other\)|\(not set\))$/,
  /^command name of CLAUDE_PID: (claude|node|\(other\))$/,
  /^the hook's parent: (sh|bash|zsh|dash|\(other\))$/,
  /^ps lstart of CLAUDE_PID, masked: \[[a9 :]*\]$/,
];

function standIn(dir: string, name: string, body: string): void {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

/** Every path under `root` with its kind and size. */
function tree(root: string): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stats = lstatSync(path);
      found.set(path, `${stats.isDirectory() ? 'd' : 'f'} ${stats.isDirectory() ? 0 : stats.size}`);
      if (stats.isDirectory()) walk(path);
    }
  };
  walk(root);
  return found;
}

function setUp(
  t: TestContext,
  options: { maxTurns?: boolean; claude?: boolean; badInput?: boolean } = {},
) {
  const s = sandbox(t);
  s.link('sh', 'cat', 'mkdir', 'awk', 'sort', 'perl', 'sed', 'ps', 'env', 'dirname', 'grep');
  const home = join(s.root, 'Users', USER);
  const clone = join(home, 'skydeck');
  const marks = join(s.root, 'marks');
  mkdirSync(join(clone, '.git'), { recursive: true });
  writeFileSync(join(clone, '.git', 'HEAD'), 'ref: refs/heads/mac-m1\n');
  mkdirSync(marks);
  // `git rev-parse --show-toplevel` as git answers it in the clone.
  standIn(
    s.bin,
    'git',
    `if [ "$1 $2" = "rev-parse --show-toplevel" ]; then echo '${clone}'; else exit 1; fi`,
  );
  // A stand-in `claude`: `--help` lists its flags (`--max-turns` only when asked to); a run records
  // its arguments and which outer markers reached it, then runs the hooks of its --settings file as
  // Claude Code would, with personal values in their input.
  const help = [
    '-p, --print',
    '--settings <file-or-json>',
    '--tools <tools...>',
    '--disallowedTools <tools...>',
    '--strict-mcp-config',
    '--mcp-config <configs...>',
    ...(options.maxTurns === false ? [] : ['--max-turns <turns>']),
    '--max-budget-usd <amount>',
    '--no-session-persistence',
    '--model <model>',
  ];
  if (options.claude !== false)
    standIn(
      s.bin,
      'claude',
      [
        `if [ "$1" = --help ]; then printf '  %s\\n' ${help.map((h) => `'${h}'`).join(' ')}; exit 0; fi`,
        `printf '%s\\n' "$@" > '${join(marks, 'args')}'`,
        `for v in CLAUDECODE CLAUDE_PID CLAUDE_CODE_SESSION_ID CLAUDE_CODE_ENTRYPOINT; do`,
        `  eval "set_=\\\${$v+set}"; echo "$v $set_" >> '${join(marks, 'inherited')}'`,
        'done',
        'settings=',
        'for a in "$@"; do if [ "$prev" = --settings ]; then settings=$a; fi; prev=$a; done',
        'for ev in SessionStart SessionEnd; do',
        `  cmd=$(perl -MJSON::PP -e 'local $/; my $j = decode_json(<STDIN>); print $j->{hooks}{$ARGV[0]}[0]{hooks}[0]{command}' "$ev" < "$settings")`,
        options.badInput === true
          ? `  printf 'not json from ${USER} %s' "$ev" |`
          : `  printf '{"session_id":"${INNER_SESSION}","transcript_path":"/Users/${USER}/.claude/projects/acme/${INNER_SESSION}.jsonl","cwd":"/Users/${USER}/acme-payroll","hook_event_name":"%s","source":"startup"}' "$ev" |`,
        `    CLAUDE_PID=$$ CLAUDE_CODE_SESSION_ID=${INNER_SESSION} CLAUDE_CODE_ENTRYPOINT=sdk-cli sh -c "$cmd"`,
        'done',
        'echo ok',
      ].join('\n'),
    );
  const env = s.env({
    HOME: home,
    CLAUDE_CONFIG_DIR: undefined,
    CLAUDECODE: '1',
    CLAUDE_PID: '4242',
    CLAUDE_CODE_SESSION_ID: OUTER_SESSION,
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_OAUTH_TOKEN: `tok-${USER}`,
  });
  return { s, clone, marks, env };
}

function runBlock(clone: string, env: Record<string, string>) {
  return spawnSync('/bin/sh', ['-c', factRunBlock()], {
    cwd: clone,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe("the plan's scripted Claude Code run (part 4.2), with a stand-in claude", () => {
  test('starts claude once with the plan’s flags, CLAUDECODE as it is and none of the other outer markers', (t) => {
    const { clone, marks, env } = setUp(t);
    const ran = runBlock(clone, env);
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /^claude ended with 0$/m);
    const args = readFileSync(join(marks, 'args'), 'utf8').split('\n');
    const facts = join(clone, '.mac-port-scratch', 'facts');
    assert.deepEqual(args.slice(0, 3), ['-p', 'Reply with the single word ok.', '--settings']);
    assert.equal(args[3], join(facts, 'settings.json'));
    for (const [flag, value] of [
      ['--tools', ''],
      ['--disallowedTools', 'mcp__*'],
      ['--mcp-config', '{"mcpServers":{}}'],
      ['--max-turns', '1'],
      ['--max-budget-usd', '0.05'],
      ['--model', 'haiku'],
    ]) {
      const at = args.indexOf(flag as string);
      assert.ok(at !== -1, `${flag} is missing`);
      assert.equal(args[at + 1], value, `${flag} has another value`);
    }
    assert.ok(args.includes('--strict-mcp-config'));
    assert.ok(args.includes('--no-session-persistence'));
    for (const banned of ['--restricted', '--bare']) {
      assert.equal(args.includes(banned), false, `${banned} is used`);
    }
    assert.equal(
      readFileSync(join(marks, 'inherited'), 'utf8'),
      'CLAUDECODE set\nCLAUDE_PID \nCLAUDE_CODE_SESSION_ID \nCLAUDE_CODE_ENTRYPOINT \n',
      'CLAUDECODE did not reach claude, or another outer marker did',
    );
    assert.match(readFileSync(join(facts, 'pid.txt'), 'utf8'), /^[0-9]+\n$/);
  });

  test('where claude --help does not list --max-turns, the run goes without it', (t) => {
    const { clone, marks, env } = setUp(t, { maxTurns: false });
    const ran = runBlock(clone, env);
    assert.equal(ran.status, 0, ran.stderr);
    const args = readFileSync(join(marks, 'args'), 'utf8').split('\n');
    assert.equal(args.includes('--max-turns'), false);
    assert.ok(args.includes('--no-session-persistence'));
    assert.equal(args[args.indexOf('--max-budget-usd') + 1], '0.05');
  });

  test('a claude that cannot be started ends the run with 127', (t) => {
    const { clone, env } = setUp(t, { claude: false });
    const ran = runBlock(clone, env);
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /^claude ended with 127$/m);
  });

  test('the hook’s files hold only names, yes/no, words from fixed lists and a masked start; nothing is written elsewhere', (t) => {
    const { s, clone, env } = setUp(t);
    const before = tree(s.root);
    const ran = runBlock(clone, env);
    assert.equal(ran.status, 0, ran.stderr);
    const facts = join(clone, '.mac-port-scratch', 'facts');
    const after = tree(s.root);
    for (const path of after.keys()) {
      if (!before.has(path)) {
        assert.ok(
          path.startsWith(join(clone, '.mac-port-scratch')) ||
            path.startsWith(join(s.root, 'marks')),
          `the block wrote ${path}`,
        );
      }
    }
    for (const event of ['SessionStart', 'SessionEnd']) {
      const text = readFileSync(join(facts, `${event}.txt`), 'utf8');
      for (const line of text.replace(/\n$/, '').split('\n')) {
        assert.ok(
          FORMS.some((form) => form.test(line)),
          `${event}.txt holds a line of no allowed form: ${JSON.stringify(line)}`,
        );
      }
      for (const secret of SECRETS) {
        assert.equal(
          text.toLowerCase().includes(secret.toLowerCase()),
          false,
          `"${secret}" in ${event}.txt`,
        );
      }
      assert.match(text, /^event: /m);
      assert.match(text, /^ {2}CLAUDE_PID$/m);
      assert.match(text, /^ {2}CLAUDE_CODE_OAUTH_TOKEN$/m);
      assert.match(text, /^ {2}CLAUDECODE$/m);
      assert.match(text, /^ {2}session_id$/m);
      assert.match(text, /^CLAUDE_CODE_SESSION_ID equals session_id: yes$/m);
      assert.match(text, /^CLAUDE_CODE_ENTRYPOINT: sdk-cli$/m);
      assert.match(text, /^CLAUDE_PID is a number: yes$/m);
    }
  });

  test('the scratch folder the plan writes into is one the repository’s .gitignore names', () => {
    const ignore = readFileSync(join(import.meta.dirname, '..', '.gitignore'), 'utf8').split('\n');
    assert.ok(
      ignore.includes('/.mac-port-scratch/'),
      '.gitignore does not name /.mac-port-scratch/',
    );
    assert.match(PLAN, /`\.mac-port-scratch\/`/);
  });

  test('what a program of the hook prints on stderr never reaches its files', (t) => {
    // An input that is no JSON makes perl complain; the hook drops that text.
    const { clone, env } = setUp(t, { badInput: true });
    assert.equal(runBlock(clone, env).status, 0);
    const facts = join(clone, '.mac-port-scratch', 'facts');
    for (const event of ['SessionStart', 'SessionEnd']) {
      const text = readFileSync(join(facts, `${event}.txt`), 'utf8');
      for (const line of text.replace(/\n$/, '').split('\n')) {
        assert.ok(
          FORMS.some((form) => form.test(line)),
          `${event}.txt holds a line of no allowed form: ${JSON.stringify(line)}`,
        );
      }
      assert.equal(text.includes('jqdoe'), false);
    }
  });

  test('a second run refuses while the first one’s folder is there', (t) => {
    const { clone, marks, env } = setUp(t);
    assert.equal(runBlock(clone, env).status, 0);
    const again = runBlock(clone, env);
    assert.equal(again.status, 1);
    assert.match(again.stdout, /\.mac-port-scratch\/facts is there already: stop$/m);
    assert.equal(existsSync(join(marks, 'args')), true);
  });
});

// The plan is followed literally, so what it names must be there: the files and folders of the
// repository, the scripts of package.json its commands run, the lines of the probe it quotes, and
// the repository's rules it repeats (notes in docs/news/, never a bare `node --test`, a status file
// that is never committed).
describe('the plan against the repository it was checked with', () => {
  const ROOT = join(import.meta.dirname, '..');
  const SCRIPTS = (
    JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts;
  const SETUP = '--test-global-setup=test/helpers/clock-watch.ts';
  const FENCED = /^ *```[a-z]*\n([\s\S]*?)\n *```$/gm;
  /** The commands of the plan's fenced blocks, one each (a line that ends in `\` goes on). */
  const BLOCK_LINES = [...PLAN.matchAll(FENCED)].flatMap((match) =>
    (match[1] ?? '').replace(/\\\n\s*/g, ' ').split('\n'),
  );
  /** The plan without its fenced blocks. */
  const FACTS = /^### Facts found on a Mac\n[\s\S]*?(?=^## )/m;
  /**
   * The plan without its fenced blocks and without the section "Facts found on a Mac": that one
   * its reader fills in on the Mac, in words of their own, and nothing here holds them to it.
   */
  const PROSE = PLAN.replace(FENCED, '').replace(FACTS, '');
  /** The plan's code spans, a line break inside one read as a space. */
  const SPANS = [...PROSE.matchAll(/`([^`]+)`/g)].map((match) =>
    (match[1] ?? '').replace(/\s+/g, ' '),
  );
  const REPO_PATH = /^(?:src|bin|web|test|test-page|docs|scripts|\.github)\/[\w./-]*$/;

  /** The plan's part `n`: from its `## n.` heading to the next heading of that level. */
  function part(n: number): string {
    const start = PLAN.search(new RegExp(`^## ${n}\\. `, 'm'));
    assert.notEqual(start, -1, `the plan has no part ${n}`);
    const end = PLAN.indexOf('\n## ', start + 1);
    return PLAN.slice(start, end === -1 ? undefined : end);
  }

  /** The npm commands a text runs: `ci`, `test`, or `run <script>`. */
  function npmCommands(text: string): string[] {
    return [...text.matchAll(/\bnpm (ci|test|run [a-z:-]+)\b/g)].map((match) => match[1] ?? '');
  }

  test('every file and folder the plan names is there, but the one it tells its reader to add', () => {
    // A path in a code span of its own, and a path that is a word of a command in a block.
    const named = new Set([
      ...SPANS.filter((span) => REPO_PATH.test(span)),
      ...BLOCK_LINES.flatMap((line) => line.split(/[\s"']+/)).filter((word) =>
        REPO_PATH.test(word),
      ),
    ]);
    assert.ok(named.size >= 60, `only ${named.size} paths found in the plan`);
    assert.ok(named.has('test/update/version-fetch.test.ts'), 'no path was read from a block');
    // What the plan tells its reader to make: there or not, both are right (its first task adds it).
    const added = new Set(['test/helpers/mac.ts']);
    for (const path of named) {
      if (!added.has(path)) {
        assert.ok(existsSync(join(ROOT, path)), `the plan names ${path}, which is not there`);
      }
    }
  });

  test('says at which commit its names were checked', () => {
    assert.match(PLAN, /checked against the code of `main` at commit\s+[0-9a-f]{7}\./);
  });

  test('part 8 runs only commands that package.json has, the two suites among them', () => {
    const start = part(8).indexOf('```sh\n');
    const block = part(8).slice(start, part(8).indexOf('\n```', start));
    const commands = npmCommands(block);
    for (const wanted of ['ci', 'test', 'run format:check', 'run typecheck', 'run test:page']) {
      assert.ok(commands.includes(wanted), `part 8 no longer runs npm ${wanted}`);
    }
    for (const command of npmCommands(PLAN)) {
      const script = command === 'ci' ? null : command.replace(/^run /, '');
      if (script !== null) {
        assert.ok(script in SCRIPTS, `the plan runs npm ${command}: no such script`);
      }
    }
  });

  test('every `node --test` it shows names the global setup and test files, never a folder or a helper; bare only where it forbids it', () => {
    assert.ok(existsSync(join(ROOT, 'test', 'helpers', 'clock-watch.ts')));
    for (const script of ['test', 'test:page']) {
      assert.ok(SCRIPTS[script]?.includes(`node --test ${SETUP} `), `package.json: ${script}`);
    }
    const uses = [...SPANS, ...BLOCK_LINES]
      .filter((text) => text.includes('node --test'))
      .map((text) => text.slice(text.indexOf('node --test') + 'node --test'.length).trim());
    const given = uses.filter((use) => use !== '');
    assert.ok(given.length >= 3, `only ${given.length} uses of node --test found`);
    for (const use of given) {
      const [first, ...rest] = use.split(/\s+/);
      assert.equal(first, SETUP, `without the global setup first: node --test ${use}`);
      const files = rest.filter((word) => !word.startsWith('--'));
      assert.ok(files.length > 0, `no file named: node --test ${use}`);
      for (const word of files) {
        // The plan's own placeholders for "some files".
        if (['<file>', '[<file>', '…]'].includes(word)) continue;
        const file = word.replace(/^"(.*)"$/, '$1');
        assert.match(
          file,
          /^(test|test-page)\/[\w<>*./-]*\.test\.ts$/,
          `not a test file or a glob of test files: node --test ${use}`,
        );
        if (!/[<*]/.test(file)) {
          assert.ok(existsSync(join(ROOT, file)), `the plan runs ${file}, which is not there`);
        }
      }
    }
    // The bare words: only right after "Never", in the sentence that forbids them.
    const bare = [...PROSE.matchAll(/(\S+)\s+`node --test`/g)].map((match) => match[1]);
    assert.equal(uses.filter((use) => use === '').length, bare.length);
    assert.deepEqual(bare, ['Never']);
    assert.match(PLAN, /Never `node --test` with no file/);
    assert.match(PLAN, /[Nn]ever with a folder/);
  });

  test('asks for a note in docs/news/ and names what holds its format', () => {
    assert.match(PLAN, /ONE note in `docs\/news\/`/);
    assert.ok(existsSync(join(ROOT, 'docs', 'news', 'README.md')));
    assert.ok(existsSync(join(ROOT, 'test', 'news.test.ts')));
    assert.match(PLAN, /`test\/news\.test\.ts`/);
    // Each stage's own document task asks for it too.
    assert.ok((part(5).match(/note in `docs\/news\/`/g) ?? []).length >= 4);
  });

  test('keeps its status file in the scratch folder git ignores, never in a tracked place, and never tells its reader to commit it', () => {
    assert.match(PLAN, /`\.mac-port-scratch\/status\.md`/);
    assert.equal(PLAN.includes('mac-port-status.md'), false);
    // Named by its file only in that one place, and looked for there at a resume.
    assert.equal(
      (PLAN.match(/status\.md/g) ?? []).length,
      (PLAN.match(/\.mac-port-scratch\/status\.md/g) ?? []).length,
    );
    assert.match(PLAN, /run `ls \.mac-port-scratch\/status\.md\s+\.git\/refs\/heads`/);
    const flat = PLAN.replace(/\s+/g, ' ');
    assert.doesNotMatch(flat, /status file[^.]*\bcommit it\b/);
    assert.doesNotMatch(flat, /\bcommit(s|ted|ting)? (the|its|your) status file\b/i);
    // `git add -f` would put an ignored scratch file into a commit: named once, to forbid it.
    const forcing = /git add\b.*\s(-f|--force)\b/;
    const forbidden = [...PROSE.matchAll(/(\S+)\s+`git add\s+(?:-f|--force)\b[^`]*`/g)].map(
      (match) => (match[1] ?? '').replace(/^\W+/, '').toLowerCase(),
    );
    assert.deepEqual(forbidden, ['never']);
    assert.equal(SPANS.filter((span) => forcing.test(span)).length, 1);
    assert.equal(BLOCK_LINES.filter((line) => forcing.test(line)).length, 0);
  });

  test('the section its reader fills in is there, asks for plain words, and is the one part this file does not read', () => {
    const facts = FACTS.exec(PLAN)?.[0];
    assert.ok(facts !== undefined, 'the plan has no section "Facts found on a Mac" before part 5');
    assert.match(facts, /in\s+plain\s+words/);
    assert.match(facts, /nothing\s+between\s+backticks/);
    assert.ok(PROSE.includes('### 4.3 '), 'more than that section was left out');
    assert.equal(PROSE.includes('### Facts found on a Mac'), false);
  });

  test('every line of the probe it quotes is a line scripts/mac-probe.sh prints, of the version it names', () => {
    const script = readFileSync(join(ROOT, 'scripts', 'mac-probe.sh'), 'utf8');
    const version = /^PROBE_VERSION=(\d+)$/m.exec(script)?.[1];
    assert.ok(version !== undefined, 'the script no longer names its version');
    assert.ok(script.includes("printf '=== skydeck mac probe %s ===\\n'"));
    assert.ok(
      SPANS.includes(`=== skydeck mac probe ${version} ===`),
      `the plan does not tell its reader to look for version ${version}`,
    );
    // The terminal's variables: the plan's names are the script's list, in any order.
    const list = /n = split\("(TERM_SESSION_ID[^"]*)", known, " "\)/.exec(script)?.[1]?.split(' ');
    assert.ok(list !== undefined, "the script's list of a terminal's variables was not found");
    const terminal = [
      'TERM_SESSION_ID',
      'ITERM_PROFILE',
      '__CFBundleIdentifier',
      'LaunchInstanceID',
      'COLORFGBG',
      'LC_TERMINAL',
      'LC_TERMINAL_VERSION',
    ];
    assert.deepEqual([...list].sort(), [...terminal].sort());
    for (const name of terminal) assert.ok(SPANS.includes(name), `the plan does not name ${name}`);
    // Two that are the login's, not a terminal's: asked by neither, named by neither.
    for (const name of ['XPC_SERVICE_NAME', 'SECURITYSESSIONID']) {
      assert.equal(PLAN.includes(name), false, `the plan names ${name} again`);
      assert.equal(script.includes(name), false, `the script asks for ${name} again`);
    }
    // A line quoted with its answer (`this is a Mac: yes`): the script says that label with that
    // answer, or with a variable for it; a browser's line comes from the script's list of
    // browsers, a terminal variable's from the list above.
    const quoted = SPANS.map((span) => /^(.+): (yes|no|found|in \/Applications)$/.exec(span))
      .filter((match) => match !== null)
      .map((match) => [match[1] ?? '', match[2] ?? ''] as const)
      .filter(([label]) => !label.startsWith('<'));
    assert.ok(quoted.length >= 5, `only ${quoted.length} quoted lines found`);
    for (const [label, answer] of quoted) {
      if (label === 'here' || label.endsWith(' here')) {
        // `here: yes` alone stands for any of them.
        const name = label.slice(0, -'here'.length).trim();
        assert.ok(name === '' || list.includes(name), `no such line: ${label}`);
        assert.ok(script.includes('" here: "'));
      } else {
        assert.ok(
          script.includes(`say "${label}" "${answer}`) ||
            script.includes(`say "${label}" "$`) ||
            (script.includes(`for app in "${label}" `) &&
              script.includes(`say "$app" "${answer}"`)),
          `the script prints no line "${label}: ${answer}"`,
        );
      }
    }
    // Lines and answers the plan names without that form: each as the plan says it, and as the
    // script holds it.
    for (const [said, held] of [
      [
        "the account's login shell, as node reads it",
        "the account's login shell, as node reads it",
      ],
      ['no env there', '"no env there"'],
      ['procStart equals ps lstart', 'procStart equals ps lstart: '],
      ['ps cost', "printf 'ps cost: '"],
      ['ps snapshot cost', "printf 'ps snapshot cost: '"],
      ['perl CLOCK_MONOTONIC', 'say "perl CLOCK_MONOTONIC"'],
      ['node os.uptime()', 'node_clock "os.uptime()"'],
      ['node process.hrtime', 'node_clock "process.hrtime"'],
      ["is perl's CLOCK_MONOTONIC (within 2 s)", "is perl's CLOCK_MONOTONIC (within 2 s)"],
      ["node's clocks: not read: no node", 'say "node\'s clocks" "not read: no node"'],
      ['not available', '"not available"'],
      ['no number in its answer', '"no number in its answer"'],
      ['date +%s%N: [9999999999A]', 'masked "date +%s%N"'],
    ] as const) {
      assert.ok(SPANS.includes(said), `the plan no longer quotes \`${said}\``);
      assert.ok(script.includes(held), `the script no longer holds ${held}`);
    }
  });
});

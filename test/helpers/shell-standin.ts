/**
 * The tests' stand-in for the account's login shell (design-step-2.md 7.10, 17.1): what both test
 * platforms set as `loginShell`, so that no test ever starts a real shell with a real profile.
 * The kernel runs it as `/bin/sh <script>`: not a login shell and not interactive, so `sh` reads
 * no profile, and `HOME` is the sandbox's. Its second form, `loginShellStandin`, stands for the
 * fresh login shell `skydeck doctor` starts inside the window (issue #235): a script named `bash`,
 * `zsh` or `fish` that records each start and runs the command it is given.
 */
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FIRST_RUN, firstRun, IS_MAC } from './mac.ts';
import type { Sandbox } from './sandbox.ts';

/** What the stand-in prints before it reads each line. */
export const SHELL_PROMPT = 'shell-standin> ';

/** The programs the stand-in and the tests' commands typed into it need on the sandbox's PATH. */
const PROGRAMS = ['sh', 'sleep', 'stty'];

const SCRIPT = `#!/bin/sh
# The tests' stand-in for a login shell: sh runs it as a script, so no profile is read.
printf '${SHELL_PROMPT}'
while IFS= read -r line; do
  eval "$line"
  printf '${SHELL_PROMPT}'
done
`;

/**
 * Writes `<s.bin>/shell-standin` (mode 755), links `sh`, `sleep` and `stty` into the sandbox's
 * bin when they are not there, and returns the script's path. Calling it again rewrites it.
 */
export function shellStandin(s: Sandbox): string {
  const script = join(s.bin, 'shell-standin');
  writeFileSync(script, SCRIPT);
  chmodSync(script, 0o755);
  s.link(...PROGRAMS.filter((program) => !present(join(s.bin, program))));
  return script;
}

/** Whether anything, a dangling link included, is at `path`. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** What the fresh shell's stand-in recorded of one start. */
export interface LoginShellStart {
  /** Its arguments, after the program's name. */
  args: string[];
  /** What its descriptors 0 and 2 were (`/dev/null`, `pipe:[…]`). */
  stdin: string;
  stderr: string;
  /** The folder it was started in. */
  cwd: string;
  /** Its environment as it was started (`/proc/<pid>/environ`). */
  env: Record<string, string>;
  /** Whether it led its own session (setsid). */
  sessionLeader: boolean;
}

export interface LoginShellStandin {
  /** The script's path: `<s.root>/login-shells/<name>`. */
  path: string;
  /** Every start so far, in order. */
  starts(): LoginShellStart[];
}

const RECORD = `cat /proc/$$/environ > "$run.env"
cat /proc/$$/stat > "$run.stat"
readlink /proc/$$/fd/0 > "$run.fd0"
readlink /proc/$$/fd/2 > "$run.fd2"
readlink /proc/$$/cwd > "$run.cwd"
`;

/**
 * On a Mac: the environment through env (it holds what sh itself sets too), the folder, and a stat
 * line of the fields `starts` reads (a session's leader leads its process group); what the input
 * and stderr are stays empty.
 */
const RECORD_ON_MAC = `/usr/bin/env -0 > "$run.env"
printf '%s (sh) ? 0 0 %s\\n' $$ "$(/bin/ps -o pgid= -p $$ | tr -d ' ')" > "$run.stat"
: > "$run.fd0"
: > "$run.fd2"
pwd -P > "$run.cwd"
`;

/**
 * Issue #235: writes `<s.root>/login-shells/<name>` (mode 755), a `#!/bin/sh` script, so no
 * profile is read. Each start records itself (its arguments, the targets of descriptors 0 and 2,
 * its folder, its environment, whether it leads its session) under `<name>.runs/`, exits 64 unless
 * its arguments are `-i -l -c <one word>`, then runs `before`, `eval "$4"`, `after`. It runs the
 * programs it names by the PATH it is given (the fresh shell's base: the system's directories).
 */
export function loginShellStandin(
  s: Sandbox,
  name: 'bash' | 'zsh' | 'fish',
  script: { before?: string; after?: string } = {},
): LoginShellStandin {
  const dir = join(s.root, 'login-shells');
  const runs = join(dir, `${name}.runs`);
  mkdirSync(runs, { recursive: true });
  const path = join(dir, name);
  writeFileSync(
    path,
    `#!/bin/sh
${FIRST_RUN}# The tests' stand-in for a fresh login shell: sh runs it as a script, so no profile is read.
i=1
while [ -e '${runs}/'$i.args ]; do i=$((i + 1)); done
run='${runs}/'$i
${IS_MAC ? RECORD_ON_MAC : RECORD}printf '%s\\0' "$@" > "$run.args"
[ "$#" -eq 4 ] && [ "$1" = -i ] && [ "$2" = -l ] && [ "$3" = -c ] || exit 64
${script.before ?? ''}
eval "$4"
${script.after ?? ''}
`,
  );
  chmodSync(path, 0o755);
  firstRun(path);
  return {
    path,
    starts() {
      const numbers = readdirSync(runs)
        .filter((file) => file.endsWith('.args'))
        .map((file) => Number(file.slice(0, -'.args'.length)))
        .sort((a, b) => a - b);
      return numbers.map((n) => {
        const read = (suffix: string): string => readFileSync(join(runs, `${n}${suffix}`), 'utf8');
        const fields = (text: string): string[] => text.split('\0').slice(0, -1);
        const stat = read('.stat');
        const [pid] = stat.split(' ');
        const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return {
          args: fields(read('.args')),
          stdin: read('.fd0').trim(),
          stderr: read('.fd2').trim(),
          cwd: read('.cwd').trim(),
          env: Object.fromEntries(
            fields(read('.env')).map((field) => {
              const at = field.indexOf('=');
              return [field.slice(0, at), field.slice(at + 1)];
            }),
          ),
          sessionLeader: after[3] === pid,
        };
      });
    },
  };
}

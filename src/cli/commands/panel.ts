// `skydeck panel add <owner/repo> [--name <name>] | panel update <name> | panel remove <name>`
// (design 7.5): panels of the window from GitHub. A panel is turned on in the window only.
import { UsageError } from '../../platform/errors.ts';
import { addPanel, removePanel, repositoryOf, updatePanel } from '../../panels/add.ts';
import type { Fetched, PanelsPlace } from '../../panels/add.ts';
import { PANEL_NAME } from '../../panels/folder.ts';
import type { Origin } from '../../panels/record.ts';
import { sanitize } from '../../text/sanitize.ts';
import { shellJoin } from '../../text/shell.ts';
import { visible } from '../../window/panels.ts';
import { parseCommandArgs } from '../args.ts';
import type { ArgSpec } from '../args.ts';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import { withDeck } from '../deck.ts';
import { EXIT } from '../exit.ts';

const SPEC: ArgSpec = {
  usage: `skydeck panel add <owner/repo> [--name <name>] | panel update <name> | panel remove <name>

Panels are small pages beside the terminal in the window; docs/panels.md says how to make one.

  panel add <owner/repo>   fetch a panel from GitHub with git, turned off; --name gives it
                           another name than the repository's
  panel update <name>      fetch it again; when it changed it is off until you turn it on again
  panel remove <name>      take a panel away, also one of your own

A panel's program runs with your rights: turn on only what you trust, in the window, under Panels.
What an update replaces and what you remove stays in the panels folder, in .previous/<name>, until
the next one of that name.
`,
  flags: { name: { type: 'string' } },
  min: 1,
  max: 2,
};

const NAME_RULE = 'small letters, digits and -, at most 40, and not - first';
const TURN_ON = 'turn it on in the window, under Panels';

const fromText = (from: Origin): string => `${from.repo} at ${from.commit.slice(0, 7)}`;

function runsText({ panel }: Fetched): string {
  return panel.program === null
    ? 'it is a page alone and runs no program'
    : `it will run: ${sanitize(shellJoin(panel.program.map(visible)))}`;
}

function add(ctx: Context, reference: string, given: string | undefined): Promise<number> {
  const repository = repositoryOf(reference);
  if (repository === null) {
    throw new UsageError(
      `'${reference}' is not a GitHub repository written as owner/repo\n${SPEC.usage}`,
    );
  }
  const name = given ?? repository.toLowerCase();
  if (!PANEL_NAME.test(name)) {
    const hint = given === undefined ? '; give it one with --name' : '';
    throw new UsageError(`"${name}" cannot be a panel's name (${NAME_RULE})${hint}`);
  }
  return withPanels(ctx, async (place) => {
    const added = await addPanel(place, reference, name);
    ctx.io.stdout(
      `added "${sanitize(added.panel.title)}" as ${name} (${fromText(added.from)}), turned off\n` +
        `${runsText(added)}\n${TURN_ON}\n`,
    );
  });
}

function update(ctx: Context, name: string): Promise<number> {
  return withPanels(ctx, async (place) => {
    const updated = await updatePanel(place, name);
    if (updated.kind === 'same') {
      ctx.io.stdout(`${name} is up to date (${updated.from.commit.slice(0, 7)})\n`);
      return;
    }
    ctx.io.stdout(
      `updated ${name} (${fromText(updated.from)}), turned off\n${runsText(updated)}\n${TURN_ON}\n` +
        `the version before is in ${sanitize(updated.previous)}\n`,
    );
  });
}

function remove(ctx: Context, name: string): Promise<number> {
  return withPanels(ctx, (place) => {
    const removed = removePanel(place, name);
    ctx.io.stdout(
      removed.kind === 'moved'
        ? `removed ${sanitize(name)}; its folder is now ${sanitize(removed.previous)}\n`
        : `removed ${sanitize(name)}, a link; the folder it led to stays: ${sanitize(removed.target)}\n`,
    );
  });
}

async function withPanels(
  ctx: Context,
  act: (place: PanelsPlace) => Promise<void> | void,
): Promise<number> {
  return withDeck(ctx, { refresh: false }, async ({ platform, store, places }) => {
    await act({ platform, store, dir: places.panelsDir });
    return EXIT.ok;
  });
}

const SUBCOMMANDS = new Map([
  ['add', add],
  ['update', update],
  ['remove', remove],
]);

export const command: Command = {
  name: 'panel',
  summary: 'Add, update or remove a panel of the window',
  async run(args, ctx) {
    const parsed = parseCommandArgs(args, SPEC);
    if (parsed.help) {
      ctx.io.stdout(SPEC.usage);
      return EXIT.ok;
    }
    const [subcommand = '', operand] = parsed.positionals; // `min` guarantees the subcommand
    const act = SUBCOMMANDS.get(subcommand);
    if (act === undefined) {
      throw new UsageError(`unknown subcommand '${subcommand}'\n${SPEC.usage}`);
    }
    if (operand === undefined) throw new UsageError(`missing argument\n${SPEC.usage}`);
    const name = parsed.flags['name'];
    if (name !== undefined && subcommand !== 'add') {
      throw new UsageError(`--name goes with panel add only\n${SPEC.usage}`);
    }
    return act(ctx, operand, typeof name === 'string' ? name : undefined);
  },
};

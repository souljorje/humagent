import type { CliOptions, Operation } from '@/protocol';
import { version } from '@/server/version';
import { commandFlags, local } from './commands';

type HelpFlag = { name: string; value?: string; description: string };

function helpCommand(
  name: string,
  description: string,
  flags: readonly HelpFlag[],
  arg?: CliOptions['positional'],
) {
  const position = arg
    ? arg.required
      ? ` <${arg.field}>`
      : ` [${arg.field}]`
    : '';
  return [
    `  humagent ${name}${position}`,
    `    ${description}`,
    ...flags.map(
      (flag) =>
        `    --${flag.name}${flag.value ? ` <${flag.value}>` : ''}  ${flag.description}`,
    ),
  ].join('\n');
}

export function help(agent: ReadonlyMap<string, Operation>) {
  const commands = [
    ...Array.from(agent, ([name, op]) =>
      helpCommand(
        name,
        op.description,
        [...(op.cli?.flags ?? []), ...commandFlags(name)],
        op.cli?.positional,
      ),
    ),
    ...Object.entries(local).map(([name, op]) =>
      helpCommand(name, op.description, [...op.flags, ...commandFlags(name)]),
    ),
  ];
  return `Humagent ${version}
Work with your agent through a local page.

  humagent SOURCE is short for humagent wait SOURCE.

${commands.join('\n\n')}

Options
  --home <directory>  Choose a private data directory.
  --json              Print machine-readable output.
  -h, --help          Show this help.
  -v, --version       Show the installed version.

Run with Node.js 24+ or Bun 1.4.4+.`;
}

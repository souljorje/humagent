import { minimumRuntime, version } from '@humagent/runtime/version';

import { commands } from './commands';
import { type Flag, flagArgument, globalFlags } from './options';

function flagLabel({ name, short, value }: Flag) {
  const label = (short ? `${short}, ` : '') + flagArgument(name);
  return value ? `${label} <${value}>` : label;
}

export function help() {
  const entries = Array.from(
    commands,
    ([name, { description, flags, positional }]) => {
      const position = positional
        ? positional.required
          ? ` <${positional.field}>`
          : ` [${positional.field}]`
        : '';
      return [
        `  humagent ${name}${position}`,
        `    ${description}`,
        ...flags.map((flag) => `    ${flagLabel(flag)}  ${flag.description}`),
      ].join('\n');
    },
  );
  const globals = globalFlags.map((flag) => ({
    label: flagLabel(flag),
    description: flag.description,
  }));
  const width = Math.max(...globals.map(({ label }) => label.length)) + 2;
  return `Humagent ${version}
Work with your agent through a local page.

  humagent SOURCE is short for humagent wait SOURCE.

${entries.join('\n\n')}

Options
${globals.map(({ label, description }) => '  ' + label.padEnd(width) + description).join('\n')}

Run with Node.js ${minimumRuntime.node}+ or Bun ${minimumRuntime.bun}+.`;
}

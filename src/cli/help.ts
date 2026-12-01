import { version } from '@/server/version';

import { commands } from './commands';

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
        ...flags.map(
          (flag) =>
            `    --${flag.name}${flag.value ? ` <${flag.value}>` : ''}  ${flag.description}`,
        ),
      ].join('\n');
    },
  );
  return `Humagent ${version}
Work with your agent through a local page.

  humagent SOURCE is short for humagent wait SOURCE.

${entries.join('\n\n')}

Options
  --home <directory>  Choose a private data directory.
  --json              Print machine-readable output.
  -h, --help          Show this help.
  -v, --version       Show the installed version.

Run with Node.js 24+ or Bun 1.4.4+.`;
}

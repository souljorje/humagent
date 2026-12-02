# Contributing

See [Development](docs/development.md) for checks, architecture, plugins, pull requests, and release.

## Setup

Install Node.js 26 or later. Use the Bun version pinned in `package.json` for development.

```sh
git clone https://github.com/souljorje/humagent.git
cd humagent
bun install --frozen-lockfile
bun run hooks:install
bun run dev
```

Open the printed workspace URL. See [Local development](docs/development.md#local-development).

Bun reuses its local package cache automatically. Playwright reuses installed browsers.

Lefthook checks staged files before each commit. Formatting failures and lint errors block the commit. Lint warnings permit the commit.

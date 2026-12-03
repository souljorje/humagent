# Development

See [Contributing](../CONTRIBUTING.md) for local setup. This guide covers local development, checks, plugins, pull requests, and release.

## Local development

```sh
bun run dev
```

It builds the package and runs `humagent demo` with the data directory `.local/dev`. The demo opens the page from `src/examples/` with the client injected.

The server reads the client files when it starts. After a change, stop it and run the command again:

```sh
node dist/node/cli.js stop --home .local/dev
bun run dev
```

`humagent demo` copies the demo page into `<home>/demos/<version>/` once and keeps that copy, because the agent edits it during the demo. While the package version stays the same, delete that folder to see a changed demo.

To review another source with the build, run `node dist/node/cli.js SOURCE --home .local/dev`.

## Checks

Install Chromium before the first browser test:

```sh
bunx --no-install playwright install chromium
```

| Command | Purpose |
| --- | --- |
| `bun run format` | Format source, tests, and configuration with Bun. Options live in `bunfig.toml`. |
| `bun run check` | Run formatting checks, lint, build, type checks, and fast tests. |
| `bun run test:browser:built` | Run browser tests against an existing build. |
| `bun run test` | Run all checks, including browser tests, through Turbo. |
| `bun run check --force` | Run every main-check task without cached results. |

Turbo caches successful tasks and build outputs in `.turbo/`. It clears `dist/` before building or restoring cached outputs. Source, configuration, and lockfile changes invalidate results. CI also keys its cache by Node version and Bun revision. Markdown files and `docs/` do not invalidate results. Test files and `tsconfig.test.json` do not invalidate the build. Browser tests never reuse cached results.

Formatting, lint, and build can run together. Type checks, fast tests, and browser tests run together after the build. Local checks finish independent tasks after failures and show full logs. CI stops at the first test failure and cancels remaining tasks.

`bun run build` writes `dist/client`, `dist/node`, and `dist/examples` with Vite, and empties them first. `dist/node` includes the declarations of `humagent/protocol`. `tsconfig.json` checks the server, the CLI, and the protocol. `tsconfig.client.json` checks the client and the plugins. `tsconfig.session.json` checks the session model. `tsconfig.test.json` checks all source, the tests, and the Vite configuration.

## Architecture

See the runtime diagram, source map, and feedback lifecycle in [Architecture](architecture.md).

## Styles

Import a stylesheet where its rules apply. See the [source map](architecture.md#source-map) for the UI kit.

| Place | Sheet |
| --- | --- |
| Main overlay | `src/client/ui/styles.css` |
| Plugin panel | `src/client/ui/plugin-view.css` |
| Reviewed page | `src/client/page/page.css` |
| Example | `src/examples/index.css` |

The overlay uses a shadow root to isolate its styles. Keep important `:host` rules where the page can style the host. Plugin panels and preview wrappers use their own shadow roots and adopt the plugin's `styles`.

Select elements in one way:

- Select a look by class only. An ID is for code, labels, and tests.
- Select a state by `hidden`, `disabled`, or an ARIA attribute. Use a `data-` attribute when none fits.
- Select by tag only for base rules of a document and for children without a class of their own.
- Start each class of a plugin with `ha-<tool>-`, where `<tool>` is its tool ID.
- Start each other name in the reviewed page with `data-humagent-`.
- Set only runtime positions and sizes in TypeScript.

Import from another directory with `@`, which is `src/`: `import { ensure } from '@/shared/validate'`. Import from the same directory with `./`. Omit file extensions, except `.css`.

## Add a plugin

A built-in plugin lives in `plugins/<id>/index.ts`. It is a plain object that satisfies `Plugin` in `src/plugin-api.ts`. One plugin is one tool. A plugin imports only types from `humagent/plugin`. A path in `tsconfig.json` maps that name to `src/plugin-api.ts`. The client passes its API in the context of `fields`, `view`, `validate`, and `summary`, so a plugin has no runtime import from Humagent.

- `plugins/text-edit/index.ts` is the built-in example with a trigger and an inline editor.
- `src/client/main.ts` registers the built-in plugins. The demo loads only these.
- `plugins/<id>/humagent.json` is the manifest. It holds only the `id`, `label`, and `guidance`. `index.ts` and `src/cli/local.ts` import it for `humagent tools`.
- The guidance says all that an agent needs to read and apply the reviews of the tool.
- The tool IDs `comment` and `form` belong to the core: the Comment tool and page forms.
- Each tool ID and each trigger belongs to one tool. The client refuses a second one.
- A view and a custom field get an `AbortSignal`. It aborts when the view closes. Pass it to `fetch` and `addEventListener`.
- An error from plugin code shows in the panel or the composer. A draft whose preview fails shows none of its changes.
- Plugins from outside this repository cannot load yet. The package does not export `humagent/plugin`.

Cover a new workflow in the existing browser workflow test. Follow the [test policy](#tests).

## Tests

The owner keeps the suite a smoke suite. Small end-to-end tests cover the basic needs. The suite must not grow.

- Test each workflow once, through the browser or the CLI, on the built product.
- Extend an existing test before you add a test. Prefer a new row in an existing table.
- Do not add a test file or a new test area without the owner's approval.
- Keep `test/` near 1,000 lines, with fixtures and config. Never go above 1,200 lines.
- When you add coverage, remove duplicate or obsolete coverage.
- Do not add a unit test for behavior that a workflow test covers.
- A bug fix or a hardening does not need a new test. Verify it by hand or with a temporary test. Delete the temporary test before you commit.

### Focused tests

Focused tests exist only for security and two slippery rules:

- access and origins, file serving, request limits, the Host check, and the app proxy;
- receipts;
- the word diff and target resolution.

The workflows cover permissions, revisions, persistence, and both runtimes. Keep that coverage.

### Not tested

Do not test these. They change often, or a workflow covers them:

- the plugin API, until plugins from outside load;
- reconnects, retries, concurrent edits, and other timing races;
- UI details: tooltips, CSS, layout, focus, caret position, and wording that is not a contract;
- IME composition;
- older data, formats, or protocols, because Humagent has no backward compatibility;
- the validation of stored session files;
- edge cases of CLI flag parsing;
- session, protocol, or form logic in isolation.

### Coverage

The suite has three parts:

| Files | Coverage |
| --- | --- |
| `test/browser/review.playwright.ts` | The owner's workflows on a copy of the built demo and on a local app. |
| `test/cli.test.ts` | The agent loop on Node.js and Bun, `demo`, `tools`, help, version, and the Node.js version check. |
| `test/server.test.ts`, `test/text-diff.test.ts`, `test/browser/targets.playwright.ts` | Access, file serving, request limits, the app proxy, receipts, the word diff, and target resolution. |

`.oxlintrc.json` limits the imports of `src/session/` to itself and runtime-neutral shared modules.

## CI

The [Check workflow](../.github/workflows/check.yml) has three jobs:

| Job | Purpose |
| --- | --- |
| `scope` | Detect documentation-only PRs before starting the test container. |
| `tests` | Run all checks through Turbo in the Playwright container. |
| `check` | Report the required merge status after successful tests or a documentation-only skip from `scope`. |

PRs limited to root Markdown files, `docs/`, or the pull request template skip tests. Those paths also skip automatic releases. Unknown paths run all tasks. Manual runs, merge queues, and failed scope detection run the full suite without cached results.

Keep the Playwright image version aligned with `@playwright/test`. External GitHub Actions use fixed commit hashes. Dependabot proposes grouped updates each week.

## Pull requests

- Keep commits focused and logical.
- State the user-visible effect.
- List the checks that you ran.
- Note any remaining limits.
- Require all Check workflow jobs to pass before merging.
- Do not commit archives, test output, `.local/`, or `.turbo/`.

## Release

Add a Changeset with `bun run changeset` for publishable API, behavior, type, or dependency changes. Tests, documentation, and internal tooling usually do not need one.

The [Release workflow](../.github/workflows/release.yml) creates a version PR when Changesets reach `main`. Merging that PR publishes the version automatically if its full checks pass.

`bun run release` uses standard Changesets publishing. Changesets skips versions already on npm. For unpublished versions, npm runs `prepublishOnly`, then builds and packs through `prepack`. `prepublishOnly` runs uncached checks, installs Chromium's headless shell, and runs browser tests. Run `npm publish --dry-run` to check that lifecycle without publishing.

Failed checks prevent publication. Version PR preparation does not install browsers or run publication hooks.

`CHANGELOG.md` lists released versions and their features. Changesets add later versions above them.

Automated publication needs npm trusted publishing for repository `souljorje/humagent` and workflow `release.yml`. Do not set a GitHub environment name. The workflow combines version PRs and publication.

### Build an archive

Run these commands from the repository root:

```sh
bun run check
bun pm pack --ignore-scripts --destination .local
npx --yes --package ./.local/humagent-VERSION.tgz humagent --version
```

Replace `VERSION` with the current package version. The archive includes compiled code, browser assets, examples, and all public guides. Use its absolute path when running npx from another directory. npm installation does not build or download application assets.

Check `npm view humagent version` before you change installation instructions. No automated test installs the archive. Use the commands above for that check.

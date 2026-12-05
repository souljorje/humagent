# Development

See [Contributing](../CONTRIBUTING.md) for local setup. This guide covers local development, checks, plugins, pull requests, and release.

## Local development

```sh
bun run dev
```

It builds the package and runs `humagent demo` with the data directory `.local/dev`. The demo opens the page from `examples/` with the client injected.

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
| `bun run test` | Run the main checks through Turbo, then run the built browser tests. |
| `bun run check --force` | Run every main-check task without cached results. |

Turbo caches successful tasks and build outputs in `.turbo/`. It clears `dist/` before building or restoring cached outputs. Source, configuration, and lockfile changes invalidate results. CI also keys its cache by Node version and Bun revision. Markdown files and `docs/` do not invalidate results. Test files and `tsconfig.test.json` do not invalidate the build. Browser tests never reuse cached results.

Formatting, lint, and build can run together. Type checks and fast tests run after the build. The browser suite runs after the main checks. Local checks finish independent tasks after failures and show full logs. CI stops at the first test failure and cancels remaining tasks.

`bun run build` writes `dist/client`, `dist/node`, and `dist/examples` with Vite. The public protocol declarations live in `dist/node`.

Vite reports the raw and gzip sizes of emitted files in `dist/client`. The manifest lists each entry file and its shared dependencies in `imports`.

`tsconfig.json` checks the runtime, CLI, public protocol, and example build configuration. `tsconfig.client.json` checks the browser, demo, and portable server with Web types. Core, contracts, and shared have separate configurations. `tsconfig.test.json` checks all source, the tests, and the build configuration.

## Architecture

See the runtime diagram, source map, and feedback lifecycle in [Architecture](architecture.md).

## Styles

Import a stylesheet where its rules apply. See the [source map](architecture.md#source-map) for the UI kit.

| Place | Sheet |
| --- | --- |
| Main overlay | `apps/browser/src/ui/styles.css` |
| Plugin panel | `apps/browser/src/ui/plugin-view.css` |
| Reviewed page | `apps/browser/src/page/page.css` |
| Example | `examples/index.css` |

The overlay uses a shadow root to isolate its styles. Keep important `:host` rules where the page can style the host. Plugin panels and styled wrappers use their own shadow roots and adopt the plugin's `styles`.

Select elements in one way:

- Select a look by class only. An ID is for code, labels, and tests.
- Select a state by `hidden`, `disabled`, or an ARIA attribute. Use a `data-` attribute when none fits.
- Select by tag only for base rules of a document and for children without a class of their own.
- Start each class of a plugin with `ha-<tool>-`, where `<tool>` is its tool ID.
- Start each other name in the reviewed page with `data-humagent-`.
- Set only runtime positions and sizes in TypeScript.

Import across packages through a declared export. Use `./` inside a directory. Use a private `#` import across directories when the package defines one. Omit TypeScript extensions in source imports.

## Names

Use the full glossary term in a standalone function or type name, such as `requireAgentClaim` or `StoredReview`. See the [glossary](GLOSSARY.md).
A field can use a short name when its owner supplies the context, as in `artifact.claim`.
Use one meaning per word in code and documents.
Limit noun stacks to three words in each new or renamed identifier.

- A `find…` function returns a value or `undefined`. It never throws.
- A `require…` function returns the required value or throws an error.
- An `ensure…` function throws an error when its condition fails. It returns no value.
- Start a predicate name with `is` or `has`. A predicate returns a boolean.
- Keep the action verb in a command name when the command returns a success flag.

Use core's `ensure` in core and the runtime. It accepts the contract's `ErrorCode`.
Use the CLI's `ensure` in the CLI. It accepts `ErrorCode` and the CLI's own codes.
Only core's and the CLI's error modules import `ensureWithCode`.

Use `attempt()` for synchronous calls to libraries or platform APIs when the runtime or CLI branches on failure.
It returns a read-only tuple with the error first.
It returns `[null, value]` on success and `[error, undefined]` on failure.
It returns a thrown `Error` unchanged.
For other thrown values, it creates an `Error` with the original value as its cause.
Keep `try/finally` for cleanup.

## Add a plugin

A built-in plugin lives in `apps/browser/src/plugins/<id>/index.ts`. Its object satisfies the `Plugin` type from `#browser/plugin-api`. The browser passes the runtime API to `fields`, `view`, `validate`, and `summary`.

- `apps/browser/src/main.ts` registers the built-in plugins.
- Text Edit provides a trigger and an inline editor. Its `humagent.json` holds the ID, label, and guidance for the plugin and CLI.
- The guidance says all that an agent needs to read and apply the reviews of the tool.
- The tool IDs `comment`, `form`, and `instruction` belong to the core.
- Each tool ID and each trigger belongs to one tool. The client refuses a second one.
- A view and a custom field get an `AbortSignal`. It aborts when the view closes. Pass it to `fetch` and `addEventListener`.
- Use `preview(changes)`, `confirm(input)`, `cancel()`, and `close()` for [plugin interactions](architecture.md#plugin-interactions).
- Use `styledWrapper(node)` in a change type to apply plugin styles to its content.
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
- the validation of stored artifact files;
- edge cases of CLI flag parsing;
- session, protocol, or form logic in isolation.

### Coverage

The suite has three parts:

| Files | Coverage |
| --- | --- |
| `test/browser/review.playwright.ts` | The owner's workflows on a copy of the built demo and on a local app. |
| `test/cli.test.ts` | The agent loop on Node.js and Bun, `demo`, `tools`, help, version, and the Node.js version check. |
| `test/server.test.ts`, `test/text-diff.test.ts`, `test/browser/targets.playwright.ts` | Access, file serving, request limits, the app proxy, receipts, the word diff, and target resolution. |

See [Architecture](architecture.md#boundaries) for the lint rules that enforce core imports.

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

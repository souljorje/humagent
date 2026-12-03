# Engineering

Humagent adds a feedback layer to local pages. A human annotates a page. An agent applies the feedback. The agent completes a receipt.

Preserve application behavior. Keep task-specific requests as data, not backend handlers.

Treat inputs and shared snapshots as read-only. Prefer collection methods that return new values. Keep local mutation when it avoids repeated copies or makes an algorithm clearer.

Write functions at module level and pass state as an explicit argument. Keep decisions pure. Nest a function only as a short callback.

Extract a function when code reuses it, when it handles an event, or when it is one complete decision. Keep other steps in the function that uses them.

## Map

See the [source map](docs/architecture.md#source-map).

## Invariants

- Keep the transport free of review kinds.
- The server stores `data` as JSON. It checks the envelope and the limits only.
- Include the target and the revision in each interaction. Never reassign stale input.
- Keep input until the agent completes its receipt.
- Never serialize a running application's DOM into source. Never send Humagent credentials to an app.
- Follow the agent's existing permissions for consequential actions.

## Runtime

- Use the Bun version pinned in `package.json` for installs, builds, and tests. Keep `bun.lock` frozen in CI.
- Use TypeScript everywhere. Vite builds all JavaScript and declarations. `tsrs` checks types.
- Keep Vite out of `src/server/` and `src/cli/`.
- Follow the [style and import rules](docs/development.md#styles).
- Support Node.js 26+ and Bun 1.4.4+ in published code. npm users must not need Bun.
- Keep temporary output in `.local/`, except `.turbo/`.

## Checks

- Run `bun run check` after each increment.
- Run `bun run test:browser:built` for client, server, or test changes.
- Report the checks that you ran. Do not claim unexecuted checks passed.
- See [Development](docs/development.md#checks) for browser setup, caching, and CI.

## Tests

The owner keeps the suite a smoke suite. Small end-to-end tests cover the basic needs. The suite must not grow.

- Test each workflow once, through the browser or the CLI, on the built product.
- Extend an existing test before you add a test. Prefer a new row in an existing table.
- Do not add a test file or a new test area without the owner's approval.
- Keep `test/` near 1,000 lines, with fixtures and config. Never go above 1,200 lines.
- When you add coverage, remove duplicate or obsolete coverage.
- Do not add a unit test for behavior that a workflow test covers.
- A bug fix or a hardening does not need a new test. Verify it by hand or with a temporary test. Delete the temporary test before you commit.

Focused tests exist only for security and two slippery rules:

- access and origins, file serving, request limits, the Host check, and the app proxy;
- receipts;
- the word diff and target resolution.

The workflows cover permissions, revisions, persistence, and both runtimes. Keep that coverage.

Do not test these. They change often, or a workflow covers them:

- the plugin API, until plugins from outside load;
- reconnects, retries, concurrent edits, and other timing races;
- UI details: tooltips, CSS, layout, focus, caret position, and wording that is not a contract;
- IME composition;
- older data, formats, or protocols, because Humagent has no backward compatibility;
- the validation of stored session files;
- edge cases of CLI flag parsing;
- session, protocol, or form logic in isolation.

## Names

Use the [glossary](docs/GLOSSARY.md). Change the glossary first when a name changes.

## Documentation

- Write for an agent first and a human second.
- Describe what exists and what constrains it. Leave mechanics to code.
- Keep one fact in one file. Link to the owner of each other fact.
- Keep procedures under 20 words per sentence. Keep descriptions under 25.
- Use active voice and one instruction per sentence. Do not use semicolons in prose.
- Follow the [ASD-STE100 skill](https://github.com/danyuchn/asd-ste100-skill/blob/master/SKILL.md).
- Keep upstream names, authors, source references, and license notices only in the root README. Include that README in each package.

## Release

Follow [Development](docs/development.md#release). Do not publish, merge, deploy, or expose local ports without authorization.

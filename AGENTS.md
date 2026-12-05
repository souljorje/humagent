# Engineering

Humagent adds a feedback layer to local pages. A human annotates a page. An agent applies the feedback. The agent completes a receipt.

Preserve application behavior. Keep task-specific requests as data, not backend handlers.

Treat inputs and shared snapshots as read-only. Prefer collection methods that return new values. Keep local mutation when it avoids repeated copies or makes an algorithm clearer.

Write functions at module level and pass state as an explicit argument. Keep decisions pure. Nest a function only as a short callback.

Extract a function when code reuses it, when it handles an event, or when it is one complete decision. Keep other steps in the function that uses them.

## Map

See the [source map](docs/architecture.md#source-map).

## Principles

Follow the [architecture principles](docs/principles.md). Read them before you change a layer, a dependency, a state owner, a stored format, or the protocol.

## Invariants

- Keep the transport free of review kinds.
- The server stores `data` as JSON. It checks the envelope and the limits only.
- Include the target and the revision in each interaction. Never reassign stale input.
- Keep active work. Expire Completed reviews under the retention setting. Retain Failed and Withdrawn reviews until explicit cleanup.
- Never serialize a running application's DOM into source. Never send Humagent credentials to an app.
- Follow the agent's existing permissions for consequential actions.

## Runtime

- Use the Bun version pinned in `package.json` for installs, builds, and tests. Keep `bun.lock` frozen in CI.
- Use TypeScript everywhere. Vite builds all JavaScript and declarations. `tsrs` checks types.
- Keep Vite out of the server, runtime, and CLI source.
- Follow the [style and import rules](docs/development.md#styles).
- Support Node.js 26+ and Bun 1.4.5+ in published code. npm users must not need Bun.
- Keep temporary output in `.local/`, except `.turbo/`.

## Checks

- Run `bun run check` after each increment.
- Run `bun run test:browser:built` for client, server, or test changes.
- Read the [test policy](docs/development.md#tests) before you add or change a test. It limits what to test and the size of `test/`.
- Report the checks that you ran. Do not claim unexecuted checks passed.
- See [Development](docs/development.md#checks) for browser setup, caching, and CI.

## Names

Use the [glossary](docs/GLOSSARY.md). Change the glossary first when a name changes.
Use one meaning per word in code and documents. See [Names](docs/development.md#names).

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

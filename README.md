# Humagent

[![Check](https://github.com/souljorje/humagent/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/souljorje/humagent/actions/workflows/check.yml?query=branch%3Amain)
[![npm version](https://img.shields.io/npm/v/humagent)](https://www.npmjs.com/package/humagent)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Collaborate with your AI agent in HTML: make edits, leave comments, and generate interactive plans.**

Works with any harness. Runs locally. Needs no account or API key.

[![Humagent demo: give feedback on a page and send it to your agent](https://raw.githubusercontent.com/souljorje/humagent/main/assets/humagent-demo.gif)](https://github.com/souljorje/humagent/blob/main/assets/humagent-demo.gif)

### Use cases

- Interactive plans and reports
- Disposable prototypes
- Design refinement

## Quick start

Requires Node.js 26+, or Bun 1.4.5+.

```sh
npm i -g humagent
```

Run without installation:

```sh
npx humagent@latest
```

Try demo:

```sh
humagent demo
```

Or open your own file or local app:

```sh
humagent ./page.html
```

## Agent skill

```sh
npx skills add souljorje/humagent
```

Use with Agent:

```text
/humagent ./page.html
```

Generate an interactive page:

> Create an interactive plan for next feature using /humagent.

## Docs

- [Usage](docs/usage.md): comment, edit, send, recover
- [Reference](docs/reference.md): commands, page contract, feedback format
- [Glossary](docs/GLOSSARY.md): names used in code, documents, and the interface
- [Architecture and feedback lifecycle](docs/architecture.md)
- [Development checks, plugins, and release](docs/development.md)
- [Contributing](CONTRIBUTING.md): local setup
- [Security](SECURITY.md): trust model and limits
- [Edit the demo video](assets/humagent-film/README.md)

## Contribute

Open an issue for bugs and feature requests. Report vulnerabilities privately through the [security policy](SECURITY.md). Read [Contributing](CONTRIBUTING.md) before your first pull request.

## Inspiration

Humagent is inspired by [Lavish AXI](https://github.com/kunchenguid/lavish-axi) and [Human Review](https://github.com/petergyang/human-review).

## License

[MIT License](LICENSE)

The type guards in `packages/shared/src/is.ts` come from [souljorje/utilities](https://github.com/souljorje/utilities/blob/2f999267156379f6ff308756e378cbf6eeeb4e00/src/is.ts).

```text
MIT License

Copyright © 2026 Georgii Bukharov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

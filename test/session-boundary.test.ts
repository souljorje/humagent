import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync, Visitor } from 'vite';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const shared = new Set([
  'src/shared/json.ts',
  'src/shared/limits.ts',
  'src/shared/marker.ts',
]);

function projectPath(file: string) {
  return relative(root, file).split(sep).join('/');
}

function allowedSpecifier(file: string, specifier: string) {
  const base = specifier.startsWith('@/')
    ? resolve(root, 'src', specifier.slice(2))
    : /^(?:\.\.?\/)/.test(specifier)
      ? resolve(root, dirname(file), specifier)
      : undefined;
  if (base === undefined) return false;
  const path = projectPath(base);
  return (
    path.startsWith('src/session/') ||
    shared.has(path) ||
    shared.has(path + '.ts')
  );
}

function unexpectedImports(file: string, source: string): string[] {
  const { program, errors } = parseSync(file, source);
  assert.deepEqual(errors, [], file);
  const unexpected: string[] = [];
  const check = (specifier: string) => {
    if (!allowedSpecifier(file, specifier)) unexpected.push(specifier);
  };
  new Visitor({
    ImportDeclaration({ source }) {
      check(source.value);
    },
    ExportAllDeclaration({ source }) {
      check(source.value);
    },
    ExportNamedDeclaration({ source }) {
      if (source) check(source.value);
    },
    TSImportType({ source }) {
      check(source.value);
    },
    TSExternalModuleReference({ expression }) {
      check(expression.value);
    },
    ImportExpression({ source: specifier, start, end }) {
      if (specifier.type === 'Literal' && typeof specifier.value === 'string')
        check(specifier.value);
      else unexpected.push(source.slice(start, end));
    },
    CallExpression({ callee, arguments: [specifier], start, end }) {
      if (callee.type !== 'Identifier' || callee.name !== 'require') return;
      if (specifier?.type === 'Literal' && typeof specifier.value === 'string')
        check(specifier.value);
      else unexpected.push(source.slice(start, end));
    },
  }).visit(program);
  return unexpected;
}

test('session imports only itself and runtime-neutral shared modules', () => {
  // The compiler follows type-only imports, re-exports, and transitive dependencies.
  const compiler = Bun.spawnSync({
    cmd: [
      './node_modules/.bin/tsrs',
      '-p',
      'tsconfig.session.json',
      '--listFilesOnly',
    ],
    cwd: root,
  });
  assert.equal(compiler.exitCode, 0, compiler.stderr.toString());
  const files = compiler.stdout
    .toString()
    .trim()
    .split(/\r?\n/)
    .map((file) => projectPath(realpathSync(file)));
  assert.ok(files.includes('src/session/index.ts'));
  const unexpected = files.filter(
    (file) =>
      !file.startsWith('src/session/') &&
      !shared.has(file) &&
      !/^node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?@tsrs\/[^/]+\/lib\.(?:es\w*|decorators)(?:\.[\w-]+)*\.d\.ts$/.test(
        file,
      ),
  );
  assert.deepEqual(unexpected, []);
  // Some specifiers have no resolved file for the compiler to list.
  for (const file of files.filter((file) => file.startsWith('src/'))) {
    const source = readFileSync(resolve(root, file), 'utf8');
    assert.deepEqual(unexpectedImports(file, source), [], file);
  }
});

test('the session boundary detects forbidden module specifiers in TypeScript and JavaScript', () => {
  const typescript = [
    'type Value = import("./types").Value;',
    'import("./views");',
    'import type { Session } from "../server/sessions/session";',
    'import type { Source } from "@/shared/feedback";',
    'import { ensure } from "@/shared/validate";',
    'export type { Store } from "@/server/sessions/store";',
    'type Server = import("node:http").Server;',
    'async function load(specifier: string) { await import(specifier); }',
    'import(`../${directory}/index`);',
  ].join('\n');
  assert.deepEqual(unexpectedImports('src/session/sample.ts', typescript), [
    '../server/sessions/session',
    '@/shared/feedback',
    '@/shared/validate',
    '@/server/sessions/store',
    'node:http',
    'import(specifier)',
    'import(`../${directory}/index`)',
  ]);
  const javascript = [
    'import { cloneJson } from "@/shared/json";',
    'import { LIMITS } from "@/shared/limits";',
    'export { apply } from "./model";',
    'import fs from "node:fs";',
    'export * from "node:path";',
    'export { stat } from "node:fs/promises";',
    'require("node:os");',
    'import("node:crypto");',
  ].join('\n');
  assert.deepEqual(unexpectedImports('src/session/sample.js', javascript), [
    'node:fs',
    'node:path',
    'node:fs/promises',
    'node:os',
    'node:crypto',
  ]);
});

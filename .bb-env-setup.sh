#!/usr/bin/env bash
# bb runs this once in each new worktree. Worktrees start without node_modules.
set -euo pipefail
bun install --frozen-lockfile

# Contributing to GroveMemory

Read [AGENTS.md](AGENTS.md) for the repository rules; they apply to human and agent contributors alike. GroveMemory is licensed under the [MIT License](LICENSE), and so is every contribution.

## Install from source

Use Node 26 or later with npm and a writable global bin directory on your PATH. From a terminal run

```sh
git clone https://github.com/clockgrove/grovememory.git
cd grovememory
npm install -g pnpm@12.18.0
pnpm install --frozen-lockfile
archive=$(npm pack --silent)
ONNXRUNTIME_NODE_INSTALL=skip npm install -g "./$archive"
grovememory setup
```

## Preview the owner's page

Follow [Install from source](#install-from-source) through `pnpm install --frozen-lockfile`. Run `node src/page-local.ts` to preview the page with invented data. Use `--data much`, `none` or `stale` to vary the data and `--fail` to make every tap fail.

## Issues

Search the existing issues first. Each issue has a native type (`Feature`, `Task` or `Bug`) and exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the issue the pull request resolves, for example `Fixes #123`, and keep it to that one outcome.
- Run `pnpm check` and `pnpm test`, and `pnpm test:worker` when the change touches what the Worker runs. Report the commands and their results.
- A pull request's check runs the unit tests and the long test files that it edits. The rest of `test/integration`, `test/browser` and `test/worker` runs each night and before a release: after a change to what they cover, run them with `gh workflow run ci.yml --ref <branch>`.
- Never include credentials, personal data or anything from a real memory in an issue, a pull request or a commit.
- A change to a model, its instructions or what it is shown is measured first: [docs/measuring.md](docs/measuring.md).

## Skill evals

From a trusted checkout, run `node evals/plugin.ts` with the owner's Claude Code login to [compare answers with and without the skills](docs/measuring.md#claude-code-skills). This spends model credit. The normal tests check the cases offline.

## Security

[SECURITY.md](SECURITY.md) says how to report a suspected vulnerability.

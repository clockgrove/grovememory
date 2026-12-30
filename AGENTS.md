# GroveMemory

One shared memory of what a person decided, for all their coding-agent sessions. Install the CLI with `npm install -g @clockgrove/grovememory`. Entry points: the feeder (`src/feed.ts`), the hook (`src/hook.ts`), the tools over stdio (`src/stdio.ts`) and on Cloudflare (`src/worker.ts`), the owner's page (`src/page.ts`, `src/page/`), and setting up (`scripts/`). What measures quality is in `evals/`, and nothing in `src/` or `scripts/` imports it. Docs: `README.md`, and a page for each subject in `docs/`.

## Commands

Follow [Install from source](CONTRIBUTING.md#install-from-source) to install pnpm with npm on Node 26.

- `pnpm install --frozen-lockfile`
- `pnpm check`: Biome lint and format check, then `tsc`. `pnpm format` formats.
- `pnpm test`: the unit tests, `test/*.test.ts`.
- `pnpm test:browser` runs the page tests in `test/browser/*.test.ts` with Playwright's Chromium headless shell. Install it with `pnpm exec playwright-core install chromium --only-shell`.
- `pnpm test:worker`: the Worker itself with Wrangler, on this machine alone.
- `pnpm test:integration`: downloads GroveIndex's text models (about 260 MB) and regctl the first time.
- `node evals/measure.ts` and the others in `docs/measuring.md` ask real models and cost money.

## Rules

- **No real memory data here,** in code, tests, fixtures, issues or commits: no real messages, names, project names or paths. Tests use invented text. The data folder lives outside the repository and is given by `GROVEMEMORY_DIR`.
- TypeScript run directly by Node 26, no build step. Few dependencies. Use an existing SDK where there is one.
- Models judge meaning; code checks structure. No keyword lists, text matching or fixed thresholds in place of judgement.
- The record is written once. Never add code that edits or deletes an item in it. The exceptions are in `src/record.ts`: `redo` redacts an item again and changes nothing else, `put` does what `redo` did in the record that this one is a copy of, and `erase` takes out what the owner wants gone. A new place that keeps a text of the record is cleared by `src/erase.ts` too.
- Every item goes through `MemoryRecord.add`, which redacts it. Never write to the record's folder another way. A kind of item in `WRITTEN_FROM_THE_RECORD` is not read for names, so the model that writes it may be shown nothing but what is in the record.
- What `src/worker.ts` imports runs on Cloudflare: no files, no processes, no hosted models. GroveIndex's server has the index there, and `test/helpers/worker-with-index.ts` puts one from the npm package in its place. What opens a folder is in `src/open.ts` and `src/open-usage.ts`.
- `src/feed.ts` and `src/hook.ts` are named by path in the owner's service and settings, and the Worker, its buckets and the settings' files by name. Renaming one breaks a running memory.
- Unit tests with each change: fast, in process, no network, no real model. Integration tests run together at the end of a batch.
- Every issue goes through `pendulum file-issue` with a native type, one priority label and `--labels pendulum:objective,pendulum:draft`; only a very small fix goes without those two. Whoever files one starts it with `pendulum start` in the same turn, or says in its first line what it waits for. Objectives run in the local loop, `pendulum serve`. Every pull request closes an issue (`Fixes #N`).
- Docs state what holds now, by subject, with no history. A change to what a page describes updates that page in the same pull request. Tables are not padded.
- A change adds no entry to a file that unrelated changes also add to when the item can carry it itself. A list that must exist is sorted and checked against what it lists.

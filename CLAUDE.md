# CLAUDE.md

Repo conventions for coding agents working on Dialectic. The user-facing description is in `README.md`. Read it for behaviour; this file covers how to work in the repo.

## Layout

- `packages/shared`: zod v4 schemas and inferred types. The API DTOs, the template format, evidence tags and the condition language. Pure, no I/O. The schemas are the contract between server and client.
- `packages/server`: Fastify app (`app.ts`), `service.ts` (orchestration, per-game mutex), `db/` (`node:sqlite`, one file per game), `engine/` (pure resolution), `templates/` (compiler and builder), `llm/` (prompts, `ClaudeAdapter`, `FakeAdapter`), `main.ts` (entry point).
- `packages/client`: Vite + React 19 SPA with hash routing.
- `templates/`: template JSON. `templates/build/` is generated and gitignored.
- `e2e/`: Playwright specs: `win.spec.ts`, `lose-and-errors.spec.ts` and `end-dialogue.spec.ts`. They run against the fake LLM only.
- `scripts/dev.ts`: the `pnpm dev` runner.

## Commands

- Install: `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm install --frozen-lockfile`. The browser download is skipped because the system Chromium is used.
- Build: `pnpm build`. It type-checks with `tsc -b`, builds templates and builds the client.
- Test: `pnpm test` (unit and client, no live). Run a filtered test while you work, for example `pnpm vitest run packages/server/src/engine`.
- Lint: `pnpm lint` (Biome, check only). Format with Biome when you change code.
- E2E: `pnpm e2e`. Needs `pnpm build` first and the Chromium at `~/.cache/ms-playwright/chromium-1228` or `PLAYWRIGHT_CHROMIUM`. `playwright.config.ts` starts its own server on `127.0.0.1:5310` with `DIALECTIC_LLM=fake` and a fresh temp data dir per run, which is removed after the run.
- Live: `pnpm test:live` spends real Claude credit. Do not run it casually. Run it only when the task needs a real model call, and say so.

## Conventions

- **TypeScript runs directly under Node's type stripping** (Node 24). The tsconfig sets `erasableSyntaxOnly` and `verbatimModuleSyntax`. Do not use `enum`, namespaces, parameter properties or other syntax that needs transforming. Use `as const` objects or string unions.
- **Relative imports carry `.ts` extensions** (`allowImportingTsExtensions`). `tsc -b` type-checks only (`noEmit`). Nothing is emitted.
- **zod schemas in `packages/shared` are the contract.** Change them there first, then the code that uses them. Derive types with `z.infer`.
- **The engine stays pure and deterministic.** `packages/server/src/engine/` has no I/O, clock or randomness, and never mutates its input. Anything that touches time, disk or the LLM belongs in `service.ts`, `db/` or `llm/`. Changes to the resolution rules need an engine unit test and, where they affect stored data, a replay check.
- **Tests use temp directories and the `FakeAdapter`.** Never call Claude from a non-live test. Fake markers are documented in `README.md` section 12.
- **Biome formatting**: 2-space indent, line width 100, double quotes as in the existing code.
- **Dependencies are exact-pinned.** Use `pnpm add --save-exact` or edit with an exact version. Do not add ranges such as `^` or `~`. Do not add a dependency unless the task requires it.
- **SQLite schema version is 1.** There are no migrations. A DB that does not match is reported as `incompatible`. A schema change needs a version bump and an explicit decision with the user.
- **API errors** use `{error: {code, message}}`. Add codes to `ErrorCodeSchema` in `packages/shared/src/api.ts` and map them in `app.ts` or `http-errors.ts`.
- **Logs go to stdout.** Nothing is written outside `DIALECTIC_DATA_DIR`.

## Adding a template

1. Add `templates/<id>.json` with a snake_case `id`. The file must satisfy `TemplateSchema` in `packages/shared/src/template.ts`.
2. Give every proposition, character and rule an id that is snake_case and unique.
3. Make the objectives reference facts only. Beliefs are not allowed in objectives. Each objective needs at least one condition.
4. Run `pnpm templates:build`. Fix any path-specific compiler error it prints. `compileTemplate` in `packages/server/src/templates/compile.ts` is the authority.
5. Add engine tests for each deterministic path the template relies on. Riddles in the Dark has win, lose, deterrence and assertion-insufficient tests in `packages/server/src/templates/riddles.test.ts` and `engine/engine.test.ts`.

The server rebuilds a build at startup when the template JSON or the database schema changes. The build key is the SHA-256 of the template bytes, the game schema DDL and `SCHEMA_VERSION` (see README section 9). The build file is the template's `id`, not the JSON file name.

## Commits

End every commit message with this trailer, exactly:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

Do not merge other streams or branches unless the task says so. Do not push without a request.

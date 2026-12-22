# Tailgrain: working rules

- `KONZEPT.md` is the specification (German). Read only the sections you need.
- Contracts: `packages/shared/src` (settings schema, HTTP API) and `apps/api/src/contracts.ts` (internal seams).
- Node 24 runs the API's TypeScript directly: relative imports in `apps/api` end in `.ts`, types use `import type`,
  no enums, no parameter properties, no namespaces. `packages/shared` uses `.js` imports and must be built
  (`pnpm --filter @tailgrain/shared build`) before use.
- Workers: `new Worker(new URL(import.meta.url.endsWith('.ts') ? './x.ts' : './x.js', import.meta.url))`.
- The main thread never runs user regexes and never reads large files.
- Offsets are always bytes of the decompressed file.
- No shell calls, no outgoing connections except the update check (`apps/api/src/updates.ts`), no `dangerouslySetInnerHTML`. Never log search terms or log content.
- Code, comments and docs in English. UI texts in language files (en, de). Comments only for the why.
- Tests: Vitest, `*.test.ts` next to the code, synthetic data only. Tests must pass on Windows and Linux.
- Done means `pnpm typecheck`, `pnpm test`, `pnpm lint` and `pnpm build` are green.

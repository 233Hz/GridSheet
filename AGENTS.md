# AGENTS.md

Pure front-end Excel-like spreadsheet editor (Canvas-rendered grid, HyperFormula engine, custom xlsx I/O). Single Vite + React 19 package, no backend, no router, no monorepo. Requires Node 20+ / pnpm 10+.

## Commands

```bash
pnpm dev            # Vite dev server on :5173 (host exposed); ignores shots/, tmp/, scripts/
pnpm test           # vitest run, node env, src/**/*.test.ts only (12 files / 94 tests)
pnpm typecheck      # tsc --noEmit
pnpm build          # typecheck + production build
pnpm build:pages    # typecheck + build with base=/GridSheet/ (GitHub Pages)
```

- Single test file: `pnpm test src/core/model.test.ts`
- Single case: `pnpm test src/core/model.test.ts -t "撤销"`
- No ESLint/Prettier config exists. `typecheck` is the only static gate; match the existing style manually: single quotes, no semicolons, 2-space indent, Chinese UI strings and comments.
- Browser smoke test needs `pnpm dev` running in another terminal and a local Edge/Chrome (uses `playwright-core`, never downloads a browser):
  `node scripts/smoke.mjs` (override with `BROWSER_PATH=...`, `URL=...`, `SMOKE_SHOT=shots/x.png`). It also fails on any console/page error.

## Architecture

- `src/core/` is pure data logic with no DOM and no React — put testable logic here and add a `*.test.ts` next to it.
- `EditorModel` (`src/core/model.ts`) is the sole mutation entrypoint: writes, formatting, structural edits, sort, and the undo/redo stack. Do not mutate `Sheet`/`Workbook` directly from UI code; go through model methods so history and formula invalidation stay consistent.
- Formula results are never stored in cells. `Cell.v` is a literal only, `Cell.f` is the formula without `=`. Always read display/computed values via `model.displayText(sheet, r, c)`; the HyperFormula cache is invalidated on change.
- Sheets use a sparse cell map keyed by `row * MAX_COLS + col` (`MAX_ROWS` 1,048,576 × `MAX_COLS` 16,384). Empty cells cost nothing; avoid loops over full row/column ranges.
- Rendering is imperative Canvas, not React. `src/components/GridSurface.tsx` subscribes to the Zustand store and pushes derived state into `GridRenderer`, then `requestDraw()`. React only renders chrome (toolbars, dialogs). Keep scroll/selection/hover/draw work out of React state — that virtualization is the reason the project exists.
- `src/io/xlsx.ts` is dynamically imported on demand (import/export only). Do not import it statically from the store or the initial bundle.
- Appending imported sheets goes through `src/core/merge.ts` (`appendSheets`) and `EditorModel.appendWorkbook`; it copies styles, merges, sizes and rewrites sheet-name references when a name collides. Changes to import/append must keep the formula rewrite and style interning intact.
- Cross-sheet links live in `Workbook.links` (`LinkSide`/`SheetLink` in `core/types.ts`). `EditorModel.lookupLinks()` builds a lazy per-column index cached against an internal document sequence; editing a key column must invalidate it. Relations serialize by sheet name (not runtime id) and Alt+click navigation is handled in `interaction/interactions.ts`.
- Unique/duplicate validation: grouping is pure logic in `src/core/duplicates.ts` (unit-tested, no DOM). The store's `startDupScan` reads display text from the sparse map in chunks and stores `dup.analysis`; `EditorModel.docVersion` (public getter over `docSeq`) detects stale results. Canvas marking uses `renderer.dupCells` + `dupUnique` (fill for duplicates, dashed outline for unique values); the dialog is `components/DupDialog.tsx`. Validation never writes cells or styles.
- Formula autocomplete is pure parsing in `src/core/formulaSuggest.ts` (unit-tested), with UI state in `components/FormulaSuggest.tsx`. It is shared by both `CellEditor` and `FormulaBar`; function metadata comes from `FormulaEngine.functions()`. Formula point-mode (click/drag a cell while editing a `=` formula) lives in `interaction/interactions.ts` and inserts references via the store's `insertReference`/`editPointing` state.
- `window.__gridsheet = { model, store, getRenderer }` is intentionally exposed for console debugging and `scripts/smoke.mjs`; keep it working.
- Zustand store (`src/store/editorStore.ts`) bumps `rev` on model changes; components subscribe to slices. Cross-cutting UI flows (find/filter/compare/edit session/format painter) are store state, not React context.

## Visual style

- UI follows the StyleKit `monochrome` spec: greys only (`#111111`/`#444444`/`#666666`/`#999999`/`#e5e5e5`), 2px radii, 1px borders, no shadows/gradients/hue, font weights ≤500, 700ms color-only transitions. Tokens live at the top of `src/styles/app.css`; Canvas colors are read from the same CSS variables via `src/render/theme.ts`.
- Cell content formatting (bold, text/fill colors, xlsx palettes, tab colors) is user data, not chrome — don't strip colors from imported or user-edited content as a style violation.

## Gotchas

- Tests run in a `node` environment: do not touch `document`/`window` in `src/core` tests.
- xlsx read uses SheetJS for values/formulas; styles are handled by the custom `src/io/xlsxStyles.ts`, and export is a hand-written OOXML writer (`fflate`). Round-trip behavior is covered by `src/io/xlsx.test.ts` — extend it when changing style I/O.
- HyperFormula is built with `licenseKey: 'gpl-v3'`, which makes the whole project GPL-3.0-or-later. Do not change the license key.
- The benchmark workbook (200k rows) intentionally suspends autosave (`autosaveSuspended`); don't "fix" that.
- Filter state, hidden rows, and the compare selection are session-only and not persisted; hidden rows still participate in copy/statistics (documented divergence from Excel).
- Deleting/inserting rows/columns and sorting do NOT rewrite formula references (documented limitation).
- Deploy flow: push to `main` → GitHub Actions runs `pnpm test` then `pnpm build:pages`. The Pages base path lives in `vite.config.ts` (`mode === 'pages'`); a renamed repo requires updating it.
- `README.md` is detailed Chinese product documentation (features, shortcuts, perf numbers, limitations). Prefer config/scripts over README prose when they disagree, and update the README when a user-visible feature or limitation changes.

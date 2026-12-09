# AGENTS.md

Guidance for coding agents working in this repository. Read it before changing code; keep it in sync when the
architecture, commands, or invariants change.

## What this project is

A third-party GUI plugin for **OpenCode Desktop**, built on the experimental `@opencode/plugin/gui` API (2.5.x). It
adds editable file tabs and a file picker to a session's side panel: search workspace files, edit them in a plain
textarea, save/reload, and keep unsaved drafts across tab switches and app restarts.

The UI is SolidJS. Vite + `@opencode/plugin/gui/vite` bundles `src/gui.tsx` into the CommonJS entry
`dist/gui-experimental.cjs` declared by `package.json` (`exports["./gui-experimental"]`).

## Commands

Requires Bun >= 1.4.0 (the lockfile is `bun.lock`). There is no linter or formatter config.

| Command | Purpose |
| --- | --- |
| `bun install` | Install dependencies (`--frozen-lockfile` in CI) |
| `bun run dev` | Build in watch mode; each rebuild reloads the GUI in Desktop |
| `bun run build` | One production build to `dist/gui-experimental.cjs` |
| `bun test` | Run all tests; `bun test src/file.test.ts` for one file |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run check` | Typecheck + tests + build; run this before finishing |

CI (`.github/workflows/ci.yml`) runs typecheck, test, and build on Ubuntu and Windows with Bun 1.4.5. `dist/` and
`node_modules/` are gitignored build artifacts; never hand-edit `dist/`.

## Source map

```
src/
  gui.tsx         bundle entry: Plugin.define({ ...definition, setup })
  definition.ts   plugin metadata: i18n, prefs schema/defaults, global prefs Store, icons
  window.tsx      setup(): the state owner — panel, commands, menu item, drafts,
                  persistence scopes, save queue, watch registry, tab lifecycle
  panel-view.tsx  wide/narrow layout, file list + editor split, launcher target
  editor.tsx      toolbar, large-file gate, textarea, cursor/scroll restoration
  launcher.tsx    file picker view (search results, unsaved drafts, keyboard nav)
  launcher-tree.tsx  file tree portion of the picker
  i18n/{en,ru}.ts all user-facing copy; Russian must cover every English key
  operations.ts   save/reload flows (conflict + encoding prompts, stale-result guards)
  save-queue.ts   per-key async serialization
  watches.ts      reference-counted file watches per server/root/path
  search.ts       debounced, abortable file search state machine
  drafts.ts       in-memory draft model, keys, dirty/busy checks, eviction
  draft-scope.ts  pure workspace plans: flush, hydration, unsaved rows
  persistence.ts  durable draft schema, merge/resolve/prune, storage limits
  tabs.ts         tab ids (`file:<encoded path>` / `launcher`) and tab cache
  links.ts        which clicked links open in the editor, and as which workspace path
  textarea.ts     measures where a character sits in the textarea, for jumping to a linked line
  split.ts        file-list width clamping and RTL-aware resize math
  styles.ts       shared toolbar style
  launcher-nav.ts file-picker highlight math
  file.ts         text/path/size/line-ending/indent helpers
../opencode       host (OpenCode) source code, for checking how the app behaves
```

Pure logic lives in the non-UI modules above and is tested directly. UI components receive accessors and callbacks
from `window.tsx`; they must not create their own draft/persistence state. Keep new logic in a pure module so it can
be imported by `bun test` without a browser or plugin host.

## Data model and invariants

- **Draft keys** are newline-delimited: `` `${session.key}\n${directory}\n${tabId}` ``. Session keys themselves can
  contain a newline, so parse from the right (`splitDraftKey`, `closedScopeKeys`). Tab ids are
  `file:<encodeURIComponent(path)>` or the `launcher` constant.
- **Draft text is always LF-normalized.** `Draft.text`, `baseline`, and `saved` never contain CRLF/CR. The file's
  dominant line ending is detected separately (`lineEnding`) and reapplied on write (`applyLineEnding`). Any new text
  path must preserve this split.
- **Paths are workspace-relative.** Validate with `workspacePath` / `screen.file.absolute()` before reading, watching,
  or writing. `..`, absolute, and `file://` paths outside the workspace are rejected. Symlinks are not resolved —
  this is not a symlink-safe sandbox.
- **Saves are read-before-write.** `saveFile` re-syncs the file (`screen.file.sync({ force: true })`) and compares the
  normalized disk text with the draft's baseline. A mismatch opens the conflict dialog; after any dialog it re-reads
  again because the file cache may be stale. Preserve those checks and the `stillHere()`/`owns()` guards.
- **Operations are tokenized.** `nextOperation` / `draft.operation` stop a late save or reload from clearing a newer
  draft. A save that finishes after the screen moved sets `refreshPending` instead of clearing the draft.
- **Saves are serialized per server, workspace, root, and path** by `createSaveQueue` and `saveQueueKey`; the session
  is deliberately left out so two sessions in one workspace cannot race the read-before-write check. Different files
  save concurrently. Do not bypass the queue for writes.
- **Clears are text-scoped.** `clearedPaths` stores the text a save, reload, or return to the clean state cleared, and
  `isClearedStored` hides a stored copy only when its text matches and it is no newer than the clear. A save or reload
  must not delete a different draft another session has for the same path.
- **Watches are reference-counted** per server/root/path (`createWatchRegistry`). Sync on first retain, unwatch when the
  last view releases. A tab can close without mounting, so closing must call `releaseOwner`.
- **Limits are deliberate:** in memory 20 drafts / ~10 MB (clean first, never dirty or in-flight); in storage
  20 drafts / ~2 MB per workspace, written after a 700 ms debounce. A draft that exceeds the size cap on its own is
  dropped before older ones are pruned, so one huge draft cannot evict the rest. Saved/reloaded/discarded drafts clear
  the stored copy they covered. Only one warning per failure/limit is shown. **Discard all** in the restore banner
  removes only drafts hydrated from an earlier run (`Draft.restored`) and never one with a save or reload in flight;
  per-draft discard confirms first. Storage written by an unknown schema version is never overwritten: hydration reads
  what it can, a flush keeps changes in memory, and one warning explains why nothing is stored. The host replaces a
  stored field that fails its schema with the initial value, so the store opens with the lenient `DraftsStoreSchema`
  and the plugin validates the value itself.
- **All copy goes through i18n.** Add strings to `src/i18n/en.ts`, translate them in `src/i18n/ru.ts`, and read them
  with `ctx.t("…")`; the type check requires every English key to have a Russian one. Update the README when
  user-visible behavior changes.
- **The plugin must degrade gracefully** when the server is offline/incompatible, the file is missing, binary, outside
  the workspace, over the large-file limit, non-UTF-8, or changed concurrently. These states are represented in
  `Draft`/`FileStateLike` and rendered by `editor.tsx`/`panel-view.tsx`.

## Code style

Match the surrounding code; there is no automated formatter.

- TypeScript strict mode, ES2022, `verbatimModuleSyntax`: use `import type` for type-only imports and explicit
  `.ts`/`.tsx`-less relative paths (the repo omits extensions).
- No semicolons, double quotes, 2-space indent, trailing commas in multiline literals. Long expressions are often
  wrapped with blank lines between guard clauses.
- Prefer small pure functions and `const` arrow helpers for one-liners; use `function` for exported operations.
- Comments explain *why* (invariants, races, host quirks), not what the code does. Preserve existing comments when
  editing nearby code.
- Solid components use signals/memos/accessor props (`() => value`); avoid destructuring reactive props. Group
  static inline styles in `const …Style = {…} as const`.
- Do not add dependencies for small utilities, and do not import Node built-ins into code that runs in the GUI.

## Tests

- Tests use `bun:test` (`describe`, `test`, `expect`) and sit next to their module as `*.test.ts`.
- Cover pure behavior, including edge cases: empty files, mixed line endings, invalid encodings, stale async results,
  caps/eviction, RTL resize, key round-trips. Tests currently use plain fixtures, not mocks.
- UI modules (`gui.tsx`, `window.tsx`, `panel-view.tsx`, `editor.tsx`, `launcher*.tsx`) are untested; keep logic that
  deserves tests in pure modules.
- Add or update a test whenever behavior changes. `bun run check` must pass.

# 📝 opencode-editor-plugin

Edit workspace files in an editable tab in OpenCode Desktop.

A third-party GUI plugin for the experimental `@opencode/plugin/gui` API.
It adds a side panel with:

- **Edit file** (`Mod+Alt+E`) and a session panel menu item.
- Debounced workspace file search with a pending state, so `Enter` never opens
  a result from an old query.
- A plain monospace editor with save, reload, unsaved indicators, and
  best-effort conflict detection.
- Workspace-relative writes, read-only handling for binary files, and a guard
  for very large files.
- A search-and-edit view on narrow windows that shares drafts with the wide
  layout.

## 🛠️ Build

```bash
bun install
bun run build    # writes dist/gui-experimental.cjs
bun run dev      # watch; each rebuild reloads the GUI
```

## 🧪 Test

```bash
bun test
bun run check    # typecheck + tests + production build
```

## 📥 Install

List the plugin directory in your global `opencode.json` (Desktop reads only
the global config):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/path/to/opencode-editor-plugin"]
}
```

On Windows, double the backslashes or use forward slashes. The app resolves
`./gui-experimental` through the package's `name` and `exports`. Settings >
Extensions > Plugins lists the plugin and can turn its GUI off.

## 🚀 Use

1. Open a session, then press `Mod+Alt+E` or choose **Edit file** from the
   side panel's `+` menu.
2. Pick a workspace file from the file list. Search shows **Searching…** until
   the current query finishes.
3. Edit; **Save** / `Mod+S` writes the file, **Reload** discards the draft after
   confirming. The two cannot overlap.
4. An outlined pencil on a tab means a saved file; a filled pencil means an
   unsaved draft. Closing the tab keeps the draft and shows a toast; reopening
   restores it.
5. If the file changed on disk, **Save** offers overwrite or reload.
6. The first save of a file that may not be valid UTF-8 asks for confirmation;
   it is written back as UTF-8.
7. Files over 200,000 characters stay out of the textarea until you choose
   **Load anyway**.

The file list and the editor share the panel, as in the built-in file view: the
list stays beside the editor while you switch files, and its query and scroll
position are kept. The sidebar button in the editor toolbar shows or hides the
list; drag the divider to resize it, and double-click the divider to restore its
default width. On a narrow window the panel keeps the search-and-edit flow: the
file list opens a file, and the editor has a search button to go back.

The **Edit file** tab is a transient launcher, as in the built-in file view: it
is not draggable, the next file you pick replaces it, and closing the last file
tab closes the panel. Closing the active file tab selects the first remaining
file tab. A preview file tab is italic until the first edit keeps it; a file
that no longer exists is struck through.

`Tab` inserts the detected indent (a tab or two spaces). `Escape` leaves the
editor. The first edit makes the tab permanent; before that, the next file you
pick replaces it.

## ⚠️ Behavior and caveats

- **Drafts** live in memory: they survive tab switches and layout changes, but
  not an app restart. Up to 20 drafts or ~10 MB are retained; the oldest clean
  draft is evicted first. If all drafts are dirty, they are kept with a one-time
  warning.
- **Watches** run only while an editor view for the file is mounted, and are
  reference-counted per workspace and path.
- **Saves** go through the session server's `experimental.file.write`
  (`POST /api/experimental/fs/write`), are serialized per session and path, and
  are restricted to the workspace of the tab that started them.
- **Conflicts** are detected by reloading the file before writing and comparing
  it with the draft baseline. This is best-effort, not atomic: the endpoint has
  no etag/precondition, so a write landing between the final read and the save
  is missed.
- **Paths** are workspace-relative: `..`, absolute, and `file://` paths that
  normalize outside the workspace are rejected. Symlinks are not resolved, so
  this is not a symlink-safe sandbox.
- **Line endings** (LF, CRLF, bare CR) are preserved; mixed files use the
  dominant style. A leading BOM and non-UTF-8 bytes are not guaranteed to
  round-trip.
- **Limitations**: plain textarea (no syntax highlighting, LSP, or multi-cursor),
  no three-way merge, and no cancellable dirty-close prompt — the host closes
  the tab first, so closing keeps the draft and shows a toast. The experimental
  write endpoint bypasses agent permissions. Requires a 2.4.x server.

## 🗂️ Layout

```
src/
  gui.tsx        bundle entry (Plugin.define)
  definition.ts  shared declarations
  window.tsx     panel, commands, menu item, save/reload wiring
  operations.ts  save/reload state machine
  save-queue.ts  per-file save serialization
  watches.ts     reference-counted file watches
  search.ts      debounced search state
  panel-view.tsx tabs / file list and editor split
  editor.tsx     toolbar, large-file guard, textarea
  launcher.tsx   workspace file search
  split.ts       file list width and resize math
  tabs.ts        encoded tab ids
  drafts.ts      per-tab drafts and eviction
  file.ts        content, path, size, line-ending helpers
  i18n/en.ts     English copy
```

# opencode-editor-plugin

Edit workspace files in an editable tab in OpenCode Desktop.

This is a third-party GUI plugin built on the experimental `@opencode/plugin/gui` API
(`./gui-experimental`). It adds a side panel with:

- **Edit file** command (`Mod+Shift+E`) and a session panel menu item.
- File search over the current session's workspace.
- A plain monospace editor with save, reload and an unsaved indicator.
- Conflict detection when the file changed on disk before you save.
- Workspace-only writes, and read-only handling for binary files.
- A search-and-edit view on narrow windows, sharing drafts with the wide layout.

## Build

```bash
bun install
bun run build
```

The build writes `dist/gui-experimental.cjs`, the CommonJS bundle the app loads.

During development, keep Vite watching:

```bash
bun run dev
```

Every rebuild reloads the plugin's GUI in open windows. The package depends on
`@opencode/plugin@2.4.5` for the experimental SDK and builds with the official
`gui()` Vite preset.

## Test

```bash
bun test
```

`bun run check` runs the typecheck, tests, and production build. CI runs the
same commands on Windows and Linux.

## Install

List the plugin directory in your global `opencode.json` (OpenCode Desktop reads
only the global config):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/path/to/opencode-editor-plugin"],
}
```

On Windows, backslashes must be doubled (`"C:\\path\\to\\opencode-editor-plugin"`),
or use forward slashes as above. Because the directory's `package.json` has a
`name` and `exports`, the app resolves `./gui-experimental` through them. A
published copy would be installed by package name instead.

Settings > Extensions > Plugins lists the plugin and can turn its GUI off.

## Use

1. Open a session, then press `Mod+Shift+E` or choose **Edit file** from the `+`
   menu in the side panel.
2. Search for a workspace file and pick it.
3. Edit the text. **Save** or `Mod+S` while the editor has focus writes it;
   **Reload** (the circular arrow) discards the draft after confirming and reads
   the file again. Both work in the wide and narrow layouts.
4. If the file changed on disk since you started editing, **Save** asks whether
   to overwrite the file or reload it.
5. If the file may not be valid UTF-8 (it contains replacement characters or
   the server reports a non-UTF-8 charset), the first save asks for
   confirmation because the file is written back as UTF-8.

`Tab` inserts a tab in tab-indented files and two spaces otherwise. `Escape`
moves focus out of the editor.

The first edit makes the tab permanent. Until then it is a preview tab, and the
next file you pick replaces it.

Drafts live in memory. An unsaved edit survives closing and reopening its tab in
the same window, and moving between the wide and narrow layouts, but not an app
restart. The narrow view keeps its open file while you visit the conversation.

## How it works

- File content comes from the session screen's `Files` model (`sync`, `get`,
  `search`, `resolve`, `absolute`, `unwatch`).
- Saves call the session server's `experimental.file.write`
  (`POST /api/experimental/fs/write`) through `session.server.client`, never the
  plugin's own client. The write is location-relative to the workspace root.
- Before writing, the plugin reloads the file (`sync({ force: true })`) and
  compares it with the draft baseline. A difference opens the overwrite/reload
  dialog instead of silently losing either side. After the dialogs, it reads the
  file once more and repeats the decision if it changed again.
- Conflict detection is best-effort, not atomic: a write that lands between the
  final read and the save request is not detected. The write endpoint has no
  conditional/etag input.
- Saves for the same session and path are serialized, so two views cannot write
  the same file concurrently.
- After a successful write, the plugin reloads and compares the disk content
  with what it wrote. If they differ, it warns instead of overwriting again.
- Only paths that resolve inside the workspace are written. Saves are restricted
  to the workspace of the tab that started the save; if the routed session changes
  while a save is in flight, the save is aborted.
- LF, CRLF, and bare-CR files keep their original line-ending style. Mixed
  files use the dominant style; ties prefer CRLF, then LF, then CR. Files are
  edited as UTF-8 text; non-UTF-8 files and a leading BOM are not guaranteed to
  round-trip byte-for-byte. A file that may not be valid UTF-8 asks before its
  first write.

## Limits

- Plain text area: no syntax highlighting, LSP, multi-cursor, or editor undo
  history beyond the textarea's own.
- UTF-8 output; a file that may not be valid UTF-8 is editable only after a
  save confirmation. Binary files render read-only.
- No three-way merge. A conflict is resolved by overwriting or reloading.
  Conflict detection is best-effort; the experimental write endpoint cannot
  reject an unconditional write.
- The write endpoint is experimental and bypasses the agent's permission system.
  The plugin gates it to workspace paths and known text files.
- Requires a server version with the experimental file write endpoint (2.4.x).

## Layout

```
src/
  gui.tsx        default export of Plugin.define (the bundle entry)
  definition.ts  declarations shared with the setup's types
  window.tsx     setup: panel, commands, menu item, save/reload wiring
  operations.ts  save/reload state machine, testable without Solid
  save-queue.ts  per-file save serialization
  panel-view.tsx panel content: tabs on wide screens, search+editor on narrow
  editor.tsx     toolbar and textarea
  launcher.tsx   workspace file search
  tabs.ts        encoded tab ids
  drafts.ts      per-tab draft state
  file.ts        content and path helpers
  i18n/en.ts     English copy
```

# 📝 opencode-editor-plugin

![The editor panel with the file list and an open README draft](preview.png)

Edit workspace files in an editable tab in OpenCode Desktop. A third-party GUI plugin for the experimental
`@opencode/plugin/gui` API.

- **Edit file** (`Mod+Alt+E`) and a session panel menu item.
- Workspace file links in the chat open in the editor.
- Interface copy follows the app language: English and Russian catalogs.
- Debounced workspace file search.
- A soft-wrapped monospace editor with save, reload, unsaved indicators, and best-effort conflict detection.
- Dirty drafts survive an app restart; the launcher lists them and can discard them after confirming.
- Workspace-relative writes, binary-file handling, and a guard for very large files.
- A search-and-edit flow on narrow windows that shares drafts with the wide layout.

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

List the plugin directory in your global `opencode.json` (Desktop reads only the global config):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/path/to/opencode-editor-plugin"]
}
```

On Windows, double the backslashes or use forward slashes. Settings > Extensions > Plugins lists the plugin and can
turn its GUI off.

## 🚀 Use

1. Open a session, then press `Mod+Alt+E` or choose **Edit file** from the side panel's `+` menu.
2. Pick a workspace file. While a query runs, the list shows **Searching…**; pressing Enter then opens the first
   result once that search settles.
3. Edit; **Save** / `Mod+S` writes the file, **Reload** discards the draft after confirming. The two cannot overlap.
4. An outlined pencil marks a saved tab, a filled pencil an unsaved draft. Closing the tab keeps the draft and shows a
   toast; reopening restores it. Drafts are written to plugin storage after a short pause, so they come back after an
   app restart, and the launcher lists them above the file tree.
5. If the file changed on disk, **Save** offers overwrite or reload. A first save of a file that may not be valid UTF-8
   asks for confirmation and writes it back as UTF-8.
6. Files over about 200,000 characters stay out of the textarea until you choose **Load anyway**.

The list stays beside the editor while you switch files. The sidebar button shows or hides it; drag the divider to
resize it, or double-click it for the default width. On a narrow window the panel keeps the search-and-edit flow.

The **Edit file** tab is a transient launcher: the next file replaces it, and closing the last file tab closes the
panel. Clicking a workspace file path in a message opens it in the editor instead of the built-in file view. A bare name such
as `window.tsx` opens the one file that ends with it; several matches show the app's own picker. Line numbers such as
`file.ts:42`, `file.ts:12-20`, or `file.ts#L10` select those lines and scroll to them. Links outside the workspace, to HTML, and to
images, PDFs, archives, and other binary formats keep their usual viewer, as do files picked outside messages (command
palette, terminal).

A preview tab is italic until the first edit keeps it; a missing file is struck through. Long lines soft-wrap to
the panel width instead of scrolling sideways. `Tab` inserts the detected indent, and `Escape` leaves the editor.

## ⌨️ Keys

| Action | Shortcut |
| --- | --- |
| Open the file picker | `Mod+Alt+E` |
| Save the active file | `Mod+S` |
| Indent in the editor | `Tab` |
| Leave the editor | `Escape` |

`Mod` is `Cmd` on macOS and `Ctrl` elsewhere. The picker also opens from the session panel's `+` menu. File list and
editor toolbar actions have no dedicated shortcuts: use the sidebar button to toggle the list and drag the divider to
resize it.

## ⚠️ Behavior and caveats

- **Drafts** live in memory for tab switches and in plugin storage for restarts. Memory keeps up to 20 drafts or ~10 MB,
  oldest clean first; storage keeps up to 20 dirty drafts or ~2 MB per workspace. Dirty and in-flight drafts are kept; a
  one-time warning appears when memory cannot make room. A save or reload deletes the stored copy it covered; a draft
  another session has with different text is kept. **Discard all** in the restore banner removes the restored drafts
  after confirming; drafts typed in this run and drafts with a save in flight are kept. If storage fails, the editor
  keeps working in memory and shows one warning. If storage holds drafts written by a newer version of the plugin, this
  run keeps changes in memory and does not overwrite them. Stored drafts are the text you typed, kept in OpenCode's local plugin
  storage; they are not encrypted or uploaded. Edits to files that normally hold secrets (`.env`, keys) are stored the
  same way while they are unsaved; save, reload, or discard the draft to remove the stored copy.
- **Watches** run only while an editor view for the file is mounted, and are reference-counted per workspace and path.
- **Saves** use the session server's `experimental.file.write` (`POST /api/experimental/fs/write`), are serialized per
  server, workspace, root, and path, and stay inside the workspace of the tab that started them.
- **Conflicts** are detected by reading the file again before writing. This is best-effort, not atomic: the endpoint has
  no etag/precondition, so a write landing between the final read and the save is missed.
- **Paths** are workspace-relative; `..`, absolute, and `file://` paths outside the workspace are rejected. Symlinks
  are not resolved, so this is not a symlink-safe sandbox.
- **Line endings** (LF, CRLF, bare CR) are preserved; mixed files use the dominant style. A leading BOM is dropped on
  save, and non-UTF-8 bytes are not guaranteed to round-trip.
- **Limitations**: plain textarea (no syntax highlighting, LSP, or multi-cursor), no three-way merge, and no
  cancellable dirty-close prompt. The experimental write endpoint bypasses agent permissions. Requires a 2.5.x server.

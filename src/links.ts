import type { Files, Link } from "@opencode/plugin/gui"
import { fileName, workspacePath, type LineSelection } from "./file"

/** Formats a textarea cannot show. Links to them stay with the host's own viewers. */
const BINARY_EXTENSIONS = new Set(
  (
    "png jpg jpeg gif webp bmp ico avif tif tiff heic pdf zip gz tgz bz2 xz 7z rar tar jar war class exe dll so " +
    "dylib bin dat o a lib wasm woff woff2 ttf otf eot mp3 mp4 m4a wav ogg flac mov avi mkv webm doc docx xls xlsx " +
    "ppt pptx sqlite db pyc " +
    // Not binary, but the host previews these in its browser pane.
    "html htm"
  ).split(" "),
)

/** `file.ts:12`, `file.ts:12:5`, and `file.ts:12-20`, as agents write them. */
const LINE_SUFFIX = /(:\d+(-\d+)?){1,2}$/
/** Two characters or more, so a Windows drive letter is not mistaken for a scheme. */
const SCHEME = /^[a-z][a-z0-9+.-]+:/i
const ABSOLUTE = /^([\\/]|[a-z]:)/i

const decode = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** Collapses `.` and `..` in a relative path; undefined when it climbs above the workspace root. */
function collapse(path: string) {
  const parts: string[] = []

  for (const part of path.split(/[\\/]/)) {
    if (part === "" || part === ".") continue

    if (part !== "..") parts.push(part)
    else if (parts.pop() === undefined) return undefined
  }

  return parts.join("/")
}

/** The line numbers a message link ends with, in any of the forms the host's own file view accepts. */
function hrefSelection(href: string): LineSelection | undefined {
  const bare = href.trim()
  const hash = /#L(\d+)(?:-L?(\d+))?$/i.exec(bare)

  if (hash) return { start: Number(hash[1]), end: Number(hash[2] ?? hash[1]) }

  const colon = /:(\d+)(?:-(\d+)|:(\d+))?$/.exec(bare)

  if (!colon) return undefined

  const start = Number(colon[1])
  const column = colon[3] === undefined ? undefined : { column: Number(colon[3]) }

  return { start, end: Number(colon[2] ?? start), ...column }
}

/** The href as a path, without the anchor, line number, or URL escaping that text links carry. */
function hrefPath(href: string) {
  const bare = href.trim().replace(/#.*$/, "").replace(LINE_SUFFIX, "")

  // `file://` links are left to the host's resolver, which decodes them.
  if (/^file:/i.test(bare)) return bare

  return SCHEME.test(bare) ? undefined : decode(bare)
}

export interface LinkTarget {
  readonly path: string
  /** A relative path from a message, which may name only the tail of the real one, such as a bare file name. */
  readonly partial: boolean
  /** The lines to show once the file is open. */
  readonly selection?: LineSelection
}

/** The workspace file a link in a message points to, or undefined when the editor should not handle it. */
export function linkTarget(link: Link, files: Pick<Files, "resolve" | "absolute">): LinkTarget | undefined {
  // Messages send a bare href. The palette, terminal, and composer chips mark theirs `exact`, previews the agent opens
  // are `background`, and `origin` names another plugin's item. All of those keep the host's views.
  if (link.origin !== undefined || link.exact || link.background) return undefined

  const href = hrefPath(link.href)

  // A trailing separator names a directory. `~` and network shares are for the host, which knows the home folder and
  // must not make the server connect to another machine.
  if (!href || /[\\/]$/.test(href) || /^(~|[\\/]{2})/.test(href)) return undefined

  const literal = SCHEME.test(href) || ABSOLUTE.test(href)
  const relative = literal ? href : collapse(link.base ? `${link.base}/${href}` : href)

  if (!relative) return undefined

  const path = workspacePath(files, relative)

  if (!path) return undefined

  const name = fileName(path)
  const dot = name.lastIndexOf(".")

  if (dot !== -1 && BINARY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())) return undefined

  return { path, partial: !literal && !link.base, selection: hrefSelection(link.href) }
}

type Lookup = Pick<Files, "search" | "exists">

/** Workspace files that are the path or end with it, as the host's own file links match them. */
async function matches(files: Lookup, path: string) {
  const results = await files.search(path, { limit: 200 }).catch(() => [])

  return results.filter((file) => file === path || file.endsWith(`/${path}`))
}

const exists = (files: Lookup, path: string) => files.exists(path).catch(() => false)

export async function linkExists(files: Lookup, target: LinkTarget) {
  if (target.partial && (await matches(files, target.path)).length > 0) return true

  // The search index skips ignored files such as `.env`.
  return exists(files, target.path)
}

/** The one file to open; undefined when several match or none exists, which the host reports better. */
export async function linkFile(files: Lookup, target: LinkTarget) {
  if (target.partial) {
    const found = await matches(files, target.path)

    if (found.includes(target.path)) return target.path
    if (found.length > 0) return found.length === 1 ? found[0] : undefined
  }

  return (await exists(files, target.path)) ? target.path : undefined
}

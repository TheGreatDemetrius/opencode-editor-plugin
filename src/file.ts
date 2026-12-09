import type { FileContent, Files } from "@opencode/plugin/gui"

export function textOf(content: FileContent | undefined) {
  return content?.type === "text" ? content.content : undefined
}

/** Whether a file state or the file model's missing flag says the file no longer exists. */
export function isFileMissing(state: { notFound?: boolean } | undefined, missing: boolean) {
  return state?.notFound === true || missing
}

/** Resolves a picked path and returns it only when it stays inside the workspace. */
export function workspacePath(file: Pick<Files, "resolve" | "absolute">, path: string) {
  const resolved = file.resolve(path)

  return file.absolute(resolved) ? undefined : resolved
}

export function normalizeNewlines(text: string) {
  return text.replace(/\r\n?/g, "\n")
}

export type LineEnding = "\n" | "\r\n" | "\r"

export function detectLineEnding(text: string): LineEnding {
  let crlf = 0
  let lf = 0
  let cr = 0

  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)

    if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) {
        crlf++
        index++
      } else {
        cr++
      }
    } else if (code === 10) {
      lf++
    }
  }

  // Ties prefer CRLF, then LF, then CR. A file with no line ending uses LF.
  if (crlf > 0 && crlf >= lf && crlf >= cr) return "\r\n"
  if (lf > 0 && lf >= cr) return "\n"
  if (cr > 0) return "\r"

  return "\n"
}

export function applyLineEnding(text: string, ending: LineEnding) {
  const normalized = normalizeNewlines(text)

  if (ending === "\r\n") return normalized.replace(/\n/g, "\r\n")
  if (ending === "\r") return normalized.replace(/\n/g, "\r")

  return normalized
}

/**
 * Whether reading the file as UTF-8 may have changed its bytes.
 * Replacement characters indicate the server already lost bytes; a distinct text can legitimately contain U+FFFD, so
 * this warns once rather than refusing the save. A non-UTF-8 charset means the text may look fine but write back as
 * different bytes. A leading BOM never reaches here: the host's decoder strips it, so saving drops it (see README).
 */
export function encodingRisk(text: string, mimeType?: string) {
  if (text.includes("\uFFFD")) return true
  if (!mimeType) return false

  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(mimeType)?.[1]?.toLowerCase()

  if (!charset) return false

  return !["utf-8", "utf8", "us-ascii", "ascii"].includes(charset)
}

const indentStyle = (indent: string): "\t" | "  " => (indent.includes("\t") ? "\t" : "  ")

/**
 * Infers the file's indent style from its indented lines. Comment-continuation lines (`* ...`) and whitespace-only
 * lines carry alignment rather than indentation, so they are skipped. Code-looking lines decide when there are any;
 * otherwise every indented line votes, and the majority wins. A file with no usable line uses two spaces.
 */
export function detectIndent(text: string): "\t" | "  " {
  const code = { tab: 0, space: 0 }
  const all = { tab: 0, space: 0 }

  for (const line of text.split("\n")) {
    const match = /^[ \t]+/.exec(line)

    if (!match) continue

    const rest = line.slice(match[0].length).trimStart()

    if (!rest) continue
    if (/^\*/.test(rest)) continue

    const style = indentStyle(match[0])

    all[style === "\t" ? "tab" : "space"] += 1

    if (/^(\/\/|\/\*|\*\/)/.test(rest)) continue

    code[style === "\t" ? "tab" : "space"] += 1
  }

  const tally = code.tab + code.space > 0 ? code : all

  return tally.tab > tally.space ? "\t" : "  "
}

/** The size above which the editor asks before loading a text file into the textarea. */
export const LARGE_FILE_THRESHOLD = 200_000

/**
 * The size the large-file threshold compares: the server's on-disk byte size when it reports one, otherwise the text
 * length in UTF-16 code units. Text content keeps its bytes as a string, so the fallback is the unit the README calls
 * characters (exact for BMP text, two per astral character).
 */
export function fileSize(content: FileContent | undefined) {
  if (!content) return undefined
  if (content.size !== undefined) return content.size

  return content.content.length
}

export function isLargeFile(content: FileContent | undefined, threshold = LARGE_FILE_THRESHOLD) {
  const size = fileSize(content)

  return size !== undefined && size > threshold
}

/** Whether the editor withholds a large file until the user asks for it. */
export function tooLargeToLoad(
  content: FileContent | undefined,
  loadAnyway: boolean,
  threshold = LARGE_FILE_THRESHOLD,
) {
  return !loadAnyway && isLargeFile(content, threshold)
}

/** The 1-based lines a link such as `file.ts:12-20` names, and the column of `file.ts:12:5`. */
export interface LineSelection {
  readonly start: number
  readonly end: number
  readonly column?: number
}

/** The textarea offsets of those lines in LF text; numbers past the end of the file or line are clamped. */
export function selectionOffsets(text: string, selection: LineSelection) {
  const lines = text.split("\n")
  const clamp = (line: number) => Math.min(Math.max(line, 1), lines.length) - 1
  const offset = (index: number) => lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0)
  const first = clamp(Math.min(selection.start, selection.end))
  const last = clamp(Math.max(selection.start, selection.end))

  // A column places the caret; lines are selected whole.
  if (selection.column !== undefined) {
    const caret = offset(first) + Math.min(Math.max(selection.column - 1, 0), lines[first]!.length)

    return { start: caret, end: caret }
  }

  return { start: offset(first), end: offset(last) + lines[last]!.length }
}

export function formatBytes(size: number | undefined) {
  if (size === undefined) return ""
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  if (size >= 1024) return `${Math.ceil(size / 1024)} KB`

  return `${size} B`
}

export function formatSize(content: FileContent | undefined) {
  return formatBytes(fileSize(content))
}

export function fileName(path: string) {
  const parts = path.split(/[\\/]/)

  return parts[parts.length - 1] || path
}

export function folderOf(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))

  return index === -1 ? "" : path.slice(0, index)
}

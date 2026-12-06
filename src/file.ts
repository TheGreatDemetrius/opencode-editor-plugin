import type { FileContent } from "@opencode/plugin/gui"

export function textOf(content: FileContent | undefined) {
  return content?.type === "text" ? content.content : undefined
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
 * Replacement characters indicate the server already lost bytes; a non-UTF-8
 * charset means the text may look fine but write back as different bytes.
 */
export function encodingRisk(text: string, mimeType?: string) {
  if (text.includes("\uFFFD")) return true
  if (!mimeType) return false

  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(mimeType)?.[1]?.toLowerCase()

  if (!charset) return false

  return !["utf-8", "utf8", "us-ascii", "ascii"].includes(charset)
}

export function detectIndent(text: string): "\t" | "  " {
  for (const line of text.split("\n")) {
    const match = line.match(/^[ \t]+/)

    if (match) return match[0].startsWith("\t") ? "\t" : "  "
  }

  return "  "
}

export function fileName(path: string) {
  const parts = path.split(/[\\/]/)

  return parts[parts.length - 1] || path
}

export function folderOf(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))

  return index === -1 ? "" : path.slice(0, index)
}

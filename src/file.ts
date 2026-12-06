import type { FileContent } from "@opencode/plugin/gui"

export function textOf(content: FileContent | undefined) {
  return content?.type === "text" ? content.content : undefined
}

export function normalizeNewlines(text: string) {
  return text.replace(/\r\n?/g, "\n")
}

export function detectLineEnding(text: string): "\n" | "\r\n" {
  const crlf = text.split("\r\n").length - 1
  const lf = text.split("\n").length - 1 - crlf

  return crlf > lf ? "\r\n" : "\n"
}

export function applyLineEnding(text: string, ending: "\n" | "\r\n") {
  const normalized = normalizeNewlines(text)

  return ending === "\r\n" ? normalized.replace(/\n/g, "\r\n") : normalized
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

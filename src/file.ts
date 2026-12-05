import type { FileContent } from "@opencode/plugin/gui"

export function textOf(content: FileContent | undefined) {
  return content?.type === "text" ? content.content : undefined
}

export function fileName(path: string) {
  const parts = path.split(/[\\/]/)

  return parts[parts.length - 1] || path
}

export function folderOf(path: string) {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))

  return index === -1 ? "" : path.slice(0, index)
}

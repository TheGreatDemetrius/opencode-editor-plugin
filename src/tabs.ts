export const LAUNCHER = "launcher"

const PREFIX = "file:"

export function fileTabId(path: string) {
  return `${PREFIX}${encodeURIComponent(path)}`
}

export function decodeFileTab(id: string) {
  if (!id.startsWith(PREFIX)) return undefined

  try {
    return decodeURIComponent(id.slice(PREFIX.length)) || undefined
  } catch {
    return undefined
  }
}

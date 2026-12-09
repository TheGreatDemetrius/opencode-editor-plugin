import { describe, expect, test } from "bun:test"
import { linkExists, linkFile, linkTarget } from "./links"

const files = {
  resolve: (path: string) => path.replace(/^file:\/\//, "").replace(/^\/repo\//, ""),
  absolute: (path: string) => path.startsWith("/") || /^[a-z]:/i.test(path),
}

type Extra = { base?: string; exact?: boolean; origin?: string; background?: boolean }

const target = (href: string, extra: Extra = {}) => linkTarget({ href, ...extra }, files)?.path

const workspace = (indexed: string[], ignored: string[] = []) => ({
  search: async (query: string) => indexed.filter((path) => path.includes(query)),
  exists: async (path: string) => indexed.includes(path) || ignored.includes(path),
})

describe("linkTarget", () => {
  test("accepts workspace paths in the forms messages use", () => {
    expect(target("src/a.ts")).toBe("src/a.ts")
    expect(target("./src/a.ts")).toBe("src/a.ts")
    expect(target("/repo/src/a.ts")).toBe("src/a.ts")
    expect(target("file:///repo/src/a.ts")).toBe("src/a.ts")
    expect(target("Makefile")).toBe("Makefile")
    expect(target("my%20notes.md")).toBe("my notes.md")
    expect(target("100%.md")).toBe("100%.md")
  })

  test("drops line numbers and anchors", () => {
    expect(target("src/a.ts:12")).toBe("src/a.ts")
    expect(target("src/a.ts:12:5")).toBe("src/a.ts")
    expect(target("src/a.ts:12-20")).toBe("src/a.ts")
    expect(target("Makefile:3")).toBe("Makefile")
    expect(target("README.md#usage")).toBe("README.md")
    expect(target("src/a.ts#L10-L20")).toBe("src/a.ts")
  })

  test("leaves the palette, terminal, chips, and agent previews to the host", () => {
    expect(target("a.ts", { exact: true })).toBeUndefined()
    expect(target("a.ts", { background: true })).toBeUndefined()
  })

  test("reads the lines a link names", () => {
    const lines = (href: string) => linkTarget({ href }, files)?.selection

    expect(lines("a.ts")).toBeUndefined()
    expect(lines("a.ts#usage")).toBeUndefined()
    expect(lines("a.ts:12")).toEqual({ start: 12, end: 12 })
    expect(lines("a.ts:12:5")).toEqual({ start: 12, end: 12, column: 5 })
    expect(lines("a.ts:12-20")).toEqual({ start: 12, end: 20 })
    expect(lines("a.ts#L10")).toEqual({ start: 10, end: 10 })
    expect(lines("a.ts#L10-L20")).toEqual({ start: 10, end: 20 })
  })

  test("marks only a relative path from a message as partial", () => {
    expect(linkTarget({ href: "a.ts" }, files)?.partial).toBe(true)
    expect(linkTarget({ href: "/repo/a.ts" }, files)?.partial).toBe(false)
    expect(linkTarget({ href: "a.ts", base: "docs" }, files)?.partial).toBe(false)
  })

  test("resolves a relative link against the directory it was written in", () => {
    expect(target("guide.md", { base: "docs" })).toBe("docs/guide.md")
    expect(target("../README.md", { base: "docs" })).toBe("README.md")
    expect(target("/repo/a.ts", { base: "docs" })).toBe("a.ts")
  })

  test("leaves links outside the workspace to others", () => {
    expect(target("https://example.com/a.ts")).toBeUndefined()
    expect(target("mailto:a@example.com")).toBeUndefined()
    expect(target("/etc/passwd")).toBeUndefined()
    expect(target("C:\\other\\a.ts")).toBeUndefined()
    expect(target("../a.ts")).toBeUndefined()
    expect(target("../../a.ts", { base: "docs" })).toBeUndefined()
  })

  test("leaves anchors, directories, binary files, and other plugins' items", () => {
    expect(target("#usage")).toBeUndefined()
    expect(target("")).toBeUndefined()
    expect(target("src/")).toBeUndefined()
    expect(target("~/a.ts")).toBeUndefined()
    expect(target("//host/share/a.ts")).toBeUndefined()
    expect(target("report.html")).toBeUndefined()
    expect(target("logo.PNG")).toBeUndefined()
    expect(target("docs/spec.pdf:1")).toBeUndefined()
    expect(target("a.ts", { origin: "review" })).toBeUndefined()
  })
})

describe("linkFile", () => {
  const partial = (path: string) => ({ path, partial: true })

  test("finds a file named by the tail of its path", async () => {
    const tree = workspace(["src/window.tsx", "src/old-window.tsx"])

    expect(await linkFile(tree, partial("window.tsx"))).toBe("src/window.tsx")
    expect(await linkExists(tree, partial("window.tsx"))).toBe(true)
  })

  test("prefers the literal path and leaves an ambiguous name to the host", async () => {
    const tree = workspace(["README.md", "docs/README.md", "a/index.ts", "b/index.ts"])

    expect(await linkFile(tree, partial("README.md"))).toBe("README.md")
    expect(await linkFile(tree, partial("index.ts"))).toBeUndefined()
    expect(await linkExists(tree, partial("index.ts"))).toBe(true)
  })

  test("opens an ignored file and rejects a missing one", async () => {
    const tree = workspace([], [".env"])

    expect(await linkFile(tree, partial(".env"))).toBe(".env")
    expect(await linkFile(tree, partial("gone.ts"))).toBeUndefined()
    expect(await linkExists(tree, partial("gone.ts"))).toBe(false)
  })
})

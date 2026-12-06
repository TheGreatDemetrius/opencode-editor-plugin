import { describe, expect, test } from "bun:test"
import { decodeFileTab, fileTabId, LAUNCHER } from "./tabs"

describe("fileTabId", () => {
  test("encodes path separators", () => {
    expect(fileTabId("src/file.ts")).toBe("file:src%2Ffile.ts")
  })

  test("encodes spaces and reserved characters", () => {
    expect(fileTabId("a b/c+d.ts")).toBe("file:a%20b%2Fc%2Bd.ts")
  })

  test("encodes non-ASCII paths", () => {
    expect(fileTabId("日本語/ファイル.ts")).toBe("file:%E6%97%A5%E6%9C%AC%E8%AA%9E%2F%E3%83%95%E3%82%A1%E3%82%A4%E3%83%AB.ts")
  })
})

describe("decodeFileTab", () => {
  test("round-trips a POSIX path", () => {
    expect(decodeFileTab(fileTabId("src/file.ts"))).toBe("src/file.ts")
  })

  test("round-trips a Windows path", () => {
    expect(decodeFileTab(fileTabId("src\\file.ts"))).toBe("src\\file.ts")
  })

  test("round-trips a path with spaces and reserved characters", () => {
    expect(decodeFileTab(fileTabId("a b/c+d.ts"))).toBe("a b/c+d.ts")
  })

  test("round-trips a non-ASCII path", () => {
    expect(decodeFileTab(fileTabId("日本語/ファイル.ts"))).toBe("日本語/ファイル.ts")
  })

  test("rejects another tab id", () => {
    expect(decodeFileTab(LAUNCHER)).toBeUndefined()
  })

  test("rejects an empty file id", () => {
    expect(decodeFileTab("file:")).toBeUndefined()
  })

  test("rejects malformed percent encoding", () => {
    expect(decodeFileTab("file:%E0%A4%A")).toBeUndefined()
  })
})

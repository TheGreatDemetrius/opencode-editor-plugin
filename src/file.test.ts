import { describe, expect, test } from "bun:test"
import type { FileContent } from "@opencode/plugin/gui"
import {
  applyLineEnding,
  detectIndent,
  detectLineEnding,
  encodingRisk,
  fileName,
  folderOf,
  normalizeNewlines,
  textOf,
} from "./file"

describe("textOf", () => {
  test("returns text content", () => {
    const content: FileContent = { type: "text", content: "hello" }

    expect(textOf(content)).toBe("hello")
  })

  test("returns undefined for binary content", () => {
    const content: FileContent = { type: "binary", content: "", bytes: new Uint8Array() }

    expect(textOf(content)).toBeUndefined()
  })

  test("returns undefined for a missing state", () => {
    expect(textOf(undefined)).toBeUndefined()
  })
})

describe("normalizeNewlines", () => {
  test("normalizes CRLF to LF", () => {
    expect(normalizeNewlines("a\r\nb")).toBe("a\nb")
  })

  test("normalizes mixed endings to LF", () => {
    expect(normalizeNewlines("a\r\nb\nc\rd")).toBe("a\nb\nc\nd")
  })

  test("leaves LF text unchanged", () => {
    expect(normalizeNewlines("a\nb")).toBe("a\nb")
  })

  test("normalizes a bare CR to LF internally", () => {
    expect(normalizeNewlines("a\rb")).toBe("a\nb")
  })
})

describe("detectLineEnding", () => {
  test("detects CRLF when it is the majority", () => {
    expect(detectLineEnding("a\r\nb\r\nc\n")).toBe("\r\n")
  })

  test("detects LF when it is the majority", () => {
    expect(detectLineEnding("a\nb\nc\r\n")).toBe("\n")
  })

  test("detects CR when it is the majority", () => {
    expect(detectLineEnding("a\rb\rc\n")).toBe("\r")
  })

  test("prefers CRLF on a CRLF/LF tie", () => {
    expect(detectLineEnding("a\r\nb\n")).toBe("\r\n")
  })

  test("prefers LF on an LF/CR tie", () => {
    expect(detectLineEnding("a\nb\rc")).toBe("\n")
  })

  test("prefers CRLF on a CRLF/CR tie", () => {
    expect(detectLineEnding("a\r\nb\rc")).toBe("\r\n")
  })

  test("prefers CRLF when all three styles tie", () => {
    expect(detectLineEnding("a\r\nb\nc\rd")).toBe("\r\n")
  })

  test("defaults to LF when there are no newlines", () => {
    expect(detectLineEnding("a")).toBe("\n")
  })

  test("does not count the LF in CRLF twice", () => {
    expect(detectLineEnding("a\r\nb")).toBe("\r\n")
  })
})

describe("applyLineEnding", () => {
  test("restores CRLF", () => {
    expect(applyLineEnding("a\nb", "\r\n")).toBe("a\r\nb")
  })

  test("restores LF", () => {
    expect(applyLineEnding("a\r\nb", "\n")).toBe("a\nb")
  })

  test("restores bare CR", () => {
    expect(applyLineEnding("a\nb", "\r")).toBe("a\rb")
  })

  test("normalizes mixed input before restoring CRLF", () => {
    expect(applyLineEnding("a\r\nb\nc", "\r\n")).toBe("a\r\nb\r\nc")
  })

  test("normalizes mixed input before restoring CR", () => {
    expect(applyLineEnding("a\r\nb\nc", "\r")).toBe("a\rb\rc")
  })

  test("does not double CR", () => {
    expect(applyLineEnding("a\r\nb", "\r\n")).toBe("a\r\nb")
  })

  test("does not leave a bare CR when restoring LF", () => {
    expect(applyLineEnding("a\rb", "\n")).toBe("a\nb")
  })
})

describe("encodingRisk", () => {
  test("flags replacement characters", () => {
    expect(encodingRisk("caf\uFFFD")).toBe(true)
  })

  test("flags a non-UTF-8 MIME charset", () => {
    expect(encodingRisk("plain", "text/plain; charset=iso-8859-1")).toBe(true)
  })

  test("allows UTF-8 and ASCII charsets", () => {
    expect(encodingRisk("plain", "text/plain; charset=utf-8")).toBe(false)
    expect(encodingRisk("plain", "text/plain; charset=US-ASCII")).toBe(false)
  })

  test("allows text with no MIME type", () => {
    expect(encodingRisk("plain")).toBe(false)
  })

  test("allows a MIME type with no charset", () => {
    expect(encodingRisk("plain", "text/plain")).toBe(false)
  })
})

describe("detectIndent", () => {
  test("detects a tab-indented file", () => {
    expect(detectIndent("\tconst x = 1")).toBe("\t")
  })

  test("detects two-space indentation", () => {
    expect(detectIndent("  const x = 1")).toBe("  ")
  })

  test("uses two spaces for four-space indentation today", () => {
    expect(detectIndent("    const x = 1")).toBe("  ")
  })

  test("looks past unindented lines", () => {
    expect(detectIndent("const x = 1\n\tconst y = 2")).toBe("\t")
  })

  test("defaults to two spaces without indentation", () => {
    expect(detectIndent("const x = 1")).toBe("  ")
  })

  test("defaults to two spaces for empty text", () => {
    expect(detectIndent("")).toBe("  ")
  })

  test("uses the first indented line today", () => {
    expect(detectIndent("/**\n * A doc comment.\n */\n\tconst x = 1")).toBe("  ")
  })

  test.todo("skips comment continuation lines (Phase 3.3)")
  test.todo("ignores whitespace-only lines (Phase 3.3)")
})

describe("fileName", () => {
  test("handles POSIX paths", () => {
    expect(fileName("src/file.ts")).toBe("file.ts")
  })

  test("handles Windows paths", () => {
    expect(fileName("src\\file.ts")).toBe("file.ts")
  })

  test("handles a bare filename", () => {
    expect(fileName("file.ts")).toBe("file.ts")
  })

  test("handles an absolute POSIX path", () => {
    expect(fileName("/a/b/c.ts")).toBe("c.ts")
  })
})

describe("folderOf", () => {
  test("handles POSIX paths", () => {
    expect(folderOf("src/file.ts")).toBe("src")
  })

  test("handles Windows paths", () => {
    expect(folderOf("src\\file.ts")).toBe("src")
  })

  test("handles a bare filename", () => {
    expect(folderOf("file.ts")).toBe("")
  })

  test("handles an absolute POSIX path", () => {
    expect(folderOf("/a/b")).toBe("/a")
  })

  test("handles an absolute Windows path", () => {
    expect(folderOf("C:\\a\\b")).toBe("C:\\a")
  })
})

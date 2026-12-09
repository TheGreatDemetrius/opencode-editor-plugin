import { describe, expect, test } from "bun:test"
import type { FileContent } from "@opencode/plugin/gui"
import {
  applyLineEnding,
  detectIndent,
  detectLineEnding,
  encodingRisk,
  fileName,
  fileSize,
  folderOf,
  formatSize,
  isFileMissing,
  isLargeFile,
  LARGE_FILE_THRESHOLD,
  normalizeNewlines,
  selectionOffsets,
  textOf,
  tooLargeToLoad,
  workspacePath,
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

describe("isFileMissing", () => {
  test("reports a notFound state", () => {
    expect(isFileMissing({ notFound: true }, false)).toBe(true)
  })

  test("reports the file model's missing flag", () => {
    expect(isFileMissing(undefined, true)).toBe(true)
  })

  test("keeps an existing file when neither says it is missing", () => {
    expect(isFileMissing({ notFound: false }, false)).toBe(false)
  })
})

describe("workspacePath", () => {
  const file = {
    resolve: (path: string) => (path.startsWith("/") ? path : `src/${path}`),
    absolute: (path: string) => path.startsWith("/"),
  }

  test("returns a path that stays inside the workspace", () => {
    expect(workspacePath(file, "a.ts")).toBe("src/a.ts")
  })

  test("rejects a path that resolves outside the workspace", () => {
    expect(workspacePath(file, "/etc/passwd")).toBeUndefined()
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

  test("skips comment-continuation lines when choosing the indent", () => {
    expect(detectIndent("/**\n * A doc comment.\n */\n\tconst x = 1")).toBe("\t")
  })

  test("ignores whitespace-only lines", () => {
    expect(detectIndent("  \n\t\n        \n  const x = 1")).toBe("  ")
  })

  test("counts a tab after leading alignment spaces as a tab", () => {
    expect(detectIndent("  \tconst x = 1\n\tconst y = 2")).toBe("\t")
  })

  test("uses the majority style in a mixed file", () => {
    expect(detectIndent("\tconst a = 1\n\tconst b = 2\n  const c = 3")).toBe("\t")
    expect(detectIndent("  const a = 1\n  const b = 2\n\tconst c = 3")).toBe("  ")
  })

  test("keeps two spaces for a four-space file", () => {
    expect(detectIndent("    const a = 1\n        const b = 2")).toBe("  ")
  })

  test("prefers code lines over comment lines", () => {
    expect(detectIndent("  // one\n  // two\n  // three\n\tconst x = 1")).toBe("\t")
  })

  test("falls back to the majority when every indented line is a comment", () => {
    expect(detectIndent("\t// one\n\t// two\n  // three")).toBe("\t")
  })
})

describe("file size", () => {
  const text = (content: string, size?: number): FileContent => ({ type: "text", content, size })

  test("prefers the server-reported size", () => {
    expect(fileSize(text("short", LARGE_FILE_THRESHOLD + 1))).toBe(LARGE_FILE_THRESHOLD + 1)
  })

  test("falls back to the text length", () => {
    expect(fileSize(text("abcd"))).toBe(4)
  })

  test("handles a missing file", () => {
    expect(fileSize(undefined)).toBeUndefined()
  })

  test("keeps a file at the threshold editable without asking", () => {
    expect(isLargeFile(text("x".repeat(LARGE_FILE_THRESHOLD)))).toBe(false)
    expect(isLargeFile(text("x".repeat(LARGE_FILE_THRESHOLD + 1)))).toBe(true)
  })

  test("withholds a large file until the user asks for it", () => {
    const content = text("x", LARGE_FILE_THRESHOLD + 1)

    expect(tooLargeToLoad(content, false)).toBe(true)
    expect(tooLargeToLoad(content, true)).toBe(false)
  })

  test("formats sizes for the notice", () => {
    expect(formatSize(text("x", 512))).toBe("512 B")
    expect(formatSize(text("x", 2048))).toBe("2 KB")
    expect(formatSize(text("x", 2 * 1024 * 1024))).toBe("2.0 MB")
  })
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

describe("selectionOffsets", () => {
  const text = "one\ntwo\n\nfour"

  test("selects whole lines", () => {
    expect(selectionOffsets(text, { start: 2, end: 2 })).toEqual({ start: 4, end: 7 })
    expect(selectionOffsets(text, { start: 4, end: 2 })).toEqual({ start: 4, end: 13 })
    expect(selectionOffsets(text, { start: 3, end: 3 })).toEqual({ start: 8, end: 8 })
  })

  test("places the caret at a column", () => {
    expect(selectionOffsets(text, { start: 2, end: 2, column: 2 })).toEqual({ start: 5, end: 5 })
    expect(selectionOffsets(text, { start: 2, end: 2, column: 99 })).toEqual({ start: 7, end: 7 })
  })

  test("clamps to the file", () => {
    expect(selectionOffsets(text, { start: 0, end: 0 })).toEqual({ start: 0, end: 3 })
    expect(selectionOffsets(text, { start: 99, end: 99 })).toEqual({ start: 9, end: 13 })
    expect(selectionOffsets("", { start: 5, end: 5 })).toEqual({ start: 0, end: 0 })
  })
})

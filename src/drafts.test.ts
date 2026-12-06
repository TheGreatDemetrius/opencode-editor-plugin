import { describe, expect, test } from "bun:test"
import type { MountedSession } from "@opencode/plugin/gui"
import { draftKey } from "./drafts"

const session = (key: string, directory: string) => ({ key, directory }) as MountedSession

describe("draftKey", () => {
  test("includes the session key, directory, and tab id", () => {
    expect(draftKey(session("server\nsession", "/work"), "file:a.ts")).toBe(
      "server\nsession\n/work\nfile:a.ts",
    )
  })

  test("separates the same session key in different directories", () => {
    expect(draftKey(session("server\nsession", "/one"), "file:a.ts")).not.toBe(
      draftKey(session("server\nsession", "/two"), "file:a.ts"),
    )
  })

  test("separates different sessions", () => {
    expect(draftKey(session("server\none", "/work"), "file:a.ts")).not.toBe(
      draftKey(session("server\ntwo", "/work"), "file:a.ts"),
    )
  })

  test("separates different tabs", () => {
    expect(draftKey(session("server\nsession", "/work"), "file:a.ts")).not.toBe(
      draftKey(session("server\nsession", "/work"), "file:b.ts"),
    )
  })
})

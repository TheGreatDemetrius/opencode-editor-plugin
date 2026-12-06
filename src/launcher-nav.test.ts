import { describe, expect, test } from "bun:test"
import { initialHighlight, moveHighlight, selectedHighlight } from "./launcher-nav"

const results = ["a.ts", "b.ts", "c.ts"]

describe("initialHighlight", () => {
  test("highlights the first result", () => {
    expect(initialHighlight(results)).toBe("a.ts")
  })

  test("yields nothing for an empty result list", () => {
    expect(initialHighlight([])).toBeUndefined()
  })
})

describe("moveHighlight", () => {
  test("starts at the first result when moving down without a highlight", () => {
    expect(moveHighlight(results, undefined, 1)).toBe("a.ts")
  })

  test("starts at the last result when moving up without a highlight", () => {
    expect(moveHighlight(results, undefined, -1)).toBe("c.ts")
  })

  test("moves one row from the current highlight", () => {
    expect(moveHighlight(results, "a.ts", 1)).toBe("b.ts")
    expect(moveHighlight(results, "c.ts", -1)).toBe("b.ts")
  })

  test("never leaves the list", () => {
    expect(moveHighlight(results, "c.ts", 1)).toBe("c.ts")
    expect(moveHighlight(results, "a.ts", -1)).toBe("a.ts")
  })

  test("treats a stale highlight as no highlight", () => {
    expect(moveHighlight(results, "gone.ts", 1)).toBe("a.ts")
  })

  test("yields nothing for an empty result list", () => {
    expect(moveHighlight([], undefined, 1)).toBeUndefined()
    expect(moveHighlight([], undefined, -1)).toBeUndefined()
  })
})

describe("selectedHighlight", () => {
  test("keeps the current highlight", () => {
    expect(selectedHighlight(results, "b.ts")).toBe("b.ts")
  })

  test("opens the first result when nothing is highlighted", () => {
    expect(selectedHighlight(results, undefined)).toBe("a.ts")
  })

  test("falls back to the first result when the highlight is stale", () => {
    expect(selectedHighlight(["b.ts", "c.ts"], "a.ts")).toBe("b.ts")
  })

  test("yields nothing for an empty result list", () => {
    expect(selectedHighlight([], "a.ts")).toBeUndefined()
    expect(selectedHighlight([], undefined)).toBeUndefined()
  })
})

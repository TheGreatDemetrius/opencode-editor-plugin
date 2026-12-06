import { describe, expect, test } from "bun:test"
import { clampWidth, resizeWidth, SPLIT_MAX, SPLIT_MIN } from "./split"

const bounds = { min: SPLIT_MIN, max: SPLIT_MAX }

describe("clampWidth", () => {
  test("keeps a width inside the bounds", () => {
    expect(clampWidth(240, bounds)).toBe(240)
  })

  test("clamps to the narrowest width", () => {
    expect(clampWidth(40, bounds)).toBe(SPLIT_MIN)
  })

  test("clamps to the widest width", () => {
    expect(clampWidth(900, bounds)).toBe(SPLIT_MAX)
  })

  test("rounds a fractional width", () => {
    expect(clampWidth(240.6, bounds)).toBe(241)
  })
})

describe("resizeWidth", () => {
  test("a list on the start side widens as the divider moves toward the end", () => {
    expect(resizeWidth(240, 40, "start", bounds)).toBe(280)
    expect(resizeWidth(240, -40, "start", bounds)).toBe(200)
  })

  test("a list on the end side narrows as the divider moves toward the end", () => {
    expect(resizeWidth(240, 40, "end", bounds)).toBe(200)
    expect(resizeWidth(240, -40, "end", bounds)).toBe(280)
  })

  test("never leaves the bounds", () => {
    expect(resizeWidth(SPLIT_MIN, -100, "start", bounds)).toBe(SPLIT_MIN)
    expect(resizeWidth(SPLIT_MAX, -100, "end", bounds)).toBe(SPLIT_MAX)
  })

  test("mirrors the pointer's move in a right-to-left layout", () => {
    expect(resizeWidth(240, 40, "start", bounds, true)).toBe(200)
    expect(resizeWidth(240, -40, "start", bounds, true)).toBe(280)
    expect(resizeWidth(240, 40, "end", bounds, true)).toBe(280)
  })
})

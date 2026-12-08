import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { DEFAULT_PREFS, Prefs } from "./definition"

describe("definition", () => {
  test("soft-wraps the editor by default", () => {
    expect(DEFAULT_PREFS.wrap).toBe(true)
  })

  test("the default prefs decode against the schema", () => {
    expect(Schema.decodeSync(Prefs)(DEFAULT_PREFS)).toEqual(DEFAULT_PREFS)
  })
})

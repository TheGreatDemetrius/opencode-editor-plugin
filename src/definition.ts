import { Store, Plugin } from "@opencode/plugin/gui"
import { Schema } from "effect"
import en from "./i18n/en"
import ru from "./i18n/ru"

export const Prefs = Schema.Struct({
  wrap: Schema.Boolean,
  tabSize: Schema.Number,
  largeFileLimit: Schema.Number,
  /** The last file the narrow layout showed, by session scope. */
  mobilePaths: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})

export const DEFAULT_PREFS: typeof Prefs.Type = {
  // Soft wrap by default: prose files and long lines stay readable in the narrow panel without horizontal scrolling.
  wrap: true,
  tabSize: 2,
  largeFileLimit: 200_000,
}

export const definition = Plugin.define({
  i18n: { en, ru },
  stores: {
    // Loaded before setup, so `ctx.stores.prefs.value` is always available in the window.
    prefs: Store.global(Prefs, DEFAULT_PREFS),
  },
  icons: {
    pencilFilled:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"><path stroke="currentColor" stroke-linecap="square" d="M9.58301 17.9166H17.9163M17.9163 5.83325L14.1663 2.08325L2.08301 14.1666V17.9166H5.83301L17.9163 5.83325Z"/></svg>',
  },
})

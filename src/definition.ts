import { Plugin } from "@opencode/plugin/gui"
import en from "./i18n/en"

export const definition = Plugin.define({
  i18n: { en },
  icons: {
    pencilFilled:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"><path stroke="currentColor" stroke-linecap="square" d="M9.58301 17.9166H17.9163M17.9163 5.83325L14.1663 2.08325L2.08301 14.1666V17.9166H5.83301L17.9163 5.83325Z"/></svg>',
  },
})

/** The styles that decide where a textarea breaks its lines. */
const LAYOUT = [
  "box-sizing",
  "padding",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "tab-size",
  "white-space",
  "overflow-wrap",
  "word-break",
  "direction",
]

/**
 * How far down the textarea's content the character at `offset` sits. A textarea cannot report this itself, and soft
 * wrap rules out counting lines, so the text before it is laid out in a hidden copy.
 */
export function offsetTop(element: HTMLTextAreaElement, offset: number) {
  const computed = getComputedStyle(element)
  const mirror = document.createElement("div")
  const marker = document.createElement("span")

  for (const name of LAYOUT) mirror.style.setProperty(name, computed.getPropertyValue(name))

  mirror.style.position = "absolute"
  mirror.style.visibility = "hidden"
  mirror.style.width = `${element.clientWidth}px`
  mirror.textContent = element.value.slice(0, offset)
  // An empty span has no line box to measure.
  marker.textContent = "​"
  mirror.append(marker)
  document.body.append(mirror)

  const top = marker.offsetTop

  mirror.remove()

  return top
}

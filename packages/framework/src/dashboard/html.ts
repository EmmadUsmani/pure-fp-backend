const brand = Symbol("markup")

/** Text that is already HTML: `html` leaves it alone and escapes every other value it is given. */
export type Markup = { readonly [brand]: true; readonly text: string }

type Part = string | number | false | undefined | Markup | readonly Part[]

export const raw = (text: string): Markup => ({ [brand]: true, text })

const isMarkup = (part: Part): part is Markup => typeof part === "object" && !Array.isArray(part) && brand in part

const entities: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => entities[character] ?? character)

const render = (part: Part): string => {
  if (part === false || part === undefined) return ""
  if (typeof part === "string" || typeof part === "number") return escapeHtml(String(part))
  if (isMarkup(part)) return part.text
  return (part).map(render).join("")
}

/** A tagged template that escapes what it interpolates: strings, numbers and lists of them become text, `Markup` stays markup. */
export const html = (strings: TemplateStringsArray, ...parts: readonly Part[]): Markup =>
  raw(strings.reduce((text, literal, index) => text + literal + (index < parts.length ? render(parts[index]) : ""), ""))

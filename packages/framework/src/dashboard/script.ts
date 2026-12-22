/** The dashboard works without this script; it only saves a click: filters apply on change and the timeline can open every payload at once. */
export const script = `
for (const field of document.querySelectorAll("form.filters select")) field.addEventListener("change", () => field.form.submit())
for (const button of document.querySelectorAll("button[data-expand]")) {
  button.hidden = false
  button.addEventListener("click", () => {
    for (const details of document.querySelectorAll("details.value")) details.open = button.dataset.expand === "all"
  })
}
`

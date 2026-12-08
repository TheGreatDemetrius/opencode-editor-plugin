/** The toolbar above an editor view or the picker placeholder; shared so both keep the same chrome. */
export const toolbarStyle = {
  display: "flex",
  "align-items": "center",
  gap: "10px",
  padding: "10px 12px",
  "border-bottom": "1px solid var(--border-weak-base)",
  "flex-shrink": 0,
} as const

/** A save was refused because the stored version is no longer the one the caller loaded. */
export type VersionConflict = {
  readonly tag: "VersionConflict"
  readonly expected: number
  readonly actual: number
}

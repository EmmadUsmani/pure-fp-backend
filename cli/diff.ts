import { deepEqual } from "@pure-fp-backend/framework"
import { compact } from "./format.ts"

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null

const sameKind = (left: object, right: object): boolean => Array.isArray(left) === Array.isArray(right)

/** The leaves where two plain-data values differ, as `path: before -> after` lines (a missing property reads as `undefined`). */
export const differences = (before: unknown, after: unknown, path: string): readonly string[] => {
  if (deepEqual(before, after)) return []
  if (!isObject(before) || !isObject(after) || !sameKind(before, after)) {
    return [`${path}: ${compact(before, 48)} -> ${compact(after, 48)}`]
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  return keys.flatMap((key) => differences(before[key], after[key], `${path}.${key}`))
}

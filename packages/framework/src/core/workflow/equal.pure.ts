const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const definedKeys = (record: Readonly<Record<string, unknown>>): readonly string[] =>
  Object.keys(record).filter((key) => record[key] !== undefined)

/**
 * Structural equality for plain data (primitives, arrays, plain objects), as found in requests and histories.
 * A property holding `undefined` equals a missing property, because a stored history round-trips through
 * JSON, which drops it. `NaN` equals `NaN`.
 */
export const deepEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (typeof left === "number" && typeof right === "number") return Number.isNaN(left) && Number.isNaN(right)
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]))
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = definedKeys(left)
    return leftKeys.length === definedKeys(right).length && leftKeys.every((key) => deepEqual(left[key], right[key]))
  }
  return false
}

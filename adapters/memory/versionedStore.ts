import { err, ok, type Result } from "@pure-fp-backend/framework"
import type { VersionConflict } from "../../core/storage.ts"

export type Versioned<V> = { readonly value: V; readonly version: number }

/** Entries seeded at construction start at version 1; a key that was never stored is at version 0. */
export const versionedStore = <K, V>(seed: Iterable<readonly [K, V]> = []) => {
  const entries = new Map<K, Versioned<V>>([...seed].map(([key, value]) => [key, { value, version: 1 }]))

  return {
    load: (key: K): Versioned<V> | undefined => entries.get(key),

    save: (key: K, value: V, expectedVersion: number): Result<VersionConflict, { readonly version: number }> => {
      const actual = entries.get(key)?.version ?? 0
      if (actual !== expectedVersion) return err({ tag: "VersionConflict", expected: expectedVersion, actual })
      const version = actual + 1
      entries.set(key, { value, version })
      return ok({ version })
    },

    entries: (): ReadonlyMap<K, Versioned<V>> => new Map(entries),
  }
}

import type { Handler, Handlers } from "@pure-fp-backend/framework/runtime"

/**
 * A process that can die mid-flight. Armed with a number of calls, it lets that many through to the adapters and kills the
 * process on the last one: that call's effect either did or did not happen, and every call after it rejects, so the work in
 * progress stops where it was and nothing is released. A dead process stays dead until `revive`.
 */
export type CrashSwitch = {
  readonly arm: (calls: number, effectStands: boolean) => void
  readonly disarm: () => void
  readonly isArmed: () => boolean
  readonly isDown: () => boolean
  readonly revive: () => void
  readonly guard: <A>(name: string, call: () => Promise<A>) => Promise<A>
}

type State = { remaining: number | undefined; effectStands: boolean; down: boolean }

export const crashSwitch = (onCrash: (name: string, effectStands: boolean) => void): CrashSwitch => {
  const state: State = { remaining: undefined, effectStands: false, down: false }
  return {
    arm: (calls, effectStands) => {
      state.remaining = calls
      state.effectStands = effectStands
    },
    disarm: () => {
      state.remaining = undefined
    },
    isArmed: () => state.remaining !== undefined,
    isDown: () => state.down,
    revive: () => {
      state.down = false
      state.remaining = undefined
    },
    guard: async (name, call) => {
      if (state.down) throw new Error(`the process is down: ${name}`)
      if (state.remaining === undefined) return call()
      state.remaining -= 1
      if (state.remaining > 0) return call()
      state.down = true
      state.remaining = undefined
      onCrash(name, state.effectStands)
      if (state.effectStands) await call()
      throw new Error(`the process died during ${name}`)
    },
  }
}

type AnyHandler = Handler<unknown, unknown, unknown>

/** The handlers as one process sees them: all of them die with it. */
export const crashable = (handlers: Handlers, crash: CrashSwitch): Handlers =>
  Object.fromEntries(
    Object.entries(handlers).map(([type, run]): [string, AnyHandler] => [
      type,
      (payload, context) => crash.guard(type, () => (run as AnyHandler)(payload, context)),
    ]),
  )

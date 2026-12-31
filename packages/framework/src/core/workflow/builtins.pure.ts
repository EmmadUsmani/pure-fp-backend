import { defineRequest } from "./request.pure.ts"

/** The current time, recorded in the history so a replay sees the same value. */
export const Now = defineRequest<void, never, { readonly epochMillis: number }>()("framework/Now")

/** A fresh unique id, recorded in the history so a replay sees the same value. */
export const NewId = defineRequest<void, never, string>()("framework/NewId")

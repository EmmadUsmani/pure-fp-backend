import type { Route } from "@pure-fp-backend/framework/http"
import { modules } from "../modules.ts"
import { workflowRoutes } from "./workflows.ts"

/** The modules' routes and the application's own, which shows a workflow's status. */
export const appRoutes = (moduleRoutes: readonly Route[]) => [...moduleRoutes, ...workflowRoutes]

/** Every route of the application. */
export const routes = appRoutes(modules.flatMap((module) => module.routes))

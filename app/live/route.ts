import { socketRoute, type SocketRoute } from "../http/index.ts"
import type { LiveHub } from "./hub.ts"

/** `GET /orders/live`: upgrades to a WebSocket served by the hub. */
export const liveRoute = (hub: LiveHub): SocketRoute => socketRoute("/orders/live", hub.serve)

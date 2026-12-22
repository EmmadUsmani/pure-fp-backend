import { bigserial, index, integer, jsonb, pgSchema, primaryKey, text, timestamp } from "drizzle-orm/pg-core"
import type { InstanceStatus, Waiting } from "../../../runtime/index.ts"

/** Owned by `pgWorkflowStore`. A separate schema, so it can move to its own database without touching the app's tables. */
export const workflow = pgSchema("workflow")

export const instances = workflow.table(
  "instances",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    version: integer("version").notNull(),
    input: jsonb("input").notNull(),
    status: text("status").$type<InstanceStatus>().notNull(),
    waiting: jsonb("waiting").$type<Waiting>(),
    output: jsonb("output"),
    error: text("error"),
    parentId: text("parent_id"),
    runNumber: integer("run_number").notNull().default(1),
    leaseOwner: text("lease_owner"),
    leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "date" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("instances_status_idx").on(table.status, table.updatedAt),
    index("instances_updated_idx").on(table.updatedAt, table.id),
  ],
)

/** One row per recorded step of one run; older runs stay behind after `continueAsNew`. */
export const history = workflow.table(
  "history",
  {
    instanceId: text("instance_id")
      .notNull()
      .references(() => instances.id, { onDelete: "cascade" }),
    runNumber: integer("run_number").notNull(),
    seq: integer("seq").notNull(),
    path: text("path").notNull(),
    request: jsonb("request").notNull(),
    result: jsonb("result").notNull(),
  },
  (table) => [primaryKey({ columns: [table.instanceId, table.runNumber, table.seq] })],
)

export const signals = workflow.table(
  "signals",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    instanceId: text("instance_id")
      .notNull()
      .references(() => instances.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [index("signals_instance_idx").on(table.instanceId, table.id)],
)

export const schedules = workflow.table("schedules", {
  name: text("name").primaryKey(),
  lastTick: timestamp("last_tick", { withTimezone: true, mode: "date" }).notNull(),
})

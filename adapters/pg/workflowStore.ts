import { and, asc, eq, getTableColumns, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm"
import { identityCodec, type PayloadCodec } from "../../app/runtime/codec.ts"
import { query, type Database, type Tx } from "../../app/db/index.ts"
import { err, ok } from "../../core/result.ts"
import type { HistoryEntry, Request } from "../../core/workflow/index.ts"
import type { NewInstance, QueuedSignal, WorkflowInstance, WorkflowStore } from "../../app/runtime/workflowStore.ts"
import { history, instances, schedules, signals } from "./schema/index.ts"

/** An explicit jsonb value: a bare JS `null` would be written as SQL NULL, and `undefined` as nothing at all. */
const json = (value: unknown): SQL => sql`${JSON.stringify(value) ?? "null"}::jsonb`

const optionalJson = (value: unknown): SQL | null => (value === undefined ? null : json(value))

/** The instance columns, plus whether `output` is SQL NULL (no output) rather than JSON `null` (an output of `null`). */
const instanceColumns = { ...getTableColumns(instances), hasOutput: sql<boolean>`${instances.output} is not null` }

/** A run has `n` entries when its highest `seq` is `n - 1`; the primary key rejects a second entry at the same `seq`. */
const insertEntry = async (
  tx: Tx,
  id: string,
  expectedLength: number,
  entry: { readonly path: string; readonly request: unknown; readonly result: unknown },
): Promise<boolean> => {
  const inserted = await tx.rows(
    query
      .insert(history)
      .select(
        sql`select ${instances.id}, ${instances.runNumber}, ${expectedLength}::int, ${entry.path}, ${json(entry.request)}, ${json(entry.result)}
          from ${instances}
          where ${instances.id} = ${id}
            and coalesce((select max(${history.seq}) + 1 from ${history}
                          where ${history.instanceId} = ${instances.id} and ${history.runNumber} = ${instances.runNumber}), 0) = ${expectedLength}`,
      )
      .onConflictDoNothing()
      .returning({ seq: history.seq }),
  )
  return inserted.length > 0
}

/** Live while `lease_until` is in the future. */
const unleased = (nowEpochMillis: number): SQL | undefined =>
  or(isNull(instances.leaseUntil), lte(instances.leaseUntil, new Date(nowEpochMillis)))

/** Running, or waiting with a due wake time or deadline, or waiting for a signal that is queued. */
const needsWork = (nowEpochMillis: number): SQL | undefined =>
  or(
    eq(instances.status, "running"),
    and(
      eq(instances.status, "waiting"),
      or(
        sql`coalesce((${instances.waiting}->>'wakeAtEpochMillis')::numeric, (${instances.waiting}->>'deadlineEpochMillis')::numeric) <= ${nowEpochMillis}`,
        sql`exists (select 1 from ${signals}
                    where ${signals.instanceId} = ${instances.id}
                      and ${signals.name} in (select jsonb_array_elements_text(${instances.waiting}->'signals')))`,
      ),
    ),
  )

/**
 * Durable workflow state in Postgres, with the same behaviour as `memoryWorkflowStore`. It keeps to its own
 * `workflow` schema and never joins a transaction of the application, so it works the same in the
 * application's database (the default) or in a separate one: `database` is simply another connection URL.
 * Every payload goes through `codec` on the way in and out.
 */
export const pgWorkflowStore = (
  database: Database,
  { codec = identityCodec }: { readonly codec?: PayloadCodec } = {},
): WorkflowStore => {
  const decodeEntry = (row: typeof history.$inferSelect): HistoryEntry => ({
    path: row.path,
    request: codec.decode(row.request) as Request,
    result: codec.decode(row.result),
  })

  const decodeInstance = (row: typeof instances.$inferSelect & { readonly hasOutput: boolean }): WorkflowInstance => ({
    id: row.id,
    name: row.name,
    version: row.version,
    input: codec.decode(row.input),
    status: row.status,
    ...(row.waiting === null ? {} : { waiting: row.waiting }),
    ...(row.hasOutput ? { output: codec.decode(row.output) } : {}),
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.parentId === null ? {} : { parentId: row.parentId }),
    runNumber: row.runNumber,
    ...(row.leaseOwner === null || row.leaseUntil === null
      ? {}
      : { lease: { owner: row.leaseOwner, untilEpochMillis: row.leaseUntil.getTime() } }),
  })

  return {
    create: ({ id, name, version, input, parentId }: NewInstance) =>
      database.transaction(async (tx) => {
        const created = await tx.rows(
          query
            .insert(instances)
            .values({ id, name, version, input: json(codec.encode(input)), status: "running", parentId: parentId ?? null })
            .onConflictDoNothing()
            .returning({ id: instances.id }),
        )
        return { created: created.length > 0 }
      }),

    load: (id) =>
      database.transaction(async (tx) => {
        const [row] = await tx.rows(query.select(instanceColumns).from(instances).where(eq(instances.id, id)))
        if (row === undefined) return undefined
        const entries = await tx.rows(
          query
            .select()
            .from(history)
            .where(and(eq(history.instanceId, id), eq(history.runNumber, row.runNumber)))
            .orderBy(asc(history.seq)),
        )
        return { instance: decodeInstance(row), history: entries.map(decodeEntry) }
      }),

    append: (id, entry, expectedLength) =>
      database.transaction(async (tx) => {
        const inserted = await insertEntry(tx, id, expectedLength, {
          path: entry.path,
          request: codec.encode(entry.request),
          result: codec.encode(entry.result),
        })
        return inserted ? ok(undefined) : err({ tag: "HistoryConflict" })
      }),

    appendSignal: (id, request, path, accepted, expectedLength) =>
      database.transaction(async (tx) => {
        const [queued] = await tx.rows(
          query
            .select({ id: signals.id, name: signals.name, payload: signals.payload })
            .from(signals)
            .where(and(eq(signals.instanceId, id), inArray(signals.name, [...accepted])))
            .orderBy(asc(signals.id))
            .limit(1)
            .for("update", { skipLocked: true }),
        )
        if (queued === undefined) return err({ tag: "NoSignal" })
        const taken: QueuedSignal = { signal: queued.name, payload: codec.decode(queued.payload) }
        const inserted = await insertEntry(tx, id, expectedLength, {
          path,
          request: codec.encode(request),
          result: codec.encode(ok(taken)),
        })
        if (!inserted) return err({ tag: "HistoryConflict" })
        await tx.execute(query.delete(signals).where(eq(signals.id, queued.id)))
        return ok(taken)
      }),

    setStatus: (id, { status, waiting, output, error }) =>
      database.transaction(async (tx) => {
        await tx.execute(
          query
            .update(instances)
            .set({
              status,
              waiting: optionalJson(waiting),
              output: optionalJson(output === undefined ? undefined : codec.encode(output)),
              error: error ?? null,
              updatedAt: sql`now()`,
            })
            .where(eq(instances.id, id)),
        )
      }),

    deliverSignal: (id, signal, payload) =>
      database.transaction(async (tx) => {
        const [known] = await tx.rows(query.select({ id: instances.id }).from(instances).where(eq(instances.id, id)))
        if (known === undefined) return
        await tx.execute(query.insert(signals).values({ instanceId: id, name: signal, payload: json(codec.encode(payload)) }))
      }),

    // Two statements, not `UPDATE … WHERE id IN (SELECT … LIMIT n FOR UPDATE SKIP LOCKED)`: the planner may
    // re-run such a subquery per row, which claims more than `limit`. The row locks last until the transaction ends.
    claim: (owner, nowEpochMillis, leaseMillis, limit) =>
      database.transaction(async (tx) => {
        const candidates = await tx.rows(
          query
            .select({ id: instances.id })
            .from(instances)
            .where(and(needsWork(nowEpochMillis), unleased(nowEpochMillis)))
            .orderBy(asc(instances.updatedAt), asc(instances.id))
            .limit(limit)
            .for("update", { skipLocked: true }),
        )
        if (candidates.length === 0) return []
        const claimed = await tx.rows(
          query
            .update(instances)
            .set({ leaseOwner: owner, leaseUntil: new Date(nowEpochMillis + leaseMillis), updatedAt: sql`now()` })
            .where(inArray(instances.id, candidates.map(({ id }) => id)))
            .returning({ id: instances.id }),
        )
        return claimed.map(({ id }) => id)
      }),

    renew: (id, owner, nowEpochMillis, leaseMillis) =>
      database.transaction(async (tx) => {
        const renewed = await tx.rows(
          query
            .update(instances)
            .set({ leaseUntil: new Date(nowEpochMillis + leaseMillis) })
            .where(and(eq(instances.id, id), eq(instances.leaseOwner, owner)))
            .returning({ id: instances.id }),
        )
        return renewed.length > 0
      }),

    release: (id, owner) =>
      database.transaction(async (tx) => {
        await tx.execute(
          query
            .update(instances)
            .set({ leaseOwner: null, leaseUntil: null })
            .where(and(eq(instances.id, id), eq(instances.leaseOwner, owner))),
        )
      }),

    continueAsNew: (id, { input, version }) =>
      database.transaction(async (tx) => {
        await tx.execute(
          query
            .update(instances)
            .set({
              input: json(codec.encode(input)),
              version,
              runNumber: sql`${instances.runNumber} + 1`,
              status: "running",
              waiting: null,
              output: null,
              error: null,
              updatedAt: sql`now()`,
            })
            .where(eq(instances.id, id)),
        )
      }),

    scheduleCursor: (name) =>
      database.transaction(async (tx) => {
        const [row] = await tx.rows(query.select({ lastTick: schedules.lastTick }).from(schedules).where(eq(schedules.name, name)))
        return row?.lastTick.getTime()
      }),

    advanceSchedule: (name, fromEpochMillis, toEpochMillis) =>
      database.transaction(async (tx) => {
        const lastTick = new Date(toEpochMillis)
        const advanced =
          fromEpochMillis === undefined
            ? await tx.rows(query.insert(schedules).values({ name, lastTick }).onConflictDoNothing().returning({ name: schedules.name }))
            : await tx.rows(
                query
                  .update(schedules)
                  .set({ lastTick })
                  .where(and(eq(schedules.name, name), eq(schedules.lastTick, new Date(fromEpochMillis))))
                  .returning({ name: schedules.name }),
              )
        return advanced.length > 0
      }),
  }
}

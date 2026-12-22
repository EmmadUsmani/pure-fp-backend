import { describe } from "vitest"
import { pgWorkflowStore } from "@pure-fp-backend/framework/adapters/pg"
import { workflowStoreContract } from "../../contract/workflowStoreContract.ts"
import { storedWorkflowData, useWorkflowDatabase } from "./support.ts"

/**
 * The workflow store never depends on sharing a database with the application: pointed at another database
 * (`WORKFLOW_DATABASE_URL`, e.g. `createdb pfb_store_wf`) it passes the same contract. Skipped without the variable.
 */
const url = process.env.WORKFLOW_DATABASE_URL
const database = useWorkflowDatabase(url ?? "postgres://unused")

describe.skipIf(url === undefined)("pgWorkflowStore in a database of its own", () => {
  workflowStoreContract((options) => ({
    store: pgWorkflowStore(database, options),
    stored: () => storedWorkflowData(database),
  }))
})

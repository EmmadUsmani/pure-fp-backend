import { createDatabase, defaultDatabaseUrl } from "./database.ts"

const database = createDatabase({ url: process.env.DATABASE_URL ?? defaultDatabaseUrl })
try {
  await database.migrate()
  console.log("migrations applied")
} finally {
  await database.close()
}

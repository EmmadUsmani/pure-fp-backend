import { createDatabase, defaultDatabaseUrl } from "@pure-fp-backend/framework/db"
import { migrationsDirectory } from "../../adapters/pg/migrations.ts"

const database = createDatabase({ url: process.env.DATABASE_URL ?? defaultDatabaseUrl, migrations: migrationsDirectory })
try {
  await database.migrate()
  console.log("migrations applied")
} finally {
  await database.close()
}

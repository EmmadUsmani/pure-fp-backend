/** The drizzle-kit migrations of the app's own tables (`pnpm db:generate` writes them). */
export const migrationsDirectory = new URL("./migrations", import.meta.url).pathname

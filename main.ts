import { parseConfig, startApp } from "./app/roles/index.ts"

const config = parseConfig(process.argv.slice(2), process.env)
if (!config.ok) {
  console.error(config.error)
  process.exit(2)
}

const app = await startApp(config.value)

const shutDown = (signal: NodeJS.Signals): void => {
  console.log(`${signal}: shutting down`)
  app.stop().then(
    () => process.exit(0),
    (thrown: unknown) => {
      console.error("shutdown failed", thrown)
      process.exit(1)
    },
  )
}
process.once("SIGTERM", shutDown)
process.once("SIGINT", shutDown)

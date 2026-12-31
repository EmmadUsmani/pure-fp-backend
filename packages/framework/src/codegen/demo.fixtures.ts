import { fileURLToPath } from "node:url"
import { articles, customers } from "../../../../examples/codegen-demo/schema.ts"

/** The folder the generated demo files are committed in: the golden output the tests compare against. */
export const demoDirectory = fileURLToPath(new URL("../../../../examples/codegen-demo/", import.meta.url))

/** The entities of the demo, with the command that regenerates each. */
export const demoEntities = [
  { table: customers, tableExportName: "customers", entity: "Customer" },
  { table: articles, tableExportName: "articles", entity: "Article" },
].map((demo) => ({
  ...demo,
  tableModule: "../schema.ts",
  regenerateCommand: `pfb-generate entity --table ./examples/codegen-demo/schema.ts#${demo.tableExportName} --entity ${demo.entity} --out ./examples/codegen-demo`,
}))

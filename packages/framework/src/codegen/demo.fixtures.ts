import { fileURLToPath } from "node:url"
import { articles } from "../../../../examples/codegen-demo/article/db.schema.ts"
import { customers } from "../../../../examples/codegen-demo/customer/db.schema.ts"

/** The folder the generated demo files are committed in: the golden output the tests compare against. */
export const demoDirectory = fileURLToPath(new URL("../../../../examples/codegen-demo/", import.meta.url))

/** The files written for an entity whose types are generated too, in the order they are generated. */
export const generatedFiles = [
  "types.pure.ts",
  "requests.pure.ts",
  "db.mapper.ts",
  "memory.ts",
  "db.ts",
  "schemas.ts",
  "module.ts",
  "index.pure.ts",
  "index.ts",
]

/** The entities of the demo, with the command that regenerates each. */
export const demoEntities = [
  { table: customers, tableExportName: "customers", entity: "Customer" },
  { table: articles, tableExportName: "articles", entity: "Article" },
].map((demo) => ({
  ...demo,
  tableModule: "./db.schema.ts",
  regenerateCommand: `pfb-generate entity --table ./examples/codegen-demo/${demo.entity.toLowerCase()}/db.schema.ts#${demo.tableExportName} --entity ${demo.entity} --out ./examples/codegen-demo`,
}))

# Code generation

Every entity needs the same ceremony: a `Load` and a `Save` request with optimistic concurrency, a mapper between the domain type and the stored row, a memory adapter for tests, a Postgres adapter, and an input schema for the HTTP or MCP route that creates it. `pfb-generate` writes all of it from the Drizzle table, so adding an entity is: define the table and the domain type, generate, fill in the marked gaps.

The committed output of the generator lives in [`examples/codegen-demo`](../examples/codegen-demo): `schema.ts` holds two example tables and `customer/` and `article/` are what the generator writes for them. The tests regenerate them and compare, so the folder is always current.

## What it reads

The table definition, at runtime: column names, types, nullability, defaults and the primary key. Two things are required, and the generator says so when they are missing:

- a single primary key column, text or numeric;
- an integer `version` column, `not null` with default `0`. The stores use it for optimistic concurrency, and `version` is not part of the domain type.

## What it writes

For `--entity Customer` on the table `customers`, into `<out>/customer/`:

| File | What it holds |
|---|---|
| `requests.ts` | `LoadCustomer` (`customers/Load`) and `SaveCustomer` (`customers/Save`) through `defineRequest`. `Save` takes `{ customer, expectedVersion, events }` and answers `VersionConflict` or `{ version }`. Pure: it imports only the framework core and types. |
| `mapper.ts` | `customerToRow` and `customerFromRow`. Plain columns are mapped and checked in full; `fromRow` returns `Result<CorruptRow, Customer>`, and `valueOrThrow` turns a corrupt row into a rejection for `Load`. |
| `memoryStore.ts` | `memoryCustomerStore()`: handlers with the same version checks as the Postgres store, plus `snapshot()` and `savedEvents()` for assertions. |
| `pgStore.ts` | `pgCustomerStore(database)`: handlers on `dbHandler`. Version 0 inserts and must not exist yet; a later version updates `WHERE key = … AND version = $expected`; no row written means `VersionConflict` with the version actually stored. Events go to the outbox with `writeOutbox` in the same transaction. |
| `inputSchema.ts` | `CreateCustomerInput` and `CreateCustomerInputSchema`, a Standard Schema for the fields a client supplies: every column the database does not fill in itself, with defaulted and nullable columns optional. |
| `domain.ts` | Only when you do not pass `--domain`: a starter `Customer` (one field per column) and `CustomerEvent`, to replace with your own. |

The generated files carry no dependency beyond the framework and Drizzle. The input schema is a hand-rolled Standard Schema rather than an Effect Schema on purpose: an Effect import in generated code would make every app depend on Effect directly, which [principle 9](principles/9-effect-is-internal.md) keeps internal. Replace it with a Zod, Valibot or Effect schema whenever you need more than type checks; the route only sees `StandardSchemaV1`.

Column types map as follows. Text, numbers, booleans and text enums are checked by type (and, for an enum, by membership). A timestamp is a `Date` in the row and an ISO 8601 string in the domain, so that a request payload stays plain JSON. An array of those types becomes a `readonly` array. A JSON column, or a type the generator does not know, is `unknown` in the domain and carries a `// TODO`.

## What you still write

- **The domain type and its events.** Either replace the starter `domain.ts`, or keep your own types elsewhere and pass `--domain <module>` (a module that exports `Customer` and `CustomerEvent`). The mapper then fails to compile wherever your type and the table disagree, which is the point.
- **The mapper's `// TODO` lines.** Every JSON or unrecognised column, plus any column your domain type narrows (a branded id, a value object, a union): validate it in `fromRow` and convert it in `toRow`.
- **`decide` and `evolve`.** The generator knows nothing about your rules; the workflows, events and state transitions are yours.
- **Registration.** Merge `memoryCustomerStore().handlers` or `pgCustomerStore(database)` into your handlers, and mount `CreateCustomerInputSchema` on a route.
- **The migration.** `drizzle-kit generate` as usual; the generator does not touch your schema.

One thing to know about the Postgres store: `writeOutbox` still types its `aggregatetype` as `"order" | "stock"`, so the generated file narrows its entity name with a cast, marked with a `// TODO` to drop once the writer accepts any string.

## Running it

```sh
pfb-generate entity --table ./app/schema/customers.ts#customers --entity Customer --out ./app/customers
```

| Option | |
|---|---|
| `--table <module>#<export>` | the module that exports the Drizzle table, and the export's name. A path is read from the current directory; a package name is resolved as usual. |
| `--entity <Name>` | the PascalCase entity name |
| `--out <dir>` | the folder to write `<entity>/` into |
| `--domain <module>` | where `<Entity>` and `<Entity>Event` are exported; leaves out `domain.ts` |
| `--force` | overwrite generated files that differ from what would be written |

From code, `generateEntity({ table, tableExportName, tableModule, entity, domainModule?, outDir })` does the same; `tableModule` and `domainModule` are the import specifiers as the generated files write them, relative to `<out>/<entity>/`. `renderEntity` returns the files without writing them.

## Regenerating

Every file starts with a comment that says how it was made and that you may edit it. Regenerating rewrites the files, so it refuses to overwrite one that differs from the generated version unless you pass `--force`. After you have edited a mapper, regenerate with `--force` on a clean working tree and re-apply your edits from `git diff`, or regenerate into a scratch folder and copy across what changed.

To refresh the committed demo after changing the generator, run `UPDATE_GOLDENS=1` with the codegen tests:

```sh
UPDATE_GOLDENS=1 pnpm test packages/framework/test/codegen
```

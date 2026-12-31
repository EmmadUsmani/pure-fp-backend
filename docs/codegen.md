# Code generation

Every entity needs the same ceremony: a `Load` and a `Save` request with optimistic concurrency, a mapper between the domain type and the stored row, a memory adapter for tests, a Postgres adapter, and an input schema for the HTTP or MCP route that creates it. `pfb-generate` writes all of it from the Drizzle table as a [feature module](concepts/modules.md) folder, so adding an entity is: define the table and the domain type, generate, fill in the marked gaps.

The committed output of the generator lives in [`examples/codegen-demo`](../examples/codegen-demo): `customer/` and `article/` are two module folders, each with a hand-written `db.schema.ts` (the table) and the files the generator writes beside it. The tests regenerate them and compare, so the folder is always current.

## What it reads

The table definition, at runtime: column names, types, nullability, defaults and the primary key. Two things are required, and the generator says so when they are missing:

- a single primary key column, text or numeric;
- an integer `version` column, `not null` with default `0`. The stores use it for optimistic concurrency, and `version` is not part of the domain type.

## What it writes

For `--entity Customer` on the table `customers`, into `<out>/customer/`:

| File | What it holds |
|---|---|
| `types.pure.ts` | Only when you do not pass `--domain`: a starter `Customer` (one field per column) and `CustomerEvent`, to replace with your own. |
| `requests.pure.ts` | `LoadCustomer` (`customers/Load`) and `SaveCustomer` (`customers/Save`) through `defineRequest`. `Save` takes `{ customer, expectedVersion, events }` and answers `VersionConflict` or `{ version }`. Pure: it imports only the framework core and the domain types. |
| `db.mapper.ts` | `customerToRow` and `customerFromRow`. Plain columns are mapped and checked in full; `fromRow` returns `Result<CorruptRow, Customer>`, and `valueOrThrow` turns a corrupt row into a rejection for `Load`. |
| `memory.ts` | `memoryCustomerStore()`: handlers with the same version checks as the database store, plus `snapshot()` and `savedEvents()` for assertions. |
| `db.ts` | `dbCustomerStore(database)`: handlers on `dbHandler`. Version 0 inserts and must not exist yet; a later version updates `WHERE key = … AND version = $expected`; no row written means `VersionConflict` with the version actually stored. Events go to the outbox with `writeOutbox` in the same transaction. |
| `schemas.ts` | `CreateCustomerInput` and `CreateCustomerInputSchema`, a Standard Schema for the fields a client supplies: every column the database does not fill in itself, with defaulted and nullable columns optional. |
| `module.ts` | `customerModule`, a `defineModule` manifest named `customer` with the memory and db handlers. Its workflows, routes and tools are yours to add. |
| `index.pure.ts` | The module's pure public surface: the requests, and `types.pure.ts` when the types are in this folder. |
| `index.ts` | The module's full public surface: `index.pure.ts`, the stores, the mapper, the input schema and the manifest. |

`db.schema.ts`, the table itself, is yours; keeping it in the same folder follows the layout of the other modules.

The generated files carry no dependency beyond the framework and Drizzle. The input schema is a hand-rolled Standard Schema rather than an Effect Schema on purpose: an Effect import in generated code would make every app depend on Effect directly, which [principle 9](principles/9-effect-is-internal.md) keeps internal. Replace it with a Zod, Valibot or Effect schema whenever you need more than type checks; the route only sees `StandardSchemaV1`.

Column types map as follows. Text, numbers, booleans and text enums are checked by type (and, for an enum, by membership). A timestamp is a `Date` in the row and an ISO 8601 string in the domain, so that a request payload stays plain JSON. An array of those types becomes a `readonly` array. A JSON column, or a type the generator does not know, is `unknown` in the domain and carries a `// TODO`.

## What you still write

- **The domain type and its events.** Either replace the starter `types.pure.ts`, or keep your own types in another file and pass `--domain <module>` (a module that exports `Customer` and `CustomerEvent`). The mapper then fails to compile wherever your type and the table disagree, which is the point. The domain module must be a `.pure.ts` file, because the generated `requests.pure.ts` imports it and [a pure file imports only pure files](principles/6-enforced-purity.md): the CLI rejects a path that ends in anything else. It can't check a package name, so make sure one resolves to a `.pure.ts` file. Under `src/modules/`, types from another module's folder have to come through that module's `index.pure.ts`.
- **The mapper's `// TODO` lines.** Every JSON or unrecognised column, plus any column your domain type narrows (a branded id, a value object, a union): validate it in `fromRow` and convert it in `toRow`.
- **`decide` and `evolve`.** The generator knows nothing about your rules; the workflows, events and state transitions are yours.
- **Registration.** Add `customerModule` to the list of modules you give `createBackend` (in the example app, [`src/app/modules.ts`](../src/app/modules.ts)). Its workflows, routes and tools go in the manifest; a route can take `CreateCustomerInputSchema`.
- **The migration.** `drizzle-kit generate` as usual, with a `schema` setting that reaches the module's `db.schema.ts` (the example app's is `./src/modules/*/db.schema.ts`); the generator does not touch your schema.

## Running it

```sh
pfb-generate entity --table ./src/modules/customer/db.schema.ts#customers --entity Customer --out ./src/modules
```

In this repo the command is `pnpm generate entity …`.

| Option | |
|---|---|
| `--table <module>#<export>` | the module that exports the Drizzle table, and the export's name. A path is read from the current directory; a package name is resolved as usual. |
| `--entity <Name>` | the PascalCase entity name |
| `--out <dir>` | the folder to write `<entity>/` into, the entity name in camelCase |
| `--domain <module>` | the `.pure.ts` module where `<Entity>` and `<Entity>Event` are exported; leaves out `types.pure.ts` |
| `--force` | overwrite generated files that differ from what would be written |

From code, `generateEntity({ table, tableExportName, tableModule, entity, domainModule?, outDir })` does the same; `tableModule` and `domainModule` are the import specifiers as the generated files write them, relative to `<out>/<entity>/`. `renderEntity` returns the files without writing them. Neither checks that `domainModule` is pure; lint does.

## Regenerating

Every file starts with a comment that says how it was made and that you may edit it. Regenerating rewrites the files, so it refuses to overwrite one that differs from the generated version unless you pass `--force`. After you have edited a mapper, regenerate with `--force` on a clean working tree and re-apply your edits from `git diff`, or regenerate into a scratch folder and copy across what changed. Once you have edited `types.pure.ts`, pass it as `--domain` so that it is left alone (`index.pure.ts` still exports it).

To refresh the committed demo after changing the generator, run `UPDATE_GOLDENS=1` with the codegen tests:

```sh
UPDATE_GOLDENS=1 pnpm test packages/framework/src/codegen
```

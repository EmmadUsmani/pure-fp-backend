# Model checking

`models/` holds [TLA-ts](https://www.tla-ts.com) models. A model imports the real `decide` and `evolve` from `core/` and explores every order of commands from a small, fixed set of inputs, so the checks run against the shipped code rather than a hand-written copy of it. `pnpm tla` checks every `models/**/*.tla.ts` file and CI runs it after `pnpm test`.

## Orders (`models/orders.tla.ts`)

State is one `Order | undefined`, plus two bookkeeping flags. Each exported function that changes state is an action: `place`, `reserve`, `pay`, `ship` and `cancel`. An action builds a real `Command` from literal pools (two order ids, five line sets including a zero quantity, a duplicate SKU and an empty one, two or three hold sets, two charge ids, two shipment ids and all four cancel reasons), runs `decide`, and folds `evolve` over the events. A rejected command is not a step.

Invariants, true in every reachable state:

- `paidOrShippedHasCharge`: paid and shipped orders carry a charge, and shipped ones a shipment.
- `totalMatchesLines`: the total equals the sum of quantity times unit price, over non-empty lines.
- `reservedHasHolds`: reserved, paid and shipped orders hold at least one hold.
- `cancelledKeepsHolds`: a cancelled order has no holds exactly when it was cancelled from pending.
- `paidOnlyAfterReserved`: a paid or shipped order was reserved at some point.
- `acceptedCommandIsIdempotent`: re-issuing an accepted command immediately emits no events.

Action properties, checked on every step:

- `terminalStatusIsFinal`: a cancelled or shipped order never changes status.
- `statusOnlyMovesForward`: status moves only pending, reserved, paid, shipped, or from pending or reserved to cancelled.

## Running

```sh
pnpm tla
```

It exits 0 when every model passes. A violated invariant exits 12 and a violated action property exits 13. Add `-noGenerateSpecTE` (already in the script) to avoid writing trace files.

## Reading a counterexample

The output names the violated invariant or property, then lists the shortest sequence of steps that reaches it. Each `State n` line shows the action and its arguments, for example `pay("c1")`, followed by the value of every variable after that step. The last state is where the rule broke. Line numbers refer to the generated TLA+ module, not to the TypeScript source, so read the action names and arguments instead.

## Bounds

The model only explores the values in its pools, so a bug that needs a different value is not found. To widen the search, add a literal to a pool type in `models/orders.tla.ts`; each addition multiplies the state count.

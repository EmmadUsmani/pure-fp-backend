# pure-fp-backend

> A TypeScript backend framework where every operation (HTTP routes, event and queue listeners, jobs, schedules, WebSocket messages) is a pure-functional workflow, run durably when it needs to be. Workflows compose, survive crashes, replay for debugging, test without mocks, and are model-checked before they ship.

*Durable business processes, verified.*

**Status:** work in progress. This is a teaching repo that builds the idea end to end with a checkout example.

## Development

Requires Node 26 and pnpm 10 (pinned via [Volta](https://volta.sh) in `package.json`).

```sh
pnpm install
pnpm check   # typecheck + tests + TLA-ts models
```

## License

No license yet: the source is public to read, but all rights are reserved.

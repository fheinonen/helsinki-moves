# Formal Specifications (`everystate`)

These TLA+ specifications model-check the concurrent and stateful protocols in `helsinki-moves` using [`everystate`](https://github.com/mattzcarey/everystate) (no Java required).

## Running all checks

From `web/`:

```sh
npm run test:formal
```

This runs every passing specification (requiring exit `0`) and every broken-mutation configuration (requiring the expected safety exit `12` or liveness exit `13` and property name), printing failures only.

Runtime trace conformance against the real TypeScript implementations runs in Vitest via `everystate`'s `conform()` API:

```sh
npx vitest run tests/unit/everystate-conformance.bdd.test.ts
```

## Specifications

| Spec | Production code | Actions modeled | Bounds | Distinct states | Broken mutation configs |
|---|---|---|---|---:|---|
| `DeparturesLifecycle.tla` | `src/client/app/app-controller.ts`, `src/client/app/hold-scroll.ts` | `StartNormalRequest`, `StartVoiceLineIntent`, `CompletePrimary`, `FailPrimary`, `PushDownArrive`, `PushDownExtend`, `ScrollUp`, `SettleExtend` | `MaxPrimaryReqs = 3`, `MaxExtendReqs = 2` | 3,229 | `DeparturesLifecycleBrokenVoice.cfg` (`GuardVoiceToken = FALSE` -> violates `ConsistentBoardWriter`), `DeparturesLifecycleBrokenExtend.cfg` (`GuardExtendId = FALSE` -> violates `ActiveExtendStaysHeld`) |
| `WalkSession.tla` | `src/client/features/departures/walk-session.ts` | `Hold`, `Arrive`, `Fail`, `Close` | `MaxAttempts = 3` | 46 | `WalkSessionBroken.cfg` (`CheckAttemptId = FALSE` -> violates `NoStaleOverwrite`) |
| `NearbyStopsCache.tla` | `src/server/services/digitransit/client.ts` | `RequestCacheHit`, `RequestJoinInFlight`, `RequestMiss`, `UpstreamSucceed`, `UpstreamFail`, `CallerReceiveSuccess`, `CallerReceiveFailure`, `Tick` | `Callers = {c1, c2, c3}`, `MaxGens = 2`, `MaxTime = 3`, `TTL = 2` | 2,124 | `NearbyStopsCacheBroken.cfg` (`EvictOnFailure = FALSE` -> violates liveness `FailedInFlightEventuallyEvicted`) |
| `RideTransfersPolling.tla` | `src/client/features/ride/ride-transfers-view.ts`, `src/client/app/app-store.ts` | `StartRide`, `ClearRide`, `ChangeExit`, `OpenDrawer`, `CloseDrawer`, `SelectModeTab`, `WatchTransfer`, `UnwatchTransfer`, `PollResolve`, `PollFail` | `Exits = {"e1", "e2"}`, `Modes = {"BUS", "TRAM"}`, `MaxPolls = 3` | 136,294 | `RideTransfersPollingBroken.cfg` (`BumpTokenOnStop = FALSE` -> violates `ResponseMatchesCurrentExit`), `RideTransfersPollingBrokenMode.cfg` (`GuardModeMatch = FALSE` -> violates `ResponseMatchesRequestedMode`) |

## Assumptions and scope

- Models verify control-flow, cancellation, deduplication, and state-transition interleavings within the listed bounds; they do not model DOM layout, GraphQL payload schemas, or network latency distributions.
- Last confirmed against production code at base commit `7e6c98f` (and the concurrency fixes introduced alongside these specs).

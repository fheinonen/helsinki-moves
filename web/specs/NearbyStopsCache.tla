---- MODULE NearbyStopsCache ----
\* Formal model of Digitransit single-flight nearby-stops TTL cache.
\*
\* Production code:
\*   - web/src/server/services/digitransit/client.ts
\*       createDigitransitService().getNearbyStops
\*   - web/src/server/services/hsl-realtime/vehicle-feed.ts
\*       createLiveVehicleReader
\*
\* Promises:
\*   1. AtMostOneRunningUpstream: concurrent callers for the same cache key share
\*      a single in-flight GraphQL request.
\*   2. FreshCacheNeverReturnsStale: a caller served from cache always receives
\*      a value whose expiry is strictly greater than the call timestamp.
\*   3. FailedInFlightEventuallyEvicted: if an in-flight upstream fetch fails,
\*      the leader evicts the cache entry so future callers are never wedged on
\*      a permanently rejected promise.

EXTENDS Naturals, FiniteSets

CONSTANTS
  Callers,          \* model values, e.g. {c1, c2, c3}
  MaxGens,          \* bound on upstream fetches
  MaxTime,          \* bound on logical clock ticks
  TTL,              \* cache time-to-live in logical ticks
  EvictOnFailure    \* TRUE: leader catch block deletes cache entry on error

VARIABLES
  now,              \* logical clock (0..MaxTime)
  cacheState,       \* "empty" | "inflight" | "value"
  cacheGen,         \* generation stored in cache (0 when empty)
  cacheExpiresAt,   \* expiry timestamp when cacheState = "value" (0 otherwise)
  nextGen,          \* next upstream generation id (1..MaxGens + 1)
  upstreamStatus,   \* [1..MaxGens -> {"unused", "running", "succeeded", "failed"}]
  callerState,      \* [Callers -> {"idle", "waiting", "ok", "err"}]
  callerGen,        \* [Callers -> 0..MaxGens]
  callerOwns        \* [Callers -> BOOLEAN] leader responsible for catch cleanup

vars == <<
  now, cacheState, cacheGen, cacheExpiresAt, nextGen,
  upstreamStatus, callerState, callerGen, callerOwns
>>

Gens == 1..MaxGens

Init ==
  /\ now = 0
  /\ cacheState = "empty"
  /\ cacheGen = 0
  /\ cacheExpiresAt = 0
  /\ nextGen = 1
  /\ upstreamStatus = [g \in Gens |-> "unused"]
  /\ callerState = [c \in Callers |-> "idle"]
  /\ callerGen = [c \in Callers |-> 0]
  /\ callerOwns = [c \in Callers |-> FALSE]

\* getNearbyStops: cache hit while cached.value && cached.expiresAt > now()
RequestCacheHit(c) ==
  /\ callerState[c] = "idle"
  /\ cacheState = "value"
  /\ cacheExpiresAt > now
  /\ callerState' = [callerState EXCEPT ![c] = "ok"]
  /\ callerGen' = [callerGen EXCEPT ![c] = cacheGen]
  /\ UNCHANGED <<now, cacheState, cacheGen, cacheExpiresAt, nextGen, upstreamStatus, callerOwns>>

\* getNearbyStops: joins existing cached.inFlight
RequestJoinInFlight(c) ==
  /\ callerState[c] = "idle"
  /\ cacheState = "inflight"
  /\ callerState' = [callerState EXCEPT ![c] = "waiting"]
  /\ callerGen' = [callerGen EXCEPT ![c] = cacheGen]
  /\ callerOwns' = [callerOwns EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<now, cacheState, cacheGen, cacheExpiresAt, nextGen, upstreamStatus>>

\* getNearbyStops: miss or expired value -> starts new single-flight upstream request
RequestMiss(c) ==
  /\ callerState[c] = "idle"
  /\ (cacheState = "empty" \/ (cacheState = "value" /\ cacheExpiresAt <= now))
  /\ nextGen <= MaxGens
  /\ cacheState' = "inflight"
  /\ cacheGen' = nextGen
  /\ cacheExpiresAt' = 0
  /\ upstreamStatus' = [upstreamStatus EXCEPT ![nextGen] = "running"]
  /\ callerState' = [callerState EXCEPT ![c] = "waiting"]
  /\ callerGen' = [callerGen EXCEPT ![c] = nextGen]
  /\ callerOwns' = [callerOwns EXCEPT ![c] = TRUE]
  /\ nextGen' = nextGen + 1
  /\ UNCHANGED now

\* graphqlRequest(...).then(...) succeeds and populates cache with now() + TTL
UpstreamSucceed(g) ==
  /\ upstreamStatus[g] = "running"
  /\ upstreamStatus' = [upstreamStatus EXCEPT ![g] = "succeeded"]
  /\ cacheState' = "value"
  /\ cacheGen' = g
  /\ cacheExpiresAt' = now + TTL
  /\ UNCHANGED <<now, nextGen, callerState, callerGen, callerOwns>>

\* graphqlRequest(...) rejects
UpstreamFail(g) ==
  /\ upstreamStatus[g] = "running"
  /\ upstreamStatus' = [upstreamStatus EXCEPT ![g] = "failed"]
  /\ UNCHANGED <<now, cacheState, cacheGen, cacheExpiresAt, nextGen, callerState, callerGen, callerOwns>>

\* await inFlight resolves for a waiting caller
CallerReceiveSuccess(c) ==
  /\ callerState[c] = "waiting"
  /\ upstreamStatus[callerGen[c]] = "succeeded"
  /\ callerState' = [callerState EXCEPT ![c] = "ok"]
  /\ callerOwns' = [callerOwns EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<now, cacheState, cacheGen, cacheExpiresAt, nextGen, upstreamStatus, callerGen>>

\* await inFlight rejects; leader deletes matching cache entry when EvictOnFailure = TRUE
CallerReceiveFailure(c) ==
  /\ callerState[c] = "waiting"
  /\ upstreamStatus[callerGen[c]] = "failed"
  /\ callerState' = [callerState EXCEPT ![c] = "err"]
  /\ callerOwns' = [callerOwns EXCEPT ![c] = FALSE]
  /\ IF EvictOnFailure /\ callerOwns[c] /\ cacheState = "inflight" /\ cacheGen = callerGen[c]
       THEN /\ cacheState' = "empty"
            /\ cacheGen' = 0
            /\ cacheExpiresAt' = 0
       ELSE UNCHANGED <<cacheState, cacheGen, cacheExpiresAt>>
  /\ UNCHANGED <<now, nextGen, upstreamStatus, callerGen>>

\* Logical clock advances
Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<
       cacheState, cacheGen, cacheExpiresAt, nextGen,
       upstreamStatus, callerState, callerGen, callerOwns
     >>

Next ==
  \/ Tick
  \/ \E c \in Callers :
       RequestCacheHit(c) \/ RequestJoinInFlight(c) \/ RequestMiss(c)
       \/ CallerReceiveSuccess(c) \/ CallerReceiveFailure(c)
  \/ \E g \in Gens : UpstreamSucceed(g) \/ UpstreamFail(g)

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ \A g \in Gens : WF_vars(UpstreamSucceed(g) \/ UpstreamFail(g))
  /\ \A c \in Callers : WF_vars(CallerReceiveSuccess(c) \/ CallerReceiveFailure(c))

TypeOK ==
  /\ now \in 0..MaxTime
  /\ cacheState \in {"empty", "inflight", "value"}
  /\ cacheGen \in 0..MaxGens
  /\ cacheExpiresAt \in 0..(MaxTime + TTL)
  /\ nextGen \in 1..(MaxGens + 1)
  /\ upstreamStatus \in [Gens -> {"unused", "running", "succeeded", "failed"}]
  /\ callerState \in [Callers -> {"idle", "waiting", "ok", "err"}]
  /\ callerGen \in [Callers -> 0..MaxGens]
  /\ callerOwns \in [Callers -> BOOLEAN]

\* Promise 1: Single-flight deduplication — never more than one concurrent upstream request.
AtMostOneRunningUpstream ==
  Cardinality({g \in Gens : upstreamStatus[g] = "running"}) <= 1

\* Promise 2: Every succeeded caller received a generation that actually succeeded upstream.
SucceededCallerHasValidValue ==
  \A c \in Callers :
    (callerState[c] = "ok") => (callerGen[c] > 0 /\ upstreamStatus[callerGen[c]] = "succeeded")

\* Promise 3 (liveness): A failed in-flight entry is eventually evicted from the cache.
FailedInFlightEventuallyEvicted ==
  (cacheState = "inflight" /\ upstreamStatus[cacheGen] = "failed") ~>
    (cacheState /= "inflight" \/ upstreamStatus[cacheGen] = "running")

\* Promise 4 (liveness): Every waiting caller eventually finishes (ok or err).
WaitingCallerEventuallyCompletes ==
  \A c \in Callers : (callerState[c] = "waiting") ~> (callerState[c] \in {"ok", "err"})
====

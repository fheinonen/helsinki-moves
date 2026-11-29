---- MODULE WalkSession ----
\* Formal model of WalkSession attempt reducer and async walk-route fetch lifecycle.
\*
\* Production code:
\*   - web/src/client/features/departures/walk-session.ts
\*       reduceWalk, holdWalk, arriveWalk, failWalk, startWalk, close, syncLoadingCard
\*
\* Promises:
\*   1. LoadingMatchesPending: the card loading indicator is active iff an attempt
\*      is pending or refreshing an already-shown map.
\*   2. NoResurrectionAfterClose: closing the walk session returns to idle and no
\*      stale in-flight arrival or failure can reopen or fail the view.
\*   3. RefreshFailureKeepsShownMap: when a walk map is shown and a refresh fails,
\*      the previously shown map remains mounted.
\*   4. NoStaleOverwrite: a superseded attempt can never overwrite a newer shown map.

EXTENDS Naturals

CONSTANTS
  MaxAttempts,      \* bound on minted WalkAttemptId values
  CheckAttemptId    \* TRUE: arriveWalk/failWalk check attempt.id / attempt.next.id

VARIABLES
  status,           \* "idle" | "pending" | "shown" | "failed"
  shownId,          \* mounted map attempt id (0 when not shown)
  pendingId,        \* active pending or refresh attempt id (0 when none)
  failedId,         \* failed attempt id (0 when not failed)
  loadingId,        \* card with data-walk-loading="true" (0 when none)
  nextId,           \* next WalkAttemptId to mint (1..MaxAttempts + 1)
  latestHoldId,     \* most recently initiated hold since last close (0 when closed)
  flightStatus      \* [1..MaxAttempts -> {"unused", "inflight", "aborted", "done"}]

vars == <<
  status, shownId, pendingId, failedId, loadingId, nextId, latestHoldId, flightStatus
>>

AttemptIds == 1..MaxAttempts

AbortInFlight ==
  [a \in AttemptIds |-> IF flightStatus[a] = "inflight" THEN "aborted" ELSE flightStatus[a]]

Init ==
  /\ status = "idle"
  /\ shownId = 0
  /\ pendingId = 0
  /\ failedId = 0
  /\ loadingId = 0
  /\ nextId = 1
  /\ latestHoldId = 0
  /\ flightStatus = [a \in AttemptIds |-> "unused"]

\* startWalk -> abortInFlight(), mintWalkAttemptId(), apply({ id, type: "hold" })
Hold ==
  /\ nextId <= MaxAttempts
  /\ flightStatus' = [a \in AttemptIds |->
       IF a = nextId THEN "inflight"
       ELSE IF flightStatus[a] = "inflight" THEN "aborted"
       ELSE flightStatus[a]]
  /\ IF status = "shown"
       THEN /\ status' = "shown"
            /\ shownId' = shownId
            /\ pendingId' = nextId
            /\ failedId' = 0
       ELSE /\ status' = "pending"
            /\ shownId' = 0
            /\ pendingId' = nextId
            /\ failedId' = 0
  /\ loadingId' = nextId
  /\ latestHoldId' = nextId
  /\ nextId' = nextId + 1

\* loadWalk resolves with WalkRoute -> apply({ id: a, route, type: "arrive" })
Arrive(a) ==
  /\ flightStatus[a] = "inflight"
  /\ flightStatus' = [flightStatus EXCEPT ![a] = "done"]
  /\ LET matches ==
       IF CheckAttemptId THEN pendingId = a ELSE TRUE
     IN
       IF matches
         THEN /\ status' = "shown"
              /\ shownId' = a
              /\ pendingId' = 0
              /\ failedId' = 0
              /\ loadingId' = 0
         ELSE UNCHANGED <<status, shownId, pendingId, failedId, loadingId>>
  /\ UNCHANGED <<nextId, latestHoldId>>

\* loadWalk resolves null or rejects (including abort) -> apply({ id: a, type: "fail" })
Fail(a) ==
  /\ flightStatus[a] \in {"inflight", "aborted"}
  /\ flightStatus' = [flightStatus EXCEPT ![a] = "done"]
  /\ LET matches ==
       IF CheckAttemptId THEN pendingId = a ELSE (status \in {"pending", "shown"})
     IN
       IF matches
         THEN IF status = "shown"
                THEN /\ status' = "shown"
                     /\ shownId' = shownId
                     /\ pendingId' = 0
                     /\ failedId' = 0
                     /\ loadingId' = 0
                ELSE /\ status' = "failed"
                     /\ shownId' = 0
                     /\ pendingId' = 0
                     /\ failedId' = a
                     /\ loadingId' = 0
         ELSE UNCHANGED <<status, shownId, pendingId, failedId, loadingId>>
  /\ UNCHANGED <<nextId, latestHoldId>>

\* close() -> apply({ type: "close" }), abortInFlight()
Close ==
  /\ status /= "idle" \/ latestHoldId /= 0
  /\ status' = "idle"
  /\ shownId' = 0
  /\ pendingId' = 0
  /\ failedId' = 0
  /\ loadingId' = 0
  /\ latestHoldId' = 0
  /\ flightStatus' = AbortInFlight
  /\ UNCHANGED nextId

Next ==
  \/ Hold
  \/ Close
  \/ \E a \in AttemptIds : Arrive(a) \/ Fail(a)

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ \A a \in AttemptIds : WF_vars(Arrive(a) \/ Fail(a))

TypeOK ==
  /\ status \in {"idle", "pending", "shown", "failed"}
  /\ shownId \in 0..MaxAttempts
  /\ pendingId \in 0..MaxAttempts
  /\ failedId \in 0..MaxAttempts
  /\ loadingId \in 0..MaxAttempts
  /\ nextId \in 1..(MaxAttempts + 1)
  /\ latestHoldId \in 0..MaxAttempts
  /\ flightStatus \in [AttemptIds -> {"unused", "inflight", "aborted", "done"}]

LoadingMatchesPending ==
  loadingId = pendingId

NoResurrectionAfterClose ==
  (latestHoldId = 0) => (status = "idle" /\ shownId = 0 /\ pendingId = 0 /\ failedId = 0)

ShownHasValidId ==
  (status = "shown") <=> (shownId > 0)

NoStaleOverwrite ==
  /\ (status = "shown" /\ pendingId = 0) =>
       (latestHoldId > 0 /\ (shownId = latestHoldId \/ flightStatus[latestHoldId] = "done"))
  /\ (status = "failed") => (failedId = latestHoldId)

EventuallyLoadingClears ==
  (loadingId > 0) ~> (loadingId = 0)
====

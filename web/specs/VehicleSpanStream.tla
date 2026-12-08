---- MODULE VehicleSpanStream ----
\* Formal model of readVehicleSpan SSE event ordering and polling resilience.
\*
\* Production code:
\*   - web/src/server/services/vehicle-span/stream.ts
\*       readVehicleSpan
\*
\* Promises:
\*   1. NoPositionBeforeSpan: a "position" event is never yielded before the
\*      opening "span" frame has been emitted.
\*   2. TransientErrorNeverCrashesActiveStream: when GuardPollErrors = TRUE,
\*      a transient vehicle-read failure while active keeps the stream streaming
\*      rather than crashing into an errored terminal state.

EXTENDS Naturals

CONSTANTS
  GuardPollErrors \* TRUE: readVehicle inside polling loop uses readOrNull

VARIABLES
  phase,          \* "init" | "waiting" | "streaming" | "closed" | "crashed"
  emittedSpan,    \* BOOLEAN
  emittedPos,     \* BOOLEAN
  clientActive    \* BOOLEAN

vars == <<phase, emittedSpan, emittedPos, clientActive>>

Init ==
  /\ phase = "init"
  /\ emittedSpan = FALSE
  /\ emittedPos = FALSE
  /\ clientActive = TRUE

EmitPlaceAndWait ==
  /\ phase = "init"
  /\ clientActive = TRUE
  /\ phase' = "waiting"
  /\ UNCHANGED <<emittedSpan, emittedPos, clientActive>>

EmitSpan ==
  /\ phase \in {"init", "waiting"}
  /\ clientActive = TRUE
  /\ phase' = "streaming"
  /\ emittedSpan' = TRUE
  /\ UNCHANGED <<emittedPos, clientActive>>

EmitPosition ==
  /\ phase = "streaming"
  /\ clientActive = TRUE
  /\ emittedPos' = TRUE
  /\ UNCHANGED <<phase, emittedSpan, clientActive>>

TransientPollFailure ==
  /\ phase = "streaming"
  /\ clientActive = TRUE
  /\ phase' = IF GuardPollErrors THEN "streaming" ELSE "crashed"
  /\ UNCHANGED <<emittedSpan, emittedPos, clientActive>>

ClientDisconnect ==
  /\ clientActive = TRUE
  /\ phase \in {"init", "waiting", "streaming"}
  /\ clientActive' = FALSE
  /\ phase' = "closed"
  /\ UNCHANGED <<emittedSpan, emittedPos>>

StreamClosed ==
  /\ phase = "closed"
  /\ UNCHANGED vars

Next ==
  \/ EmitPlaceAndWait
  \/ EmitSpan
  \/ EmitPosition
  \/ TransientPollFailure
  \/ ClientDisconnect
  \/ StreamClosed

Spec ==
  /\ Init
  /\ [][Next]_vars

TypeOK ==
  /\ phase \in {"init", "waiting", "streaming", "closed", "crashed"}
  /\ emittedSpan \in BOOLEAN
  /\ emittedPos \in BOOLEAN
  /\ clientActive \in BOOLEAN

NoPositionBeforeSpan ==
  emittedPos => emittedSpan

TransientErrorNeverCrashesActiveStream ==
  phase /= "crashed"
====

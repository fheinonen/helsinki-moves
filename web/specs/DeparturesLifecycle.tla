---- MODULE DeparturesLifecycle ----
\* Formal model of AppController departures request replacement, voice line-intent
\* preemption, and HoldSession + ExtendPermit later-departures lifecycle.
\*
\* Production code:
\*   - web/src/client/app/app-controller.ts
\*       createRequestToken, applyDeparturesRequest, resolveVoiceLineIntent,
\*       loadLaterDepartures, appendHeldSuffix, failHeldSuffix, noteScrollPush
\*   - web/src/client/app/hold-scroll.ts
\*       createHoldSession (push, reset, settle)
\*
\* Promises:
\*   1. ConsistentBoardWriter: a superseded departures request or voice line-intent
\*      search can never overwrite the board state after a newer request has settled.
\*   2. ActiveExtendStaysHeld: an aborted/superseded later-departures request can
\*      never prematurely settle a newer in-flight extend request's HoldSession.
\*   3. EventuallyPrimarySettled: under weak fairness on request completion, every
\*      active primary request eventually settles the board to ready or error.

EXTENDS Naturals

CONSTANTS
  MaxPrimaryReqs,   \* bound on total primary + voice line-intent requests
  MaxExtendReqs,    \* bound on total later-departures extend flights
  GuardVoiceToken,  \* TRUE: resolveVoiceLineIntent acquires createRequestToken()
  GuardExtendId     \* TRUE: ExtendPermit tracks activeExtendId

VARIABLES
  activeReq,        \* AppController.activeRequestId
  nextReq,          \* next request id to allocate (1..MaxPrimaryReqs + 1)
  primaryStatus,    \* [1..MaxPrimaryReqs -> {"unused", "inflight", "done"}]
  primaryKind,      \* [1..MaxPrimaryReqs -> {"none", "normal", "voice"}]
  loadState,        \* AppStore.loadState: "idle" | "loading" | "ready" | "error"
  lastWriterReq,    \* request id that last transitioned loadState to ready/error
  holdPhase,        \* HoldSession.phase: "idle" | "arrived" | "held"
  armedExtend,      \* extend id currently holding holdPhase = "held" (0 = none)
  activeExtend,     \* AppController.activeExtendId (0 = none)
  nextExtend,       \* next extend id to allocate (1..MaxExtendReqs + 1)
  extendStatus,     \* [1..MaxExtendReqs -> {"unused", "inflight", "aborted", "done"}]
  extendReqId       \* [1..MaxExtendReqs -> 0..MaxPrimaryReqs]: permit.requestId

vars == <<
  activeReq, nextReq, primaryStatus, primaryKind, loadState, lastWriterReq,
  holdPhase, armedExtend, activeExtend, nextExtend, extendStatus, extendReqId
>>

PrimaryIds == 1..MaxPrimaryReqs
ExtendIds == 1..MaxExtendReqs

AbortInFlightExtends ==
  [e \in ExtendIds |-> IF extendStatus[e] = "inflight" THEN "aborted" ELSE extendStatus[e]]

Init ==
  /\ activeReq = 0
  /\ nextReq = 1
  /\ primaryStatus = [r \in PrimaryIds |-> "unused"]
  /\ primaryKind = [r \in PrimaryIds |-> "none"]
  /\ loadState = "idle"
  /\ lastWriterReq = 0
  /\ holdPhase = "idle"
  /\ armedExtend = 0
  /\ activeExtend = 0
  /\ nextExtend = 1
  /\ extendStatus = [e \in ExtendIds |-> "unused"]
  /\ extendReqId = [e \in ExtendIds |-> 0]

\* loadDeparturesForCurrentState / loadDeparturesForCoordinates / loadNearbyFromDevice
StartNormalRequest ==
  /\ nextReq <= MaxPrimaryReqs
  /\ activeReq' = nextReq
  /\ nextReq' = nextReq + 1
  /\ primaryStatus' = [primaryStatus EXCEPT ![nextReq] = "inflight"]
  /\ primaryKind' = [primaryKind EXCEPT ![nextReq] = "normal"]
  /\ loadState' = "loading"
  /\ holdPhase' = "idle"
  /\ armedExtend' = 0
  /\ extendStatus' = AbortInFlightExtends
  /\ activeExtend' = IF GuardExtendId THEN 0 ELSE activeExtend
  /\ UNCHANGED <<lastWriterReq, nextExtend, extendReqId>>

\* resolveVoiceLineIntent
StartVoiceLineIntent ==
  /\ nextReq <= MaxPrimaryReqs
  /\ activeReq' = IF GuardVoiceToken THEN nextReq ELSE activeReq
  /\ nextReq' = nextReq + 1
  /\ primaryStatus' = [primaryStatus EXCEPT ![nextReq] = "inflight"]
  /\ primaryKind' = [primaryKind EXCEPT ![nextReq] = "voice"]
  /\ holdPhase' = IF GuardVoiceToken THEN "idle" ELSE holdPhase
  /\ armedExtend' = IF GuardVoiceToken THEN 0 ELSE armedExtend
  /\ extendStatus' = IF GuardVoiceToken THEN AbortInFlightExtends ELSE extendStatus
  /\ activeExtend' = IF GuardVoiceToken /\ GuardExtendId THEN 0 ELSE activeExtend
  /\ UNCHANGED <<loadState, lastWriterReq, nextExtend, extendReqId>>

\* applyDeparturesRequest (success) or resolveVoiceLineIntent (winner applied)
CompletePrimary(r) ==
  /\ primaryStatus[r] = "inflight"
  /\ primaryStatus' = [primaryStatus EXCEPT ![r] = "done"]
  /\ LET writes ==
       IF primaryKind[r] = "normal"
         THEN r = activeReq
         ELSE (~GuardVoiceToken) \/ (r = activeReq)
     IN
       /\ loadState' = IF writes THEN "ready" ELSE loadState
       /\ lastWriterReq' = IF writes THEN r ELSE lastWriterReq
  /\ UNCHANGED <<
       activeReq, nextReq, primaryKind, holdPhase, armedExtend,
       activeExtend, nextExtend, extendStatus, extendReqId
     >>

\* applyDeparturesRequest (final failure after retries)
FailPrimary(r) ==
  /\ primaryStatus[r] = "inflight"
  /\ primaryKind[r] = "normal"
  /\ primaryStatus' = [primaryStatus EXCEPT ![r] = "done"]
  /\ LET writes == (r = activeReq)
     IN
       /\ loadState' = IF writes THEN "error" ELSE loadState
       /\ lastWriterReq' = IF writes THEN r ELSE lastWriterReq
  /\ UNCHANGED <<
       activeReq, nextReq, primaryKind, holdPhase, armedExtend,
       activeExtend, nextExtend, extendStatus, extendReqId
     >>

\* noteScrollPush (downward push at document end, idle -> arrived)
PushDownArrive ==
  /\ loadState = "ready"
  /\ holdPhase = "idle"
  /\ holdPhase' = "arrived"
  /\ UNCHANGED <<
       activeReq, nextReq, primaryStatus, primaryKind, loadState, lastWriterReq,
       armedExtend, activeExtend, nextExtend, extendStatus, extendReqId
     >>

\* noteScrollPush (second downward push at end -> loadLaterDepartures)
PushDownExtend ==
  /\ loadState = "ready"
  /\ holdPhase = "arrived"
  /\ nextExtend <= MaxExtendReqs
  /\ holdPhase' = "held"
  /\ armedExtend' = nextExtend
  /\ activeExtend' = nextExtend
  /\ nextExtend' = nextExtend + 1
  /\ extendStatus' = [e \in ExtendIds |->
       IF e = nextExtend THEN "inflight"
       ELSE IF extendStatus[e] = "inflight" THEN "aborted"
       ELSE extendStatus[e]]
  /\ extendReqId' = [extendReqId EXCEPT ![nextExtend] = activeReq]
  /\ UNCHANGED <<activeReq, nextReq, primaryStatus, primaryKind, loadState, lastWriterReq>>

\* noteScrollPush (upward push or scrolled away from end -> HoldSession returns to idle)
ScrollUp ==
  /\ holdPhase /= "idle" \/ armedExtend /= 0
  /\ holdPhase' = "idle"
  /\ armedExtend' = 0
  /\ UNCHANGED <<
       activeReq, nextReq, primaryStatus, primaryKind, loadState, lastWriterReq,
       activeExtend, nextExtend, extendStatus, extendReqId
     >>

\* appendHeldSuffix ("grew" | "empty") or failHeldSuffix ("failed")
SettleExtend(e, outcome) ==
  /\ extendStatus[e] \in {"inflight", "aborted"}
  /\ (extendStatus[e] = "aborted") => (outcome = "failed")
  /\ extendStatus' = [extendStatus EXCEPT ![e] = "done"]
  /\ LET permitValid ==
       /\ loadState = "ready"
       /\ extendReqId[e] = activeReq
       /\ (IF GuardExtendId THEN e = activeExtend ELSE TRUE)
     IN
       /\ holdPhase' =
            IF permitValid /\ holdPhase = "held"
              THEN (IF outcome = "empty" THEN "held" ELSE "arrived")
              ELSE holdPhase
       /\ armedExtend' =
            IF permitValid /\ holdPhase = "held" /\ e = armedExtend /\ outcome /= "empty"
              THEN 0
              ELSE armedExtend
  /\ UNCHANGED <<
       activeReq, nextReq, primaryStatus, primaryKind, loadState, lastWriterReq,
       activeExtend, nextExtend, extendReqId
     >>

Next ==
  \/ StartNormalRequest
  \/ StartVoiceLineIntent
  \/ \E r \in PrimaryIds : CompletePrimary(r) \/ FailPrimary(r)
  \/ PushDownArrive
  \/ PushDownExtend
  \/ ScrollUp
  \/ \E e \in ExtendIds, o \in {"grew", "empty", "failed"} : SettleExtend(e, o)

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ \A r \in PrimaryIds : WF_vars(CompletePrimary(r) \/ FailPrimary(r))

TypeOK ==
  /\ activeReq \in 0..MaxPrimaryReqs
  /\ nextReq \in 1..(MaxPrimaryReqs + 1)
  /\ primaryStatus \in [PrimaryIds -> {"unused", "inflight", "done"}]
  /\ primaryKind \in [PrimaryIds -> {"none", "normal", "voice"}]
  /\ loadState \in {"idle", "loading", "ready", "error"}
  /\ lastWriterReq \in 0..MaxPrimaryReqs
  /\ holdPhase \in {"idle", "arrived", "held"}
  /\ armedExtend \in 0..MaxExtendReqs
  /\ activeExtend \in 0..MaxExtendReqs
  /\ nextExtend \in 1..(MaxExtendReqs + 1)
  /\ extendStatus \in [ExtendIds -> {"unused", "inflight", "aborted", "done"}]
  /\ extendReqId \in [ExtendIds -> 0..MaxPrimaryReqs]

\* Promise 1: Once the latest initiated request finishes, no older request may overwrite the board.
ConsistentBoardWriter ==
  (loadState \in {"ready", "error"}) =>
    (lastWriterReq = nextReq - 1 \/ primaryStatus[nextReq - 1] = "inflight")

\* Promise 2: While the armed extend request is still in flight, HoldSession stays held.
ActiveExtendStaysHeld ==
  (armedExtend > 0 /\ extendStatus[armedExtend] = "inflight") =>
    (holdPhase = "held")

\* Promise 3 (liveness): Any loading state eventually settles to ready or error.
EventuallyPrimarySettled ==
  (loadState = "loading") ~> (loadState \in {"ready", "error"})
====

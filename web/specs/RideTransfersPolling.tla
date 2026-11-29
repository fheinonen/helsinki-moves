---- MODULE RideTransfersPolling ----
\* Formal model of RideTransfersController polling, exit-stop switching,
\* mode-tab switching, stopPolling invalidation, and watched-transfer state.
\*
\* Production code:
\*   - web/src/client/features/ride/ride-transfers-view.ts
\*       createRideTransfersController (sync, pollOnce, stopPolling, toggleDrawer,
\*       selectModeTab, watch/unwatch, boardTransfer)
\*   - web/src/client/app/app-store.ts
\*       startRide, clearRide, setRideExitStop, setRideTransfer
\*
\* Promises:
\*   1. ResponseMatchesCurrentExit: any stored transfer response belongs to the
\*      currently pinned exit stop (never stale transfers from a previous exit).
\*   2. ResponseMatchesRequestedMode: when a transfer mode tab is selected, the
\*      stored response matches that mode.
\*   3. WatchRequiresRideAndExit: a watched transfer cannot exist without an
\*      active ride and a pinned exit stop.

EXTENDS Naturals

CONSTANTS
  Exits,            \* e.g. {"e1", "e2"}
  Modes,            \* e.g. {"BUS", "TRAM"}
  MaxPolls,         \* bound on pollOnce invocations
  BumpTokenOnStop,  \* TRUE: stopPolling() increments requestToken & pollOnce checks abort
  GuardModeMatch    \* TRUE: pollOnce ignores responses whose mode mismatches requestedMode

VARIABLES
  rideActive,       \* store.ride.tripId /= null
  currentExit,      \* "none" \cup Exits
  drawerOpen,       \* RideTransfersController.drawerOpen
  watchedTransfer,  \* BOOLEAN (store.ride.transferTripId /= null)
  requestedMode,    \* "none" \cup Modes
  polling,          \* pollTimer /= null
  requestToken,     \* monotonic invalidation token
  nextPoll,         \* next poll slot (1..MaxPolls + 1)
  pollStatus,       \* [1..MaxPolls -> {"unused", "inflight", "aborted", "done"}]
  pollToken,        \* [1..MaxPolls -> Nat]
  pollExit,         \* [1..MaxPolls -> {"none"} \cup Exits]
  pollMode,         \* [1..MaxPolls -> {"none"} \cup Modes]
  hasResponse,      \* response /= null
  responseExit,     \* exit stop that produced response ("none" when hasResponse = FALSE)
  responseMode      \* mode of response ("none" when hasResponse = FALSE)

vars == <<
  rideActive, currentExit, drawerOpen, watchedTransfer, requestedMode,
  polling, requestToken, nextPoll, pollStatus, pollToken, pollExit, pollMode,
  hasResponse, responseExit, responseMode
>>

PollIds == 1..MaxPolls
MaxTokens == MaxPolls * 4

AbortInFlightPolls ==
  [p \in PollIds |-> IF pollStatus[p] = "inflight" THEN "aborted" ELSE pollStatus[p]]

Init ==
  /\ rideActive = FALSE
  /\ currentExit = "none"
  /\ drawerOpen = FALSE
  /\ watchedTransfer = FALSE
  /\ requestedMode = "none"
  /\ polling = FALSE
  /\ requestToken = 0
  /\ nextPoll = 1
  /\ pollStatus = [p \in PollIds |-> "unused"]
  /\ pollToken = [p \in PollIds |-> 0]
  /\ pollExit = [p \in PollIds |-> "none"]
  /\ pollMode = [p \in PollIds |-> "none"]
  /\ hasResponse = FALSE
  /\ responseExit = "none"
  /\ responseMode = "none"

\* AppStore.startRide
StartRide ==
  /\ ~rideActive
  /\ rideActive' = TRUE
  /\ UNCHANGED <<
       currentExit, drawerOpen, watchedTransfer, requestedMode, polling,
       requestToken, nextPoll, pollStatus, pollToken, pollExit, pollMode,
       hasResponse, responseExit, responseMode
     >>

\* AppStore.clearRide + RideTransfersController.sync(active: false) -> stopPolling()
ClearRide ==
  /\ rideActive
  /\ requestToken < MaxTokens
  /\ rideActive' = FALSE
  /\ currentExit' = "none"
  /\ drawerOpen' = FALSE
  /\ watchedTransfer' = FALSE
  /\ requestedMode' = "none"
  /\ polling' = FALSE
  /\ requestToken' = IF BumpTokenOnStop THEN requestToken + 1 ELSE requestToken
  /\ pollStatus' = AbortInFlightPolls
  /\ hasResponse' = FALSE
  /\ responseExit' = "none"
  /\ responseMode' = "none"
  /\ UNCHANGED <<nextPoll, pollToken, pollExit, pollMode>>

\* AppStore.setRideExitStop(e) + RideTransfersController.sync
\* Changing exit stop closes the drawer, clears watched transfer & response, and stops polling.
ChangeExit(e) ==
  /\ rideActive
  /\ e \in Exits
  /\ e /= currentExit
  /\ requestToken < MaxTokens
  /\ currentExit' = e
  /\ drawerOpen' = FALSE
  /\ watchedTransfer' = FALSE
  /\ requestedMode' = "none"
  /\ polling' = FALSE
  /\ requestToken' = IF BumpTokenOnStop THEN requestToken + 1 ELSE requestToken
  /\ pollStatus' = AbortInFlightPolls
  /\ hasResponse' = FALSE
  /\ responseExit' = "none"
  /\ responseMode' = "none"
  /\ UNCHANGED <<rideActive, nextPoll, pollToken, pollExit, pollMode>>

\* RideTransfersController.toggleDrawer (open -> starts pollOnce)
OpenDrawer ==
  /\ rideActive
  /\ currentExit /= "none"
  /\ ~drawerOpen
  /\ nextPoll <= MaxPolls
  /\ requestToken < MaxTokens
  /\ drawerOpen' = TRUE
  /\ polling' = TRUE
  /\ requestToken' = requestToken + 1
  /\ nextPoll' = nextPoll + 1
  /\ pollStatus' = [p \in PollIds |->
       IF p = nextPoll THEN "inflight"
       ELSE IF pollStatus[p] = "inflight" THEN "aborted"
       ELSE pollStatus[p]]
  /\ pollToken' = [pollToken EXCEPT ![nextPoll] = requestToken + 1]
  /\ pollExit' = [pollExit EXCEPT ![nextPoll] = currentExit]
  /\ pollMode' = [pollMode EXCEPT ![nextPoll] = requestedMode]
  /\ UNCHANGED <<
       rideActive, currentExit, watchedTransfer, requestedMode,
       hasResponse, responseExit, responseMode
     >>

\* RideTransfersController.toggleDrawer (close; stops polling if not watching a transfer)
CloseDrawer ==
  /\ drawerOpen
  /\ requestToken < MaxTokens
  /\ drawerOpen' = FALSE
  /\ IF watchedTransfer
       THEN UNCHANGED <<polling, requestToken, pollStatus>>
       ELSE /\ polling' = FALSE
            /\ requestToken' = IF BumpTokenOnStop THEN requestToken + 1 ELSE requestToken
            /\ pollStatus' = AbortInFlightPolls
  /\ UNCHANGED <<
       rideActive, currentExit, watchedTransfer, requestedMode,
       nextPoll, pollToken, pollExit, pollMode,
       hasResponse, responseExit, responseMode
     >>

\* RideTransfersController mode tab click -> clears response and starts new pollOnce
SelectModeTab(m) ==
  /\ drawerOpen
  /\ hasResponse
  /\ m \in Modes
  /\ m /= requestedMode
  /\ nextPoll <= MaxPolls
  /\ requestToken < MaxTokens
  /\ requestedMode' = m
  /\ hasResponse' = FALSE
  /\ responseExit' = "none"
  /\ responseMode' = "none"
  /\ polling' = TRUE
  /\ requestToken' = requestToken + 1
  /\ nextPoll' = nextPoll + 1
  /\ pollStatus' = [p \in PollIds |->
       IF p = nextPoll THEN "inflight"
       ELSE IF pollStatus[p] = "inflight" THEN "aborted"
       ELSE pollStatus[p]]
  /\ pollToken' = [pollToken EXCEPT ![nextPoll] = requestToken + 1]
  /\ pollExit' = [pollExit EXCEPT ![nextPoll] = currentExit]
  /\ pollMode' = [pollMode EXCEPT ![nextPoll] = m]
  /\ UNCHANGED <<rideActive, currentExit, drawerOpen, watchedTransfer>>

\* User clicks a transfer row to watch it
WatchTransfer ==
  /\ rideActive
  /\ currentExit /= "none"
  /\ drawerOpen
  /\ hasResponse
  /\ ~watchedTransfer
  /\ watchedTransfer' = TRUE
  /\ drawerOpen' = FALSE
  /\ requestedMode' = responseMode
  /\ UNCHANGED <<
       rideActive, currentExit, polling, requestToken, nextPoll,
       pollStatus, pollToken, pollExit, pollMode,
       hasResponse, responseExit, responseMode
     >>

\* User clicks Unwatch
UnwatchTransfer ==
  /\ watchedTransfer
  /\ requestToken < MaxTokens
  /\ watchedTransfer' = FALSE
  /\ IF drawerOpen
       THEN UNCHANGED <<polling, requestToken, pollStatus>>
       ELSE /\ polling' = FALSE
            /\ requestToken' = IF BumpTokenOnStop THEN requestToken + 1 ELSE requestToken
            /\ pollStatus' = AbortInFlightPolls
  /\ UNCHANGED <<
       rideActive, currentExit, drawerOpen, requestedMode,
       nextPoll, pollToken, pollExit, pollMode,
       hasResponse, responseExit, responseMode
     >>

\* loadTransfers resolves (note: an aborted fetch may still resolve if settled before abort)
PollResolve(p, mode) ==
  /\ pollStatus[p] \in {"inflight", "aborted"}
  /\ mode \in Modes
  /\ (pollMode[p] /= "none") => (mode = pollMode[p])
  /\ pollStatus' = [pollStatus EXCEPT ![p] = "done"]
  /\ LET accepted ==
       /\ pollToken[p] = requestToken
       /\ (IF BumpTokenOnStop THEN pollStatus[p] = "inflight" ELSE TRUE)
       /\ (IF GuardModeMatch THEN (requestedMode = "none" \/ mode = requestedMode) ELSE TRUE)
     IN
       IF accepted
         THEN /\ hasResponse' = TRUE
              /\ responseExit' = pollExit[p]
              /\ responseMode' = mode
         ELSE UNCHANGED <<hasResponse, responseExit, responseMode>>
  /\ UNCHANGED <<
       rideActive, currentExit, drawerOpen, watchedTransfer, requestedMode,
       polling, requestToken, nextPoll, pollToken, pollExit, pollMode
     >>

\* loadTransfers rejects
PollFail(p) ==
  /\ pollStatus[p] \in {"inflight", "aborted"}
  /\ pollStatus' = [pollStatus EXCEPT ![p] = "done"]
  /\ UNCHANGED <<
       rideActive, currentExit, drawerOpen, watchedTransfer, requestedMode,
       polling, requestToken, nextPoll, pollToken, pollExit, pollMode,
       hasResponse, responseExit, responseMode
     >>

Next ==
  \/ StartRide
  \/ ClearRide
  \/ \E e \in Exits : ChangeExit(e)
  \/ OpenDrawer
  \/ CloseDrawer
  \/ \E m \in Modes : SelectModeTab(m)
  \/ WatchTransfer
  \/ UnwatchTransfer
  \/ \E p \in PollIds, m \in Modes : PollResolve(p, m)
  \/ \E p \in PollIds : PollFail(p)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ rideActive \in BOOLEAN
  /\ currentExit \in ({"none"} \cup Exits)
  /\ drawerOpen \in BOOLEAN
  /\ watchedTransfer \in BOOLEAN
  /\ requestedMode \in ({"none"} \cup Modes)
  /\ polling \in BOOLEAN
  /\ requestToken \in 0..MaxTokens
  /\ nextPoll \in 1..(MaxPolls + 1)
  /\ pollStatus \in [PollIds -> {"unused", "inflight", "aborted", "done"}]
  /\ pollToken \in [PollIds -> 0..MaxTokens]
  /\ pollExit \in [PollIds -> ({"none"} \cup Exits)]
  /\ pollMode \in [PollIds -> ({"none"} \cup Modes)]
  /\ hasResponse \in BOOLEAN
  /\ responseExit \in ({"none"} \cup Exits)
  /\ responseMode \in ({"none"} \cup Modes)

\* Promise 1: Any visible transfer response belongs to the current exit stop.
ResponseMatchesCurrentExit ==
  hasResponse => (responseExit = currentExit /\ currentExit /= "none")

\* Promise 2: When a transfer mode tab is selected, the visible response matches it.
ResponseMatchesRequestedMode ==
  (hasResponse /\ requestedMode /= "none") => (responseMode = requestedMode)

\* Promise 3: Watching a transfer requires an active ride and a pinned exit stop.
WatchRequiresRideAndExit ==
  watchedTransfer => (rideActive /\ currentExit /= "none")
====

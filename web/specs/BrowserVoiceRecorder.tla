---- MODULE BrowserVoiceRecorder ----
\* Formal model of BrowserVoiceRecorder capture lifecycle and Safari post-stop grace timer.
\*
\* Production code:
\*   - web/src/client/features/voice/browser-voice-recorder.ts
\*       createBrowserVoiceRecorder().capture
\*
\* Promises:
\*   1. SettledCleansResources: once capture settles, both stopTimer and graceTimer
\*      are cleared and microphone tracks are stopped.
\*   2. AtMostOnceSettlement: capture resolves or rejects at most once even when
\*      late dataavailable, stop, error, or timer callbacks race.
\*   3. EventuallySettled: under weak fairness on recorder/timer completion, every
\*      started capture eventually settles.

EXTENDS Naturals

CONSTANTS
  ClearGraceOnData \* TRUE: inactive dataavailable clears graceTimer before settling

VARIABLES
  phase,           \* "recording" | "stopping" | "settled"
  stopTimerArmed,  \* BOOLEAN
  graceTimerArmed, \* BOOLEAN
  tracksOpen,      \* BOOLEAN
  hasData,         \* BOOLEAN
  settlementCount  \* 0..2

vars == <<phase, stopTimerArmed, graceTimerArmed, tracksOpen, hasData, settlementCount>>

Init ==
  /\ phase = "recording"
  /\ stopTimerArmed = TRUE
  /\ graceTimerArmed = FALSE
  /\ tracksOpen = TRUE
  /\ hasData = FALSE
  /\ settlementCount = 0

DataChunkWhileRecording ==
  /\ phase = "recording"
  /\ hasData' = TRUE
  /\ UNCHANGED <<phase, stopTimerArmed, graceTimerArmed, tracksOpen, settlementCount>>

StopTimerFire ==
  /\ phase = "recording"
  /\ stopTimerArmed = TRUE
  /\ phase' = "stopping"
  /\ stopTimerArmed' = FALSE
  /\ graceTimerArmed' = TRUE
  /\ UNCHANGED <<tracksOpen, hasData, settlementCount>>

DataAvailableAfterStop ==
  /\ phase = "stopping"
  /\ hasData' = TRUE
  /\ phase' = "settled"
  /\ stopTimerArmed' = FALSE
  /\ graceTimerArmed' = IF ClearGraceOnData THEN FALSE ELSE graceTimerArmed
  /\ tracksOpen' = FALSE
  /\ settlementCount' = settlementCount + 1

GraceTimerFire ==
  /\ phase = "stopping"
  /\ graceTimerArmed = TRUE
  /\ phase' = "settled"
  /\ stopTimerArmed' = FALSE
  /\ graceTimerArmed' = FALSE
  /\ tracksOpen' = FALSE
  /\ settlementCount' = settlementCount + 1
  /\ UNCHANGED hasData

RecorderError ==
  /\ phase \in {"recording", "stopping"}
  /\ phase' = "settled"
  /\ stopTimerArmed' = FALSE
  /\ graceTimerArmed' = FALSE
  /\ tracksOpen' = FALSE
  /\ settlementCount' = settlementCount + 1
  /\ UNCHANGED hasData

LateCallbackIgnored ==
  /\ phase = "settled"
  /\ UNCHANGED vars

Next ==
  \/ DataChunkWhileRecording
  \/ StopTimerFire
  \/ DataAvailableAfterStop
  \/ GraceTimerFire
  \/ RecorderError
  \/ LateCallbackIgnored

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(StopTimerFire \/ DataAvailableAfterStop \/ GraceTimerFire \/ RecorderError)

TypeOK ==
  /\ phase \in {"recording", "stopping", "settled"}
  /\ stopTimerArmed \in BOOLEAN
  /\ graceTimerArmed \in BOOLEAN
  /\ tracksOpen \in BOOLEAN
  /\ hasData \in BOOLEAN
  /\ settlementCount \in 0..2

SettledCleansResources ==
  (phase = "settled") => (~stopTimerArmed /\ ~graceTimerArmed /\ ~tracksOpen)

AtMostOnceSettlement ==
  settlementCount <= 1

EventuallySettled ==
  (phase \in {"recording", "stopping"}) ~> (phase = "settled")
====

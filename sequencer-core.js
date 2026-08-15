'use strict';

const DEFAULT_STEP_COUNT = 16;
const MAX_STEP_COUNT = 64; // matches live.step's nstep range (1-64)

// Low-register "control keyboard": C0 silently resets the sequence, and
// C1 upward (one semitone at a time) jumps to a specific starting step
// instead of the usual "different note -> step 1". See startStepForNote().
const RESET_NOTE = 24; // C0
const START_STEP_BASE_NOTE = 36; // C1 -> step 1
const START_STEP_PER_SEMITONE = 4; // C#1 -> step 4, D1 -> step 8, D#1 -> step 12, ...
const START_STEP_MAX = 60;

function createState() {
  return {
    step: 0,
    lastNote: null,
  };
}

function isResetNote(note) {
  return note === RESET_NOTE;
}

// Returns the 0-based step a "control keyboard" note should jump to, or null
// if the note isn't one of them (in which case normal advance/reset applies).
// C1 (offset 0) -> step 1, C#1 (offset 1) -> step 4, D1 (offset 2) -> step 8,
// D#1 (offset 3) -> step 12, ... up through whatever offset reaches step 60.
function startStepForNote(note) {
  const offset = note - START_STEP_BASE_NOTE;
  if (offset < 0) return null;
  const stepOneIndexed = Math.max(1, START_STEP_PER_SEMITONE * offset);
  if (stepOneIndexed > START_STEP_MAX) return null;
  return stepOneIndexed - 1;
}

// Decides the next step index (0-based) for an incoming note-on, and updates
// state. Does not know about candidate pitches -- that's a separate lookup
// (see pickCandidate), because with live.step the candidate data has to be
// fetched asynchronously after the step is decided. stepCount is the current
// nstep setting (live.step's step count is user-adjustable, 1-64).
// forcedStartStep, when not null, replaces the usual "reset to 0" target for
// a new/different note (see startStepForNote) -- repeating the same note
// still just advances by one from wherever it last landed.
function advanceStep(state, incomingNote, stepCount, forcedStartStep) {
  stepCount = stepCount || DEFAULT_STEP_COUNT;
  if (state.lastNote === null || incomingNote !== state.lastNote) {
    state.step = forcedStartStep != null ? forcedStartStep : 0;
  } else {
    state.step = (state.step + 1) % stepCount;
  }
  state.lastNote = incomingNote;
  return state.step;
}

function pickCandidate(candidates, rng) {
  rng = rng || Math.random;
  if (!candidates || candidates.length === 0) return null;
  const i = Math.floor(rng() * candidates.length);
  return candidates[Math.min(i, candidates.length - 1)];
}

module.exports = {
  DEFAULT_STEP_COUNT,
  MAX_STEP_COUNT,
  RESET_NOTE,
  createState,
  isResetNote,
  startStepForNote,
  advanceStep,
  pickCandidate,
};

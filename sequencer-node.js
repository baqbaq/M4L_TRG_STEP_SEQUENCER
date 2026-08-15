'use strict';

// Max/Live patch wiring (see build-amxd.js / README.md), all through node.script's
// single inlet, dispatched by message selector:
//
//   notein -> pack 0 0 0 -> prepend note -> "note <note> <velocity> <channel>"
//   nstep number box -> "nstep <n>" -> keeps our wraparound in sync with
//   live.step's own step count (1-64, user-adjustable)
//
//   On a note-on, we decide the next step (0..nstep-1) ourselves (advanceStep,
//   already unit-tested) and ask Max to fetch that step's data from all 3 live.step
//   sequences (our "up to 3 candidates" layers) via:
//     outlet 0 -> "stepquery <step 1-indexed> <velocity> <channel>"
//   Max queries live.step (target_seq 1/2/3, getstep <n>) and sends the 3
//   replies back concatenated as 18 numbers (3 x [idx pitch vel dur extra1 extra2]):
//     "stepresult <18 numbers>" -> inlet 0
//   We then pick randomly among the candidates with velocity > 0 and output the
//   final note.
//
//   Note-offs (velocity 0) don't need a step lookup -- handled immediately.
//
//   Low-register "control keyboard" (see sequencer-core.js): C0 silently
//   resets the step counter (no query, no output). C1 upward jumps to a
//   specific starting step (C1->1, C#1->4, D1->8, D#1->12, ... up to step
//   60), then behaves like any other note (repeat = advance by 1).
//
//   node.script outlet 0 -> route stepquery / unpack 0 0 0 -> noteout (for the
//   plain 3-number note lists this same outlet also carries)
//   node.script outlet 0 -> route setstep -> "set $1" -> live.step (moves the
//   pale-red playhead highlight; live.step's "active" attribute must be on --
//   see build-amxd.js's loadbang -> "target_seq 0, active 1")

const maxApi = require('max-api');
const core = require('./sequencer-core');

const state = core.createState();

// Kept in sync with live.step's own nstep (see build-amxd.js's "nstep" number
// box, 1-64), so the step counter wraps at the same place the UI does.
let nstep = core.DEFAULT_STEP_COUNT;

// The note-on that's currently waiting on a "stepresult" reply. Single slot,
// not a queue: the device is monophonic (see README), so only one trigger is
// ever in flight at a time in normal use.
let pending = null;

// input note -> currently sounding output note, so note-off releases the right thing
const activeOutputNotes = new Map();

maxApi.addHandler('nstep', (n) => {
  nstep = n;
});

maxApi.addHandler('note', (note, velocity, channel) => {
  channel = channel || 1;

  if (velocity > 0) {
    if (core.isResetNote(note)) {
      state.step = 0;
      state.lastNote = null;
      maxApi.outlet('setstep', 1); // show the reset on the playhead highlight, but play nothing
      return;
    }

    const forcedStart = core.startStepForNote(note);
    const step = core.advanceStep(state, note, nstep, forcedStart);
    pending = { inputNote: note, velocity, channel };
    maxApi.outlet('stepquery', step + 1, velocity, channel); // live.step steps are 1-indexed
    maxApi.outlet('setstep', step + 1); // move the playhead highlight, no extra output (live.step "set")
  } else {
    const outNote = activeOutputNotes.get(note);
    if (outNote !== undefined) {
      maxApi.outlet(outNote, 0, channel);
      activeOutputNotes.delete(note);
    }
  }
});

maxApi.addHandler('stepresult', (...vals) => {
  if (!pending) return;
  const { inputNote, velocity, channel } = pending;
  pending = null;

  if (vals.length !== 18) {
    maxApi.post(`sequencer-node: expected 18 stepresult values (3 x 6), got ${vals.length}`);
    return;
  }

  const candidates = [];
  for (let g = 0; g < 3; g++) {
    const base = g * 6; // [idx, pitch, vel, dur, extra1, extra2]
    const pitch = vals[base + 1];
    const stepVelocity = vals[base + 2];
    if (stepVelocity > 0) candidates.push(pitch);
  }
  const outNote = core.pickCandidate(candidates, Math.random);

  const prevOutNote = activeOutputNotes.get(inputNote);
  if (prevOutNote !== undefined) {
    maxApi.outlet(prevOutNote, 0, channel);
  }

  if (outNote === null) {
    activeOutputNotes.delete(inputNote);
    return;
  }

  activeOutputNotes.set(inputNote, outNote);
  maxApi.outlet(outNote, velocity, channel);
});

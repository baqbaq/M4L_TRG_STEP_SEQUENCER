'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_STEP_COUNT,
  MAX_STEP_COUNT,
  RESET_NOTE,
  createState,
  isResetNote,
  startStepForNote,
  advanceStep,
  pickCandidate,
} = require('./sequencer-core');

test('same note repeated advances step 0..15 then wraps (default step count)', () => {
  const state = createState();
  const seen = [];
  for (let i = 0; i < DEFAULT_STEP_COUNT * 2; i++) seen.push(advanceStep(state, 40));

  const expected = [];
  for (let rep = 0; rep < 2; rep++) {
    for (let step = 0; step < DEFAULT_STEP_COUNT; step++) expected.push(step);
  }
  assert.deepEqual(seen, expected);
});

test('wraps at a custom nstep (e.g. 4, or the max of 64)', () => {
  const state4 = createState();
  const seen4 = [];
  for (let i = 0; i < 4 * 2; i++) seen4.push(advanceStep(state4, 40, 4));
  assert.deepEqual(seen4, [0, 1, 2, 3, 0, 1, 2, 3]);

  const state64 = createState();
  for (let i = 0; i < MAX_STEP_COUNT; i++) advanceStep(state64, 40, MAX_STEP_COUNT);
  assert.equal(state64.step, MAX_STEP_COUNT - 1);
  assert.equal(advanceStep(state64, 40, MAX_STEP_COUNT), 0); // wraps
});

test('different note resets to step 0', () => {
  const state = createState();
  advanceStep(state, 40); // step0
  advanceStep(state, 40); // step1
  assert.equal(state.step, 1);

  const step = advanceStep(state, 41); // different note -> reset
  assert.equal(step, 0);
  assert.equal(state.step, 0);
});

test('first note ever also starts at step 0', () => {
  const state = createState();
  const step = advanceStep(state, 50);
  assert.equal(step, 0);
});

test('C0 is the reset note; nothing else is', () => {
  assert.equal(isResetNote(24), true);
  assert.equal(isResetNote(36), false);
  assert.equal(isResetNote(23), false);
});

test('startStepForNote maps C1/C#1/D1/D#1 to step 1/4/8/12 (0-indexed 0/3/7/11)', () => {
  assert.equal(startStepForNote(36), 0); // C1  -> step 1
  assert.equal(startStepForNote(37), 3); // C#1 -> step 4
  assert.equal(startStepForNote(38), 7); // D1  -> step 8
  assert.equal(startStepForNote(39), 11); // D#1 -> step 12
});

test('startStepForNote keeps climbing by 4 steps per semitone up to step 60, then stops', () => {
  assert.equal(startStepForNote(51), 59); // C1+15 semitones -> step 60 (0-indexed 59)
  assert.equal(startStepForNote(52), null); // one more semitone would exceed step 60
});

test('startStepForNote is null below C1 (not a control note)', () => {
  assert.equal(startStepForNote(35), null); // B0
  assert.equal(startStepForNote(24), null); // C0 is handled separately as the reset note
});

test('a control note (e.g. D1) jumps to its mapped step on first/different press, then advances normally on repeat', () => {
  const state = createState();
  const forced = startStepForNote(38); // D1 -> step 8 (0-indexed 7)
  assert.equal(advanceStep(state, 38, 16, forced), 7);
  assert.equal(advanceStep(state, 38, 16, forced), 8); // repeat -> advances by 1, same as any other note
  const differentForced = startStepForNote(36); // switching to C1 -> step 1
  assert.equal(advanceStep(state, 36, 16, differentForced), 0);
});

test('picks randomly among however many candidates are given', () => {
  assert.equal(pickCandidate([10, 20, 30], () => 0), 10);
  assert.equal(pickCandidate([10, 20, 30], () => 0.5), 20);
  assert.equal(pickCandidate([10, 20, 30], () => 0.999), 30);
});

test('works with any candidate count, not just 3 (e.g. 1 or 5)', () => {
  assert.equal(pickCandidate([99], () => 0.999), 99);
  assert.equal(pickCandidate([1, 2, 3, 4, 5], () => 0), 1);
  assert.equal(pickCandidate([1, 2, 3, 4, 5], () => 0.999), 5);
});

test('no candidates returns null (no note fires)', () => {
  assert.equal(pickCandidate([], () => 0), null);
  assert.equal(pickCandidate(null, () => 0), null);
});

test('random distribution sanity check over many trials', () => {
  const counts = { 1: 0, 2: 0, 3: 0 };
  for (let i = 0; i < 3000; i++) counts[pickCandidate([1, 2, 3], Math.random)]++;
  for (const k of [1, 2, 3]) {
    assert.ok(counts[k] > 800 && counts[k] < 1200, `count[${k}]=${counts[k]} out of expected range`);
  }
});

'use strict';
// Regenerates STEP_SEQUENCER_16.amxd's patcher content from scratch.
// .amxd files are a 3-chunk binary container: "ampf" + "meta" + "ptch",
// where "ptch"'s payload is the patcher JSON prefixed by its own byte length.
// Editing the JSON with a text tool would desync that length and corrupt the
// file, so this script parses the chunks, rewrites the JSON, and re-encodes
// the length itself.

const fs = require('fs');
const path = require('path');

const AMXD_PATH = path.join(__dirname, 'STEP_SEQUENCER_16.amxd');

const STEPS = 16; // default nstep at load, and the size of the bulk pitch/velocity templates below
const MAX_STEPS = 64; // matches live.step's nstep range (1-64)
const CANDIDATE_SEQS = 3; // "up to 3 candidates per step" = 3 live.step sequences

function readChunk(buf, offset) {
  const id = buf.toString('ascii', offset, offset + 4);
  const len = buf.readUInt32LE(offset + 4);
  const payloadStart = offset + 8;
  const payloadEnd = payloadStart + len;
  return { id, len, payload: buf.slice(payloadStart, payloadEnd), nextOffset: payloadEnd };
}

function parseAmxd(buf) {
  const c1 = readChunk(buf, 0); // "ampf"
  const c2 = readChunk(buf, c1.nextOffset); // "meta"
  const c3 = readChunk(buf, c2.nextOffset); // "ptch" -> JSON payload
  if (c1.id !== 'ampf' || c2.id !== 'meta' || c3.id !== 'ptch') {
    throw new Error(`unexpected chunk ids: ${c1.id}, ${c2.id}, ${c3.id}`);
  }
  if (c3.nextOffset !== buf.length) {
    throw new Error(`trailing bytes after ptch chunk: ${buf.length - c3.nextOffset}`);
  }
  // ptch payload is the JSON text followed by a trailing NUL terminator byte.
  let jsonBytes = c3.payload;
  if (jsonBytes.length > 0 && jsonBytes[jsonBytes.length - 1] === 0) {
    jsonBytes = jsonBytes.slice(0, jsonBytes.length - 1);
  }

  return {
    headerBytes: buf.slice(0, c2.nextOffset), // ampf+meta chunks, unchanged
    json: JSON.parse(jsonBytes.toString('utf8')),
  };
}

function writeAmxd(headerBytes, jsonObj) {
  const jsonText = JSON.stringify(jsonObj, null, 4);
  const payload = Buffer.concat([Buffer.from(jsonText, 'utf8'), Buffer.from([0])]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(payload.length, 0);
  return Buffer.concat([headerBytes, Buffer.from('ptch', 'ascii'), lenBuf, payload]);
}

function box(id, maxclass, extra) {
  return { box: Object.assign({ id, maxclass }, extra) };
}

function line(srcId, srcOutlet, dstId, dstInlet) {
  return { patchline: { source: [srcId, srcOutlet], destination: [dstId, dstInlet] } };
}

function buildBoxesAndLines() {
  const boxes = [];
  const lines = [];

  // --- note in -> sequencer -> note out chain ---
  const CHAIN_X = 260;
  boxes.push(box('obj-notein', 'newobj', {
    text: 'notein', numinlets: 1, numoutlets: 3, outlettype: ['int', 'int', 'int'],
    patching_rect: [CHAIN_X, 16, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-pack', 'newobj', {
    text: 'pack 0 0 0', numinlets: 3, numoutlets: 1, outlettype: [''],
    patching_rect: [CHAIN_X, 50, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-prependnote', 'newobj', {
    text: 'prepend note', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [CHAIN_X, 84, 100, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  // node.script: 1 inlet (all messages), 2 outlets (0=data, 1=dumpout: stdout/status).
  // @autostart runs the script as soon as the device loads (no "script start" message
  // needed); @watch reloads it automatically whenever the .js file is saved on disk.
  boxes.push(box('obj-nodescript', 'newobj', {
    text: 'node.script sequencer-node.js @autostart 1 @watch 1',
    numinlets: 1, numoutlets: 2, outlettype: ['', ''],
    patching_rect: [CHAIN_X, 118, 260, 20], fontname: 'Arial Bold', fontsize: 10,
    textfile: { filename: 'sequencer-node.js', flags: 0, embed: 0, autowatch: 1 },
  }));
  boxes.push(box('obj-unpack', 'newobj', {
    text: 'unpack 0 0 0', numinlets: 1, numoutlets: 3, outlettype: ['int', 'int', 'int'],
    patching_rect: [CHAIN_X, 240, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-noteout', 'newobj', {
    text: 'noteout', numinlets: 3, numoutlets: 0,
    patching_rect: [CHAIN_X, 274, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));

  lines.push(line('obj-notein', 0, 'obj-pack', 0));
  lines.push(line('obj-notein', 1, 'obj-pack', 1));
  lines.push(line('obj-notein', 2, 'obj-pack', 2));
  lines.push(line('obj-pack', 0, 'obj-prependnote', 0));
  lines.push(line('obj-prependnote', 0, 'obj-nodescript', 0));
  lines.push(line('obj-unpack', 0, 'obj-noteout', 0));
  lines.push(line('obj-unpack', 1, 'obj-noteout', 1));
  lines.push(line('obj-unpack', 2, 'obj-noteout', 2));

  // --- piano-roll step editor: live.step, 3 sequences (= up to 3 candidates per
  // step) x 16 steps. Real piano-key axis + mouse zoom/scroll, both handled
  // natively by the object -- no custom scrolling/labeling needed here.
  // mode=1 (Pitch only) and hiding velocity/duration/extra layers keeps the
  // display to just the piano-roll bars; a freshly-drawn note still gets a
  // nonzero velocity by default, and an erased one goes back to velocity 0,
  // which is what we use as the "unused candidate" sentinel below.
  const STEP_X = 60;
  const STEP_Y = 320;
  boxes.push(box('obj-livestep', 'live.step', {
    numinlets: 1, numoutlets: 5, outlettype: ['', '', '', '', 'int'],
    nseq: CANDIDATE_SEQS, mode: 1,
    velocity_active: 1, duration_active: 0, extra1_active: 0, extra2_active: 0,
    patching_rect: [STEP_X, STEP_Y, 480, 150],
    presentation: 1,
    presentation_rect: [10, 10, 480, 150],
  }));

  boxes.push(box('obj-loadbang-nstep', 'newobj', {
    text: 'loadbang', numinlets: 1, numoutlets: 1, outlettype: ['bang'],
    patching_rect: [STEP_X, STEP_Y - 60, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-msg-nstep-init', 'message', {
    text: `${STEPS}`, numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X, STEP_Y - 30, 40, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  // Step count, adjustable 1-64 (matches live.step's own nstep range). Feeds
  // both live.step (to actually resize the sequence) and node.script (so our
  // own step-advance wraparound stays in sync -- see sequencer-node.js).
  boxes.push(box('obj-lbl-nstep', 'comment', {
    text: 'ステップ数(1-64):', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X + 45, STEP_Y - 30, 100, 18], fontname: 'Arial', fontsize: 10,
    presentation: 1, presentation_rect: [355, 190, 90, 16],
  }));
  boxes.push(box('obj-nb-nstep', 'number', {
    numinlets: 1, numoutlets: 2, outlettype: ['', 'bang'],
    minimum: 1, maximum: MAX_STEPS,
    patching_rect: [STEP_X + 150, STEP_Y - 30, 50, 20],
    presentation: 1, presentation_rect: [450, 188, 40, 18],
  }));
  const nstepMsgId = 'obj-msg-nstep';
  boxes.push(box(nstepMsgId, 'message', {
    text: 'nstep $1', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 150, STEP_Y - 55, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  // Default view spans roughly C1-C7 so C1-C6 is visible without scrolling first.
  const zoomMsgId = 'obj-msg-zoom-default';
  boxes.push(box(zoomMsgId, 'message', {
    text: 'zoom 24 96', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 220, STEP_Y - 30, 80, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  // target_seq 0 = applies to all sequences: turns on the pale-red "current
  // step" playhead highlight for all 3 candidate layers at once.
  const activeMsgId = 'obj-msg-active-default';
  boxes.push(box(activeMsgId, 'message', {
    text: 'target_seq 0, active 1', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 310, STEP_Y - 30, 130, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-loadbang-nstep', 0, 'obj-msg-nstep-init', 0));
  lines.push(line('obj-loadbang-nstep', 0, zoomMsgId, 0));
  lines.push(line('obj-loadbang-nstep', 0, activeMsgId, 0));
  lines.push(line('obj-msg-nstep-init', 0, 'obj-nb-nstep', 0));
  lines.push(line('obj-nb-nstep', 0, nstepMsgId, 0));
  lines.push(line(nstepMsgId, 0, 'obj-livestep', 0));
  lines.push(line(nstepMsgId, 0, 'obj-nodescript', 0)); // keeps advanceStep()'s wraparound in sync
  lines.push(line(zoomMsgId, 0, 'obj-livestep', 0));
  lines.push(line(activeMsgId, 0, 'obj-livestep', 0));

  // Manual zoom controls (mirrors the live.step help patch's "Appearance" tab):
  // two number boxes for the visible pitch range, plus zoom in/out/fit buttons.
  const ZOOM_UI_Y = STEP_Y + 150 + 10;
  boxes.push(box('obj-nb-zoom-lo', 'number', {
    numinlets: 1, numoutlets: 2, outlettype: ['', 'bang'],
    patching_rect: [STEP_X, ZOOM_UI_Y, 50, 20],
    presentation: 1, presentation_rect: [10, 165, 50, 18],
  }));
  boxes.push(box('obj-nb-zoom-hi', 'number', {
    numinlets: 1, numoutlets: 2, outlettype: ['', 'bang'],
    patching_rect: [STEP_X + 55, ZOOM_UI_Y, 50, 20],
    presentation: 1, presentation_rect: [65, 165, 50, 18],
  }));
  boxes.push(box('obj-pak-zoom', 'newobj', {
    text: 'pak 0 0', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X, ZOOM_UI_Y + 25, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-prepend-zoom', 'newobj', {
    text: 'prepend zoom', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X, ZOOM_UI_Y + 50, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-nb-zoom-lo', 0, 'obj-pak-zoom', 0));
  lines.push(line('obj-nb-zoom-hi', 0, 'obj-pak-zoom', 1));
  lines.push(line('obj-pak-zoom', 0, 'obj-prepend-zoom', 0));
  lines.push(line('obj-prepend-zoom', 0, 'obj-livestep', 0));

  const zoomButtons = [
    ['obj-msg-zoomin', 'zoom_in', STEP_X + 130],
    ['obj-msg-zoomout', 'zoom_out', STEP_X + 190],
    ['obj-msg-zoomfit', 'zoom_fit', STEP_X + 250],
  ];
  for (const [id, msgText, x] of zoomButtons) {
    boxes.push(box(id, 'message', {
      text: msgText, numinlets: 2, numoutlets: 1, outlettype: [''],
      patching_rect: [x, ZOOM_UI_Y, 60, 20], fontname: 'Arial Bold', fontsize: 10,
      presentation: 1, presentation_rect: [125 + (x - (STEP_X + 130)), 165, 55, 18],
    }));
    lines.push(line(id, 0, 'obj-livestep', 0));
  }

  // --- candidate-layer selector -------------------------------------------------
  // live.step only displays/edits ONE sequence at a time (whichever target_seq
  // points to). Our query circuit below has to sweep target_seq across 1/2/3 to
  // read all 3 candidate layers on every trigger, which would otherwise leave
  // target_seq on a random value and make mouse edits land on the wrong layer.
  // So: the user picks which candidate (1/2/3) they're currently drawing via
  // one of 3 buttons below (also driving display_seq, so what's shown = what's
  // editable), we remember it in "value editseq", and the query circuit
  // restores target_seq to that remembered value once its sweep is done.
  const SEL_Y = ZOOM_UI_Y + 30;
  boxes.push(box('obj-lbl-candidate', 'comment', {
    text: '編集する候補:', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X, SEL_Y, 90, 18], fontname: 'Arial', fontsize: 10,
    presentation: 1, presentation_rect: [10, 190, 80, 16],
  }));
  boxes.push(box('obj-t-candidate', 'newobj', {
    text: 't i i i', numinlets: 1, numoutlets: 3, outlettype: ['int', 'int', 'int'],
    patching_rect: [STEP_X + 130, SEL_Y + 25, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  for (let s = 1; s <= CANDIDATE_SEQS; s++) {
    boxes.push(box(`obj-msg-candidate-${s}`, 'message', {
      text: `${s}`, numinlets: 2, numoutlets: 1, outlettype: [''],
      patching_rect: [STEP_X + 90 + (s - 1) * 30, SEL_Y, 24, 20], fontname: 'Arial Bold', fontsize: 10,
      presentation: 1, presentation_rect: [90 + (s - 1) * 26, 188, 22, 18],
    }));
    lines.push(line(`obj-msg-candidate-${s}`, 0, 'obj-t-candidate', 0));
  }
  boxes.push(box('obj-msg-targetseq-edit', 'message', {
    text: 'target_seq $1', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 130, SEL_Y + 50, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-msg-displayseq', 'message', {
    text: 'display_seq $1', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 225, SEL_Y + 50, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-value-editseq', 'newobj', {
    text: 'value editseq', numinlets: 1, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 320, SEL_Y + 50, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-t-candidate', 0, 'obj-value-editseq', 0)); // store
  lines.push(line('obj-t-candidate', 1, 'obj-msg-targetseq-edit', 0));
  lines.push(line('obj-t-candidate', 2, 'obj-msg-displayseq', 0));
  lines.push(line('obj-msg-targetseq-edit', 0, 'obj-livestep', 0));
  lines.push(line('obj-msg-displayseq', 0, 'obj-livestep', 0));

  // Display mode: Pitch (drag = move pitch) vs Velocity (drag = adjust the
  // velocity stem shown under each note). Mirrors live.step help patch's
  // "Display mode" dropdown, simplified to the two modes this device uses.
  boxes.push(box('obj-lbl-mode', 'comment', {
    text: '表示モード:', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X + 400, SEL_Y, 80, 18], fontname: 'Arial', fontsize: 10,
    presentation: 1, presentation_rect: [230, 190, 70, 16],
  }));
  boxes.push(box('obj-msg-mode-pitch', 'message', {
    text: 'mode 1', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 400, SEL_Y + 25, 60, 20], fontname: 'Arial Bold', fontsize: 10,
    presentation: 1, presentation_rect: [230, 208, 55, 18],
  }));
  boxes.push(box('obj-msg-mode-velocity', 'message', {
    text: 'mode 2', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 465, SEL_Y + 25, 70, 20], fontname: 'Arial Bold', fontsize: 10,
    presentation: 1, presentation_rect: [290, 208, 65, 18],
  }));
  lines.push(line('obj-msg-mode-pitch', 0, 'obj-livestep', 0));
  lines.push(line('obj-msg-mode-velocity', 0, 'obj-livestep', 0));

  boxes.push(box('obj-loadbang-candidate', 'newobj', {
    text: 'loadbang', numinlets: 1, numoutlets: 1, outlettype: ['bang'],
    patching_rect: [STEP_X + 130, SEL_Y - 30, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-loadbang-candidate', 0, 'obj-msg-candidate-1', 0));

  // Restore chain shared by the query circuit and the "clear all" button below:
  // a bang here reads back the remembered edit target and re-applies it.
  boxes.push(box('obj-prepend-restore-targetseq', 'newobj', {
    text: 'prepend target_seq', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 320, SEL_Y + 75, 120, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-value-editseq', 0, 'obj-prepend-restore-targetseq', 0));
  lines.push(line('obj-prepend-restore-targetseq', 0, 'obj-livestep', 0));

  // --- clear all candidates (all 3 sequences), e.g. to wipe stray test data ---
  const CLR_Y = SEL_Y + 105;
  boxes.push(box('obj-lbl-clearall', 'comment', {
    text: '全候補をクリア:', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X, CLR_Y, 100, 18], fontname: 'Arial', fontsize: 10,
    presentation: 1, presentation_rect: [180, 190, 90, 16],
  }));
  boxes.push(box('obj-button-clearall', 'button', {
    numinlets: 1, numoutlets: 1, outlettype: ['bang'],
    patching_rect: [STEP_X + 100, CLR_Y, 18, 18],
    presentation: 1, presentation_rect: [270, 188, 18, 18],
  }));
  boxes.push(box('obj-t-clearall', 'newobj', {
    text: 't b b b b', numinlets: 1, numoutlets: 4, outlettype: ['bang', 'bang', 'bang', 'bang'],
    patching_rect: [STEP_X + 100, CLR_Y + 25, 70, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-button-clearall', 0, 'obj-t-clearall', 0));
  lines.push(line('obj-t-clearall', 0, 'obj-value-editseq', 0)); // outlet0 fires last -> restore

  // live.step's "reset" message takes no arguments and just deactivates the
  // current playback step -- it does NOT clear step data. To actually wipe a
  // sequence we set every step's velocity to 0, which is the "unused
  // candidate" sentinel this device already relies on.
  const zeroVelocities = new Array(STEPS).fill(0).join(' ');
  for (let s = 1; s <= CANDIDATE_SEQS; s++) {
    boxes.push(box(`obj-msg-clear-${s}`, 'message', {
      text: `target_seq ${s}, velocity 1 ${zeroVelocities}`, numinlets: 2, numoutlets: 1, outlettype: [''],
      patching_rect: [STEP_X + 100 + s * 140, CLR_Y + 25, 200, 20], fontname: 'Arial Bold', fontsize: 10,
    }));
    lines.push(line('obj-t-clearall', s, `obj-msg-clear-${s}`, 0));
    lines.push(line(`obj-msg-clear-${s}`, 0, 'obj-livestep', 0));
  }

  // --- delete a single step's note in whichever candidate is currently
  // selected (mouse-drag-to-delete isn't a documented/verified gesture for
  // live.step, so this is the reliable way to erase one note at a time) ---
  const DEL_Y = CLR_Y + 55;
  boxes.push(box('obj-lbl-delstep', 'comment', {
    text: 'このステップを消す:', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X, DEL_Y, 110, 18], fontname: 'Arial', fontsize: 10,
    presentation: 1, presentation_rect: [10, 210, 100, 16],
  }));
  boxes.push(box('obj-nb-delstep', 'number', {
    numinlets: 1, numoutlets: 2, outlettype: ['', 'bang'],
    minimum: 1, maximum: MAX_STEPS,
    patching_rect: [STEP_X + 110, DEL_Y, 50, 20],
    presentation: 1, presentation_rect: [115, 208, 40, 18],
  }));
  boxes.push(box('obj-button-delstep', 'button', {
    numinlets: 1, numoutlets: 1, outlettype: ['bang'],
    patching_rect: [STEP_X + 165, DEL_Y, 18, 18],
    presentation: 1, presentation_rect: [160, 208, 18, 18],
  }));
  boxes.push(box('obj-msg-delstep', 'message', {
    text: 'velocity $1 0', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 110, DEL_Y + 25, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-button-delstep', 0, 'obj-nb-delstep', 0)); // bang -> re-output current step number
  lines.push(line('obj-nb-delstep', 0, 'obj-msg-delstep', 0));
  lines.push(line('obj-msg-delstep', 0, 'obj-livestep', 0));

  // --- bulk pitch/velocity read & write for whichever candidate (1/2/3) is
  // currently selected above. "get" buttons print the current 16 values to
  // the Max console so they can be copied; the two message boxes below are
  // directly editable in Max (double-click, edit the numbers, click to send)
  // -- a reliable, mouse-drag-free way to fill in a whole candidate at once. ---
  // NOTE: these templates are fixed at STEPS(16) values long, so with nstep
  // set above 16 they'll only fill/read the first 16 steps -- edit the
  // message box text directly (double-click) to add more numbers if needed.
  const BULK_Y = DEL_Y + 55;
  boxes.push(box('obj-lbl-bulk', 'comment', {
    text: `候補の一括読み書き(Maxで直接編集してクリック。既定は${STEPS}ステップ分):`,
    numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X, BULK_Y, 380, 18], fontname: 'Arial', fontsize: 10,
  }));
  boxes.push(box('obj-msg-getpitch', 'message', {
    text: 'getpitch', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X, BULK_Y + 25, 70, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-msg-getvelocity', 'message', {
    text: 'getvelocity', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X + 90, BULK_Y + 25, 80, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-msg-getpitch', 0, 'obj-livestep', 0));
  lines.push(line('obj-msg-getvelocity', 0, 'obj-livestep', 0));

  // dumpout replies "pitch <16 values>" / "velocity <16 values>" -- route
  // apart and print, so the current numbers are visible to copy from.
  boxes.push(box('obj-route-getresult', 'newobj', {
    text: 'route pitch velocity', numinlets: 1, numoutlets: 3, outlettype: ['', '', ''],
    patching_rect: [STEP_X, BULK_Y + 50, 140, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-print-pitch', 'newobj', {
    text: 'print candidate-pitch', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X, BULK_Y + 75, 140, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-print-velocity', 'newobj', {
    text: 'print candidate-velocity', numinlets: 1, numoutlets: 0,
    patching_rect: [STEP_X + 150, BULK_Y + 75, 150, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-livestep', 3, 'obj-route-getresult', 0));
  lines.push(line('obj-route-getresult', 0, 'obj-print-pitch', 0));
  lines.push(line('obj-route-getresult', 1, 'obj-print-velocity', 0));

  const defaultPitches = new Array(STEPS).fill(60).join(' ');
  const defaultVelocities = new Array(STEPS).fill(100).join(' ');
  boxes.push(box('obj-msg-setpitch', 'message', {
    text: `pitch 1 ${defaultPitches}`, numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X, BULK_Y + 105, 420, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-msg-setvelocity', 'message', {
    text: `velocity 1 ${defaultVelocities}`, numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [STEP_X, BULK_Y + 130, 420, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-msg-setpitch', 0, 'obj-livestep', 0));
  lines.push(line('obj-msg-setvelocity', 0, 'obj-livestep', 0));

  // --- query circuit: node.script sends "stepquery <step1-16> <vel> <chan>".
  // We only need the step number here (vel/chan are remembered by node.script
  // itself for the eventual note-on/off). For each of the 3 sequences we set
  // target_seq then getstep <n> (both in one comma message so they fire
  // together); the "t i i i" fires those 3 blocks right-to-left, i.e.
  // strictly in order 1, 2, 3, which is also the order their "step ..."
  // dumpout replies are expected back in. ---
  const Q_X = 600;
  boxes.push(box('obj-route-stepquery', 'newobj', {
    text: 'route stepquery', numinlets: 1, numoutlets: 2, outlettype: ['', ''],
    patching_rect: [Q_X, 118, 120, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-unpack-query', 'newobj', {
    text: 'unpack 0 0 0', numinlets: 1, numoutlets: 3, outlettype: ['int', 'int', 'int'],
    patching_rect: [Q_X, 148, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  // Outlet 0 ("b", leftmost) fires LAST -- after all 3 target_seq/getstep blocks
  // below have fired -- and is used to restore target_seq to whatever the user
  // had selected via the candidate selector (see obj-value-editseq above), so
  // this query sweep doesn't leave live.step's mouse-editable sequence on the
  // wrong candidate.
  boxes.push(box('obj-t-query', 'newobj', {
    text: 't b i i i', numinlets: 1, numoutlets: 4, outlettype: ['bang', 'int', 'int', 'int'],
    patching_rect: [Q_X, 178, 80, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  lines.push(line('obj-t-query', 0, 'obj-value-editseq', 0));

  for (let s = 1; s <= CANDIDATE_SEQS; s++) {
    boxes.push(box(`obj-msg-query-${s}`, 'message', {
      text: `target_seq ${s}, getstep $1`, numinlets: 2, numoutlets: 1, outlettype: [''],
      patching_rect: [Q_X + (s - 1) * 130, 210, 120, 20], fontname: 'Arial Bold', fontsize: 10,
    }));
    lines.push(line('obj-t-query', s, `obj-msg-query-${s}`, 0));
    lines.push(line(`obj-msg-query-${s}`, 0, 'obj-livestep', 0));
  }

  // dumpout (outlet 3) replies to getstep as "step <idx> <pitch> <vel> <dur> <extra1> <extra2>".
  boxes.push(box('obj-route-step', 'newobj', {
    text: 'route step', numinlets: 1, numoutlets: 2, outlettype: ['', ''],
    patching_rect: [Q_X, 250, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  // zl group's argument is the number of ITEMS (atoms) to accumulate before
  // releasing, not the number of incoming lists -- each "step ..." reply has
  // 6 atoms (idx pitch vel dur extra1 extra2), so 3 replies = 18 atoms.
  const REPLY_FIELDS = 6;
  boxes.push(box('obj-zlgroup', 'newobj', {
    text: `zl group ${CANDIDATE_SEQS * REPLY_FIELDS}`, numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [Q_X, 280, 90, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-prepend-stepresult', 'newobj', {
    text: 'prepend stepresult', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [Q_X, 310, 130, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-print-raw', 'newobj', {
    text: 'print live.step-raw', numinlets: 1, numoutlets: 0,
    patching_rect: [Q_X + 150, 250, 130, 20], fontname: 'Arial Bold', fontsize: 10,
  }));

  // node.script outlet 0 also carries "setstep <n>" (move the playhead
  // highlight) alongside "stepquery ..." and plain 3-number note lists, all
  // sharing this one outlet -- route peels each off in turn.
  boxes.push(box('obj-route-setstep', 'newobj', {
    text: 'route setstep', numinlets: 1, numoutlets: 2, outlettype: ['', ''],
    patching_rect: [Q_X, 340, 110, 20], fontname: 'Arial Bold', fontsize: 10,
  }));
  boxes.push(box('obj-msg-setstep', 'message', {
    text: 'set $1', numinlets: 2, numoutlets: 1, outlettype: [''],
    patching_rect: [Q_X, 370, 60, 20], fontname: 'Arial Bold', fontsize: 10,
  }));

  lines.push(line('obj-nodescript', 0, 'obj-route-stepquery', 0));
  lines.push(line('obj-route-stepquery', 0, 'obj-unpack-query', 0)); // matched "stepquery ..."
  lines.push(line('obj-route-stepquery', 1, 'obj-route-setstep', 0)); // unmatched -> check for "setstep ..." next
  lines.push(line('obj-route-setstep', 0, 'obj-msg-setstep', 0)); // matched "setstep ..."
  lines.push(line('obj-msg-setstep', 0, 'obj-livestep', 0));
  lines.push(line('obj-route-setstep', 1, 'obj-unpack', 0)); // unmatched: plain note lists -> straight to noteout
  lines.push(line('obj-unpack-query', 0, 'obj-t-query', 0));

  lines.push(line('obj-livestep', 3, 'obj-route-step', 0));
  lines.push(line('obj-livestep', 3, 'obj-print-raw', 0));
  lines.push(line('obj-route-step', 0, 'obj-zlgroup', 0));
  lines.push(line('obj-zlgroup', 0, 'obj-prepend-stepresult', 0));
  lines.push(line('obj-prepend-stepresult', 0, 'obj-nodescript', 0));

  return { boxes, lines, gridBottom: BULK_Y + 155 };
}

// Fields a manual layout pass in Max (Presentation Mode) might change for an
// existing object. Regenerating shouldn't clobber that -- see main().
const LAYOUT_FIELDS = ['patching_rect', 'presentation_rect', 'presentation'];

function main() {
  const buf = fs.readFileSync(AMXD_PATH);
  const { headerBytes, json } = parseAmxd(buf);
  const patcher = json.patcher;

  // Remember current on-screen layout for every existing object (by id), so
  // manual repositioning/resizing/presentation-toggling done by hand in Max
  // survives the next regeneration. Only objects that are newly introduced
  // by buildBoxesAndLines() get the script's hardcoded default position.
  const previousLayout = new Map();
  for (const b of patcher.boxes) {
    const layout = {};
    for (const f of LAYOUT_FIELDS) {
      if (b.box[f] !== undefined) layout[f] = b.box[f];
    }
    previousLayout.set(b.box.id, layout);
  }

  const keepIds = new Set(['obj-5', 'obj-4', 'obj-3', 'obj-9']);
  patcher.boxes = patcher.boxes.filter((b) => keepIds.has(b.box.id));
  patcher.lines = [];

  const { boxes, lines, gridBottom } = buildBoxesAndLines();
  for (const b of boxes) {
    const saved = previousLayout.get(b.box.id);
    if (saved) Object.assign(b.box, saved);
  }
  patcher.boxes.push(...boxes);
  patcher.lines.push(...lines);

  patcher.rect = [patcher.rect[0], patcher.rect[1], 900, gridBottom + 20];
  patcher.openrect = [0, 0, 900, gridBottom + 20];
  patcher.openinpresentation = 1;

  const out = writeAmxd(headerBytes, json);
  fs.writeFileSync(AMXD_PATH, out);

  const boxCount = patcher.boxes.length;
  const lineCount = patcher.lines.length;
  console.log(`wrote ${AMXD_PATH}`);
  console.log(`boxes: ${boxCount}, lines: ${lineCount}`);
}

main();

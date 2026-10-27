import { test } from "node:test";
import assert from "node:assert/strict";
import { DrumTrackSchema, makeDrumTrack, STYLES, styleFor } from "../src/drums.ts";

test("every groove builds a valid one-bar pattern", () => {
  for (const style of STYLES) {
    const track = DrumTrackSchema.parse(makeDrumTrack({ style, bpm: 120 }));
    const steps = track.beats_per_bar * track.steps_per_beat;
    for (const [piece, row] of Object.entries(track.tracks)) assert.equal(row.length, steps, `${style} ${piece}`);
    assert.ok(track.tracks.kick.some(Boolean) && track.tracks.fill.some(Boolean), `${style} has a kick and a fill`);
  }
});

test("the new grooves have their signature parts", () => {
  const onBeats = (row: number[]) => [0, 4, 8, 12].every((i) => row[i] > 0);
  for (const style of ["disco", "dance"] as const) assert.ok(onBeats(makeDrumTrack({ style, bpm: 120 }).tracks.kick), `${style} is four on the floor`);
  assert.ok(makeDrumTrack({ style: "metal", bpm: 180 }).tracks.kick.every((v) => v > 0), "metal is double-bass 16ths");
  const funkRock = makeDrumTrack({ style: "funk-rock", bpm: 100 }).tracks.snare;
  assert.ok(funkRock[4] === 1 && funkRock[12] === 1 && funkRock.some((v) => v > 0 && v < 0.5), "funk-rock has a hard backbeat and ghost notes");
});

test("loose groove names map to a style", () => {
  assert.equal(styleFor("Funk Rock"), "funk-rock");
  assert.equal(styleFor("rock funk"), "funk-rock");
  assert.equal(styleFor("house"), "dance");
  assert.equal(styleFor("Heavy Metal"), "metal");
  assert.equal(styleFor("disco"), "disco");
  assert.equal(styleFor("polka"), "rock");
});

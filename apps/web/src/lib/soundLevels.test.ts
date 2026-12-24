import { expect, it } from "vite-plus/test";

import { audibleRange, evenLoudnessGain } from "./soundLevels";

const RATE = 1_000;
const tone = (seconds: number, level: number) =>
  Array.from({ length: seconds * RATE }, (_, index) => (index % 2 === 0 ? level : -level));
const sound = (...parts: number[][]) => [new Float32Array(parts.flat())];

it("cuts the silence at both ends and keeps pauses in between", () => {
  const padded = sound(tone(1, 0), tone(0.5, 0.2), tone(1, 0), tone(0.5, 0.2), tone(2, 0.001));
  expect(audibleRange(padded, RATE)).toEqual({ start: 980, end: 3_020 });
  expect(audibleRange(sound(tone(1, 0)), RATE)).toEqual({ start: 0, end: 1_000 });
});

it("brings loud, quiet and mostly silent sounds to one level without clipping", () => {
  const gainOf = (channels: Float32Array[]) =>
    evenLoudnessGain(channels, RATE, { start: 0, end: channels[0]!.length });
  const levels = [0.05, 0.126, 0.8].map((level) => gainOf(sound(tone(1, level))) * level);
  for (const level of levels) expect(level).toBeCloseTo(0.126, 2);
  // A long tail does not make a ding count as quiet.
  expect(gainOf(sound(tone(0.2, 0.3), tone(2, 0.01)))).toBeCloseTo(gainOf(sound(tone(1, 0.3))), 2);
  // One click far above the rest limits how much the sound can be raised.
  const spiky = sound(tone(1, 0.02));
  spiky[0]![500] = 0.9;
  expect(gainOf(spiky) * 0.9).toBeLessThan(1);
  expect(gainOf(sound(tone(1, 0)))).toBe(1);
});

/** Below this a sample counts as silence, about -45 dB. */
const SILENCE = 0.0056;
/** Kept on both sides of what is heard, so a soft start or a fading end is not clipped. */
const EDGE_SECONDS = 0.02;
const BLOCK_SECONDS = 0.05;
/** The level sounds are evened out to, about -18 dB. */
const TARGET_LEVEL = 0.126;
/** Quieter than this and evening out would mostly raise noise. */
const MAX_GAIN = 8;

type Channels = ReadonlyArray<Float32Array>;

interface SoundRange {
  /** In samples. */
  readonly start: number;
  readonly end: number;
}

/** The part between the silence at the start and at the end; everything when all of it is silent. */
export function audibleRange(channels: Channels, sampleRate: number): SoundRange {
  const length = channels[0]?.length ?? 0;
  const isHeard = (index: number) =>
    channels.some((samples) => Math.abs(samples[index] ?? 0) > SILENCE);
  let start = 0;
  while (start < length && !isHeard(start)) start += 1;
  if (start === length) return { start: 0, end: length };
  let end = length;
  while (!isHeard(end - 1)) end -= 1;
  const edge = Math.round(EDGE_SECONDS * sampleRate);
  return { start: Math.max(0, start - edge), end: Math.min(length, end + edge) };
}

/**
 * What to multiply the sound by so it is as loud as the others. It goes by the parts that are
 * heard, so a short ding with a long tail does not count as quiet, and never lets a peak clip.
 */
export function evenLoudnessGain(
  channels: Channels,
  sampleRate: number,
  { start, end }: SoundRange,
): number {
  const block = Math.max(1, Math.round(BLOCK_SECONDS * sampleRate));
  const powers: number[] = [];
  let peak = 0;
  for (let from = start; from < end; from += block) {
    const to = Math.min(end, from + block);
    let power = 0;
    for (const samples of channels) {
      for (let index = from; index < to; index += 1) {
        const sample = samples[index]!;
        power += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
    }
    powers.push(power / ((to - from) * channels.length));
  }
  if (peak <= SILENCE) return 1;
  // A tenth of the loudest block's power is 10 dB below it.
  const loud = Math.max(...powers) / 10;
  const heard = powers.filter((power) => power >= loud);
  const level = Math.sqrt(heard.reduce((sum, power) => sum + power, 0) / heard.length);
  return Math.min(TARGET_LEVEL / level, 0.95 / peak, MAX_GAIN);
}

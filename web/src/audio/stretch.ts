export const MIN_SPEECH_RATE = 1;
export const MAX_SPEECH_RATE = 2;

const FRAME_MS = 20;
const TOLERANCE_MS = 6;
const COARSE_RATE = 12000;

export function clampSpeechRate(rate: unknown): number {
  const value = typeof rate === "number" && Number.isFinite(rate) ? rate : MIN_SPEECH_RATE;
  return Math.min(MAX_SPEECH_RATE, Math.max(MIN_SPEECH_RATE, value));
}

function hann(size: number): Float32Array {
  const window = new Float32Array(size);
  for (let index = 0; index < size; index += 1) window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / size);
  return window;
}

function decimate(x: Float32Array, factor: number): Float32Array {
  if (factor === 1) return x;
  const out = new Float32Array(Math.floor(x.length / factor));
  for (let index = 0; index < out.length; index += 1) {
    let sum = 0;
    for (let offset = 0; offset < factor; offset += 1) sum += x[index * factor + offset]!;
    out[index] = sum;
  }
  return out;
}

function correlation(x: Float32Array, a: number, b: number, length: number): number {
  let sum = 0;
  for (let index = 0; index < length; index += 1) sum += x[a + index]! * x[b + index]!;
  return sum;
}

function bestPosition(x: Float32Array, coarse: Float32Array, factor: number, reference: number, length: number, low: number, high: number): number {
  let best = low;
  let bestScore = Number.NEGATIVE_INFINITY;
  const coarseReference = Math.floor(reference / factor);
  const coarseLength = Math.min(Math.floor(length / factor), coarse.length - coarseReference);
  for (let position = Math.ceil(low / factor); position * factor <= high; position += 1) {
    const span = Math.min(coarseLength, coarse.length - position);
    const score = correlation(coarse, position, coarseReference, span);
    if (score > bestScore) {
      bestScore = score;
      best = position * factor;
    }
  }
  if (factor === 1) return best;
  const center = best;
  bestScore = Number.NEGATIVE_INFINITY;
  for (let position = Math.max(low, center - factor); position <= Math.min(high, center + factor); position += 1) {
    const score = correlation(x, position, reference, length);
    if (score > bestScore) {
      bestScore = score;
      best = position;
    }
  }
  return best;
}

export function stretchChannels(channels: Float32Array[], sampleRate: number, rate: number): Float32Array[] {
  const speed = clampSpeechRate(rate);
  const x = channels[0];
  if (!x || speed <= MIN_SPEECH_RATE) return channels;
  const length = x.length;
  const frame = 2 * Math.max(8, Math.round((FRAME_MS / 1000) * sampleRate * 0.5));
  const hop = frame / 2;
  const tolerance = Math.max(1, Math.round((TOLERANCE_MS / 1000) * sampleRate));
  const tail = frame + tolerance;
  const target = Math.round(length / speed);
  if (target - tail < hop || length < 2 * frame + tolerance) return channels;
  const analysisHop = (hop * (length - tail)) / (target - tail);
  const factor = Math.max(1, Math.round(sampleRate / COARSE_RATE));
  const coarse = decimate(x, factor);

  const starts: number[] = [0];
  let previous = 0;
  for (let index = 1; ; index += 1) {
    const nominal = Math.round(index * analysisHop);
    if (nominal + frame + tolerance > length) break;
    const reference = previous + hop;
    const span = Math.min(hop, length - reference);
    const low = Math.max(0, nominal - tolerance);
    const high = Math.min(length - frame, nominal + tolerance);
    previous = span > 0 && high >= low ? bestPosition(x, coarse, factor, reference, span, low, high) : nominal;
    starts.push(previous);
  }
  const finalStart = length - frame;
  while (finalStart - previous > hop) {
    previous += hop;
    starts.push(previous);
  }
  const lastOut = (starts.length - 1) * hop;
  const finalOut = lastOut + (finalStart - previous);
  const outLength = finalOut + frame;

  const middle = hann(frame);
  const first = middle.slice();
  first.fill(1, 0, hop);
  const last = middle.slice();
  last.fill(1, hop);
  const placements = starts.map((input, index) => ({ input, output: index * hop, window: index === 0 ? first : middle }));
  placements.push({ input: finalStart, output: finalOut, window: last });
  const weights = new Float32Array(outLength);
  for (const { output, window } of placements) for (let index = 0; index < frame; index += 1) weights[output + index] += window[index]!;
  for (let index = 0; index < outLength; index += 1) weights[index] = weights[index]! > 1e-6 ? 1 / weights[index]! : 0;

  return channels.map((input) => {
    const output = new Float32Array(outLength);
    for (const placement of placements) {
      const { window } = placement;
      const from = placement.input;
      const to = placement.output;
      for (let index = 0; index < frame; index += 1) output[to + index] += input[from + index]! * window[index]!;
    }
    for (let index = 0; index < outLength; index += 1) output[index] *= weights[index]!;
    return output;
  });
}

export function stretchBuffer(context: BaseAudioContext, buffer: AudioBuffer, rate: number): AudioBuffer {
  if (clampSpeechRate(rate) <= MIN_SPEECH_RATE) return buffer;
  const input: Float32Array[] = [];
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) input.push(buffer.getChannelData(channel));
  const output = stretchChannels(input, buffer.sampleRate, rate);
  if (output === input) return buffer;
  const result = context.createBuffer(output.length, output[0]!.length, buffer.sampleRate);
  output.forEach((data, channel) => result.copyToChannel(data as Float32Array<ArrayBuffer>, channel));
  return result;
}

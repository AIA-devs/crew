import { sharedContext } from "./context.ts";
import { stretchBuffer } from "./stretch.ts";

export type Clip = { stop(): void };

export async function playClip(data: ArrayBuffer, rate: number, onEnded: () => void): Promise<Clip> {
  const context = sharedContext();
  const decoded = await context.decodeAudioData(data.slice(0));
  const source = context.createBufferSource();
  source.buffer = stretchBuffer(context, decoded, rate);
  source.connect(context.destination);
  source.onended = () => {
    source.disconnect();
    onEnded();
  };
  source.start();
  return {
    stop() {
      source.onended = null;
      try {
        source.stop();
      } catch {}
      source.disconnect();
    },
  };
}

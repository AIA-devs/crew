import { meterStream } from "./level.ts";
import { closeMicrophone, openMicrophone } from "./microphone.ts";

export type VoiceMessage = { stop(): Promise<{ data: ArrayBuffer; mime: string }>; cancel(): void };

const PREFERRED = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") throw new Error("Recording is not supported in this browser");
  return PREFERRED.find((mime) => MediaRecorder.isTypeSupported(mime));
}

export async function startVoiceMessage(opts: { onLevel?: (level: number) => void } = {}): Promise<VoiceMessage> {
  const wanted = pickMime();
  const stream = await openMicrophone();
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, wanted ? { mimeType: wanted, audioBitsPerSecond: 64000 } : undefined);
  } catch (error) {
    closeMicrophone(stream);
    throw error;
  }
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.start(250);
  const stopMeter = opts.onLevel ? meterStream(stream, opts.onLevel) : () => {};
  let finished = false;
  return {
    stop() {
      if (finished) return Promise.reject(new Error("The voice message is already finished"));
      finished = true;
      stopMeter();
      return new Promise((resolve, reject) => {
        recorder.onstop = async () => {
          closeMicrophone(stream);
          const mime = (recorder.mimeType || wanted || "audio/webm").split(";")[0]!.trim();
          try {
            const data = await new Blob(chunks, { type: mime }).arrayBuffer();
            resolve({ data, mime });
          } catch (error) {
            reject(error);
          }
        };
        recorder.onerror = () => {
          closeMicrophone(stream);
          reject(new Error("Recording failed"));
        };
        if (recorder.state === "inactive") recorder.onstop(new Event("stop"));
        else recorder.stop();
      });
    },
    cancel() {
      if (finished) return;
      finished = true;
      stopMeter();
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
      closeMicrophone(stream);
    },
  };
}

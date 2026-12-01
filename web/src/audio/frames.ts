export type Processor = "AudioWorklet" | "ScriptProcessor";
export type FrameTap = { processor: Processor; stop(): void };

const BLOCK = 1024;

const WORKLET = `registerProcessor("crew-capture", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(${BLOCK});
    this.filled = 0;
    this.open = true;
    this.port.onmessage = () => { this.open = false; };
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) {
      let at = 0;
      while (at < input.length) {
        const take = Math.min(input.length - at, this.block.length - this.filled);
        this.block.set(input.subarray(at, at + take), this.filled);
        this.filled += take;
        at += take;
        if (this.filled === this.block.length) {
          this.port.postMessage(this.block, [this.block.buffer]);
          this.block = new Float32Array(${BLOCK});
          this.filled = 0;
        }
      }
    }
    return this.open;
  }
});`;

const loaded = new WeakSet<BaseAudioContext>();

function silentSink(context: AudioContext): GainNode {
  const sink = context.createGain();
  sink.gain.value = 0;
  sink.connect(context.destination);
  return sink;
}

export async function tapWithWorklet(context: AudioContext, source: AudioNode, onBlock: (samples: Float32Array) => void): Promise<FrameTap> {
  if (!context.audioWorklet || typeof AudioWorkletNode !== "function") throw new Error("AudioWorklet is not available");
  if (!loaded.has(context)) {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    loaded.add(context);
  }
  const node = new AudioWorkletNode(context, "crew-capture", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  node.port.onmessage = (event: MessageEvent<Float32Array>) => {
    if (event.data instanceof Float32Array) onBlock(event.data);
  };
  const sink = silentSink(context);
  source.connect(node);
  node.connect(sink);
  return {
    processor: "AudioWorklet",
    stop() {
      node.port.onmessage = null;
      node.port.postMessage("stop");
      try {
        source.disconnect(node);
      } catch {
        void 0;
      }
      node.disconnect();
      sink.disconnect();
    },
  };
}

export function tapWithScriptProcessor(context: AudioContext, source: AudioNode, onBlock: (samples: Float32Array) => void): FrameTap {
  const node = context.createScriptProcessor(2048, 1, 1);
  node.onaudioprocess = (event) => {
    onBlock(event.inputBuffer.getChannelData(0).slice());
    event.outputBuffer.getChannelData(0).fill(0);
  };
  const sink = silentSink(context);
  source.connect(node);
  node.connect(sink);
  return {
    processor: "ScriptProcessor",
    stop() {
      node.onaudioprocess = null;
      try {
        source.disconnect(node);
      } catch {
        void 0;
      }
      node.disconnect();
      sink.disconnect();
    },
  };
}

import json
import sys
import wave

import numpy as np
import onnxruntime

FRAME = 512
CONTEXT = 64


def noisy(samples):
    state = 1
    out = []
    for sample in samples.tolist():
        state = (state * 1103515245 + 12345) % 2147483648
        out.append(int(sample / 8) + (state >> 16) % 801 - 400)
    return np.array(out, dtype=np.int16)


def probabilities(session, samples):
    signal = samples.astype(np.float32) / 32768
    state = np.zeros((2, 1, 128), np.float32)
    context = np.zeros(CONTEXT, np.float32)
    out = []
    for start in range(0, len(signal) - FRAME + 1, FRAME):
        frame = signal[start:start + FRAME]
        values, state = session.run(None, {"input": np.concatenate([context, frame])[None], "state": state, "sr": np.array(16000, np.int64)})
        context = frame[-CONTEXT:]
        out.append(round(float(values[0, 0]), 5))
    return out


def main(model, sound, target):
    session = onnxruntime.InferenceSession(model)
    with wave.open(sound) as file:
        samples = np.frombuffer(file.readframes(file.getnframes()), dtype="<i2")
    with open(target, "w") as file:
        json.dump({"clean": probabilities(session, samples), "noisy": probabilities(session, noisy(samples))}, file)
        file.write("\n")


if __name__ == "__main__":
    main(*sys.argv[1:4])

import sys

import numpy as np
import onnx
from onnx import numpy_helper

ORDER = [
    ("stft.forward_basis_buffer", (258, 1, 256)),
    ("encoder.0.reparam_conv.weight", (128, 129, 3)),
    ("encoder.0.reparam_conv.bias", (128,)),
    ("encoder.1.reparam_conv.weight", (64, 128, 3)),
    ("encoder.1.reparam_conv.bias", (64,)),
    ("encoder.2.reparam_conv.weight", (64, 64, 3)),
    ("encoder.2.reparam_conv.bias", (64,)),
    ("encoder.3.reparam_conv.weight", (128, 64, 3)),
    ("encoder.3.reparam_conv.bias", (128,)),
    ("decoder.rnn.weight_ih", (512, 128)),
    ("decoder.rnn.weight_hh", (512, 128)),
    ("decoder.rnn.bias_ih", (512,)),
    ("decoder.rnn.bias_hh", (512,)),
    ("decoder.decoder.2.weight", (1, 128, 1)),
    ("decoder.decoder.2.bias", (1,)),
]


def collect(graph, found):
    for item in graph.initializer:
        found[item.name] = numpy_helper.to_array(item)
    for node in graph.node:
        for attribute in node.attribute:
            if attribute.name == "value" and attribute.HasField("t"):
                found[node.output[0]] = numpy_helper.to_array(attribute.t)
            if attribute.HasField("g"):
                collect(attribute.g, found)
    return found


def main(model, target):
    found = collect(onnx.load(model).graph, {})
    parts = []
    for name, shape in ORDER:
        matches = [value for key, value in found.items() if "then_branch" in key and key.endswith(name) and value.shape == shape]
        if len(matches) != 1:
            sys.exit(f"{name}: {len(matches)} matches of shape {shape}")
        parts.append(matches[0].astype("<f4").reshape(-1))
    data = np.concatenate(parts)
    with open(target, "wb") as out:
        out.write(data.tobytes())
    print(f"{data.size} values, {data.size * 4} bytes")


main(sys.argv[1], sys.argv[2])

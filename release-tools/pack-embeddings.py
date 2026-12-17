"""Build the bundled 4-bit English vectors from verified data only.
Run with the tarball produced by npm pack --ignore-scripts counterparts-model-potion@0.1.0.
Requires NumPy for the one-time conversion. No runtime dependency.
"""
from hashlib import sha256
from pathlib import Path
import sys
import tarfile

import numpy as np

assets = Path(__file__).resolve().parent.parent / 'assets'
with tarfile.open(sys.argv[1], 'r:gz') as src:
    weights = src.extractfile('package/model.safetensors').read(30236761)
    vocab = src.extractfile('package/vocab.txt').read(219691)
    license_text = src.extractfile('package/LICENSE').read(1684)
if sha256(weights).hexdigest() != 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2':
    raise ValueError('Unexpected model')
if sha256(vocab).hexdigest() != '1394523a67ddd404a825428018c0582a6998bcfa044ecbcbf1f4d71adb94c61c':
    raise ValueError('Unexpected vocabulary')
if sha256(license_text).hexdigest() != '57de5bf381fdf343a6b1a6e29a34373b23b2cc45887be52808435b2a2ce07578':
    raise ValueError('Unexpected attribution')
# Row scales retain learned token weights. Round, then pack two signed
# coefficients per byte. No pickle, executable model or tokenizer runtime.
matrix = np.frombuffer(weights, dtype='<f4', offset=88).reshape(29528, 256)
scales = np.abs(matrix).max(axis=1) / 7
values = np.rint(matrix / np.where(scales == 0, 1, scales)[:, None]).astype(np.int8) + 7
packed = values[:, ::2] | (values[:, 1::2] << 4)
data = scales.astype('<f4').tobytes() + packed.tobytes() + vocab
(assets / 'potion-q4.bin').write_bytes(data)
(assets / 'potion-LICENSE.txt').write_bytes(license_text)
print(sha256(data).hexdigest())

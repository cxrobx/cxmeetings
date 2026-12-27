"""One offline Parakeet worker. Encoded audio in, text and levels out, no files."""
import base64
import json
import subprocess
import sys

import mlx.core as mx
import numpy as np
from parakeet_mlx import from_pretrained
from parakeet_mlx.audio import get_logmel


def decode(blob):
    # One short, self-contained Opus utterance from the Meet tab.
    data = base64.b64decode(blob, validate=True)
    if not data.startswith(b"OggS") or len(data) > 120000:
        raise ValueError("Invalid Opus segment")
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-protocol_whitelist", "pipe", "-f", "ogg",
         "-i", "pipe:0", "-t", "7", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"],
        input=data, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=5).stdout
    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    peak = float(np.max(np.abs(audio))) if audio.size else 0
    text = ""
    if peak > .002 and audio.size >= 1600:
        mel = get_logmel(mx.array(audio), model.preprocessor_config)
        text = model.generate(mel)[0].text.strip()
        mx.clear_cache()
    return dict(text=text, peak=peak, seconds=audio.size/16000)


if __name__ == "__main__":
    mx.set_cache_limit(256 * 1024 * 1024)
    model = from_pretrained("mlx-community/parakeet-tdt-0.6b-v3")
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        try:
            result = decode(line.strip())
        except Exception:
            result = {"error": "Audio decoding failed"}
        print(json.dumps(result), flush=True)

// Same-origin AudioWorkletProcessor that resamples microphone audio to 16 kHz mono PCM
// in 40 ms (640-sample) chunks for live TinyASR streaming.
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.phase = 0;
    this.prevRaw = 0;
    this.prevFiltered = 0;
    this.buffer = [];
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) {
      return true;
    }

    const ratio = this.ratio;
    const length = channel.length;
    const filtered = new Float32Array(length);
    for (let i = 0; i < length; i += 1) {
      const a = i > 0 ? channel[i - 1] : this.prevRaw;
      const b = channel[i];
      const c = i + 1 < length ? channel[i + 1] : b;
      filtered[i] = ratio >= 2 ? (a + b + c) / 3 : b;
    }

    let t = this.phase;
    while (t < length - 1) {
      const index = Math.floor(t);
      const frac = t - index;
      const left = index < 0 ? this.prevFiltered : filtered[index];
      const right = filtered[index + 1];
      this.buffer.push(left + (right - left) * frac);
      t += ratio;
    }

    this.phase = t - length;
    this.prevRaw = channel[length - 1];
    this.prevFiltered = filtered[length - 1];

    if (this.buffer.length >= 640) {
      const chunk = Float32Array.from(this.buffer);
      this.buffer = [];
      this.port.postMessage(chunk, [chunk.buffer]);
    }

    return true;
  }
}

registerProcessor("pcm16k-processor", Pcm16kProcessor);

/**
 * AudioWorkletProcessor de baixa latência para áudio estéreo GBA (32768 Hz) do core mgba-link4.
 * Faz resampling linear em tempo real para a taxa do AudioContext (ex.: 48000 Hz para WebRTC Opus)
 * com ring buffer fixo (zero alocações no loop de áudio) e suavização de underrun/overflow.
 */
const RING_FRAMES = 16384; // Potência de 2 (~500ms a 32768 Hz)
const RING_MASK = RING_FRAMES - 1;
const MAX_BUFFERED_FRAMES = 4096; // ~125ms máximo antes de aparar atraso acumulado
const TARGET_BUFFERED_FRAMES = 1536; // ~47ms alvo após aparo
const FADE_SAMPLES = 32;

class Link4AudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options?.processorOptions || {};
    this.sourceRate = Number(opts.sourceSampleRate) > 0 ? Number(opts.sourceSampleRate) : 32768;
    this.left = new Float32Array(RING_FRAMES);
    this.right = new Float32Array(RING_FRAMES);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;
    this.phase = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.fadeRemaining = 0;
    this.fadeStartL = 0;
    this.fadeStartR = 0;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data) return;
      if (data === 'clear') {
        this._clear();
        return;
      }
      if (data instanceof Int16Array) {
        this._pushSamples(data);
        return;
      }
      if (typeof data === 'object' && data.type === 'rate' && Number(data.sampleRate) > 0) {
        this.sourceRate = Number(data.sampleRate);
      }
    };
  }

  _clear() {
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;
    this.phase = 0;
    this.lastL = 0;
    this.lastR = 0;
    this.fadeRemaining = 0;
    this.fadeStartL = 0;
    this.fadeStartR = 0;
  }

  _pushSamples(data) {
    const totalFrames = data.length >> 1;
    if (totalFrames <= 0) return;

    const scale = 1 / 32768;
    let srcStartFrame = 0;
    let frames = totalFrames;

    if (frames > MAX_BUFFERED_FRAMES) {
      srcStartFrame = frames - TARGET_BUFFERED_FRAMES;
      frames = TARGET_BUFFERED_FRAMES;
      this.readIdx = 0;
      this.writeIdx = 0;
      this.buffered = 0;
      this.phase = 0;
      this.fadeStartL = this.lastL;
      this.fadeStartR = this.lastR;
      this.fadeRemaining = FADE_SAMPLES;
    } else if (this.buffered + frames > MAX_BUFFERED_FRAMES) {
      const drop = this.buffered + frames - TARGET_BUFFERED_FRAMES;
      if (drop >= this.buffered) {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.buffered = 0;
        this.phase = 0;
      } else if (drop > 0) {
        this.readIdx = (this.readIdx + drop) & RING_MASK;
        this.buffered -= drop;
      }
      this.fadeStartL = this.lastL;
      this.fadeStartR = this.lastR;
      this.fadeRemaining = FADE_SAMPLES;
    }

    if (this.buffered + frames > RING_FRAMES) {
      const overflow = this.buffered + frames - RING_FRAMES;
      this.readIdx = (this.readIdx + overflow) & RING_MASK;
      this.buffered = Math.max(0, this.buffered - overflow);
    }

    let w = this.writeIdx;
    for (let i = 0; i < frames; i++) {
      const s = (srcStartFrame + i) * 2;
      this.left[w] = data[s] * scale;
      this.right[w] = data[s + 1] * scale;
      w = (w + 1) & RING_MASK;
    }
    this.writeIdx = w;
    this.buffered += frames;
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output[1] || outL;
    const len = outL.length;

    const outRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    const ratio = this.sourceRate / outRate;

    let i = 0;
    while (i < len && this.buffered >= 2) {
      const idx0 = this.readIdx;
      const idx1 = (idx0 + 1) & RING_MASK;
      const frac = this.phase;

      let l = this.left[idx0] + (this.left[idx1] - this.left[idx0]) * frac;
      let r = this.right[idx0] + (this.right[idx1] - this.right[idx0]) * frac;

      if (this.fadeRemaining > 0) {
        const t = this.fadeRemaining / FADE_SAMPLES;
        l = l * (1 - t) + this.fadeStartL * t;
        r = r * (1 - t) + this.fadeStartR * t;
        this.fadeRemaining--;
      }

      outL[i] = l;
      outR[i] = r;
      this.lastL = l;
      this.lastR = r;

      this.phase += ratio;
      const advance = Math.floor(this.phase);
      if (advance > 0) {
        const step = Math.min(advance, this.buffered);
        this.readIdx = (this.readIdx + step) & RING_MASK;
        this.buffered -= step;
        this.phase -= advance;
      }
      i++;
    }

    if (i < len) {
      let l = this.lastL;
      let r = this.lastR;
      for (; i < len; i++) {
        l *= 0.85;
        r *= 0.85;
        if (Math.abs(l) < 1e-5) l = 0;
        if (Math.abs(r) < 1e-5) r = 0;
        outL[i] = l;
        outR[i] = r;
      }
      this.lastL = l;
      this.lastR = r;
    }

    return true;
  }
}

registerProcessor('link4-audio-processor', Link4AudioProcessor);

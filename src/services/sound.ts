let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  try {
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    const state = audioCtx.state as string;
    if (state === 'suspended' || state === 'interrupted') {
      void audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  } catch {
    return null;
  }
}

// Bright pentatonic marimba/ceramic scale (C5, D5, E5, G5, A5, C6, D6, E6)
const CERAMIC_SCALE_HZ = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];

/**
 * Crisp matte-ceramic / frosted-acrylic "clack" sound (Not Boring / Family feel).
 * Cascades up a light pentatonic scale as dominoes topple.
 */
export function playDominoClack(stepIndex = 0): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const freq = CERAMIC_SCALE_HZ[stepIndex % CERAMIC_SCALE_HZ.length];

    // Primary crisp ceramic tone
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.15, now);
    osc.frequency.exponentialRampToValueAtTime(freq, now + 0.025);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.085);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);

    // Subtle high-frequency acrylic tap transient
    const clickOsc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(freq * 2.5, now);
    clickOsc.frequency.exponentialRampToValueAtTime(freq * 1.4, now + 0.014);

    clickGain.gain.setValueAtTime(0.055, now);
    clickGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.018);

    clickOsc.connect(clickGain);
    clickGain.connect(ctx.destination);
    clickOsc.start(now);
    clickOsc.stop(now + 0.02);
  } catch {
    // ignore audio playback restrictions
  }
}

/**
 * Heavy ceramic/wooden puzzle piece dropping into a recessed slot:
 * warm low-end wooden/ceramic thud + crisp high-frequency snap-lock click.
 */
export function playPuzzleDropThud(stepIndex = 0): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const baseFreq = CERAMIC_SCALE_HZ[stepIndex % CERAMIC_SCALE_HZ.length];

    // 1. Low-end physical mass thud (155Hz -> 62Hz rapid pitch drop)
    const thudOsc = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thudOsc.type = 'sine';
    thudOsc.frequency.setValueAtTime(165, now);
    thudOsc.frequency.exponentialRampToValueAtTime(58, now + 0.075);

    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.22, now + 0.006);
    thudGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.095);

    thudOsc.connect(thudGain);
    thudGain.connect(ctx.destination);
    thudOsc.start(now);
    thudOsc.stop(now + 0.1);

    // 2. Crisp ceramic lock-in transient (slightly delayed by 12ms for tactile double-tap feel)
    const lockTime = now + 0.012;
    const lockOsc = ctx.createOscillator();
    const lockGain = ctx.createGain();
    lockOsc.type = 'triangle';
    lockOsc.frequency.setValueAtTime(baseFreq * 1.35, lockTime);
    lockOsc.frequency.exponentialRampToValueAtTime(baseFreq * 0.92, lockTime + 0.045);

    lockGain.gain.setValueAtTime(0.001, lockTime);
    lockGain.gain.linearRampToValueAtTime(0.095, lockTime + 0.003);
    lockGain.gain.exponentialRampToValueAtTime(0.0008, lockTime + 0.06);

    lockOsc.connect(lockGain);
    lockGain.connect(ctx.destination);
    lockOsc.start(lockTime);
    lockOsc.stop(lockTime + 0.065);
  } catch {
    // ignore audio restrictions
  }
}

/**
 * Physical 3D domino slab colliding & toppling onto its neighbor:
 * percussive ivory/ceramic knock with subtle rising harmonic cascade.
 */
export function playDominoToppleHit(stepIndex = 0): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const pitch = CERAMIC_SCALE_HZ[stepIndex % CERAMIC_SCALE_HZ.length];

    // Ivory/ceramic knock body
    const bodyOsc = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(pitch * 0.78, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(pitch * 0.42, now + 0.042);

    bodyGain.gain.setValueAtTime(0.001, now);
    bodyGain.gain.linearRampToValueAtTime(0.14, now + 0.003);
    bodyGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);

    bodyOsc.connect(bodyGain);
    bodyGain.connect(ctx.destination);
    bodyOsc.start(now);
    bodyOsc.stop(now + 0.06);

    // Crisp rim click
    const rimOsc = ctx.createOscillator();
    const rimGain = ctx.createGain();
    rimOsc.type = 'sine';
    rimOsc.frequency.setValueAtTime(pitch * 2.1, now);
    rimOsc.frequency.exponentialRampToValueAtTime(pitch * 1.25, now + 0.02);

    rimGain.gain.setValueAtTime(0.065, now);
    rimGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.028);

    rimOsc.connect(rimGain);
    rimGain.connect(ctx.destination);
    rimOsc.start(now);
    rimOsc.stop(now + 0.032);
  } catch {
    // ignore
  }
}

let cachedPageTurnPool: { sampleRate: number; buffers: AudioBuffer[]; cursor: number } | null = null;

function getPageTurnBuffer(ctx: AudioContext, duration: number): AudioBuffer {
  if (!cachedPageTurnPool || cachedPageTurnPool.sampleRate !== ctx.sampleRate) {
    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const buffers: AudioBuffer[] = [];
    for (let v = 0; v < 3; v++) {
      const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        const env = Math.sin((i / bufferSize) * Math.PI);
        data[i] = (Math.random() * 2 - 1) * env * 0.08;
      }
      buffers.push(buf);
    }
    cachedPageTurnPool = { sampleRate: ctx.sampleRate, buffers, cursor: 0 };
  }
  const buf = cachedPageTurnPool.buffers[cachedPageTurnPool.cursor];
  cachedPageTurnPool.cursor =
    (cachedPageTurnPool.cursor + 1) % cachedPageTurnPool.buffers.length;
  return buf;
}

export function playPageTurnSound(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const duration = 0.065;
    const source = ctx.createBufferSource();
    source.buffer = getPageTurnBuffer(ctx, duration);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 1.1;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.008, ctx.currentTime + duration);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start();
  } catch {
    // ignore
  }
}

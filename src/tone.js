/*
 * tone.js -- the variometer you do not have to look at.
 *
 * A glider's audio variometer is not an accessibility feature bolted onto the instrument; it is the
 * instrument pilots actually fly the approach with, for one reason: the ear resolves a change in
 * pitch of a few parts in a thousand, where the eye resolves a change in a digit not at all. The
 * number the panel prints creeps from -0.16 to -0.12 m/s over six seconds -- 0.7 per cent of a
 * 520 Hz tone here, which is audible, and a third of a pixel on any chart, which is not.
 *
 * So this is the same reading, on the same clock, as a pitch. Pitch is mapped exponentially --
 * see TONE_PER_MS -- because the ear compares ratios, not differences, and the signal is a
 * ratio. The smoothing is deliberately short: a long filter is what turns a column's edge back
 * into blur.
 *
 * Nothing at module scope touches `AudioContext`, because `tests/tone.test.mjs` runs the mapping in
 * plain node, where the claim worth testing is about the numbers and not about a sound device.
 */

/** Hz with the air still, which is where a glider sits half the afternoon. */
const TONE_HZ_REST = 520;
/**
 * e-folds of pitch per m/s.
 *
 * The exponential is not a refinement: the ear compares pitches by ratio, so a constant *ratio* per
 * metre per second is the statement that the cue is as audible in the sink at the edge of a column
 * as it is in a +3 core. A linear map was written here first and failed its own test -- 0.05 m/s at
 * +3.4 m/s is 0.80 per cent of pitch against 1.7 per cent at rest, because the same slope is a
 * smaller share of a bigger frequency. At 0.22 the trend's own deadband, 0.02 m/s, is 0.44 per cent
 * everywhere, which is above the threshold for a held tone.
 */
const TONE_PER_MS = 0.22;
/** The band the clamps hold the pitch inside. At 0.22 they only meet air nobody soars in -- 180 Hz
 * is -4.8 m/s and 1300 Hz is +4.2 -- and exist so a wild reading cannot leave the speaker's range. */
const TONE_HZ_FLOOR = 180;
const TONE_HZ_CEILING = 1300;
/** Seconds of variometer the pitch averages over. Short, because the cue is the change. */
export const TONE_TAU = 0.35;

/**
 * The pitch for a reading of the air's vertical speed, in Hz.
 *
 * @param {number} w m/s @returns {number}
 */
export function toneHz(w) {
  return Math.max(TONE_HZ_FLOOR, Math.min(TONE_HZ_CEILING, TONE_HZ_REST * Math.exp(TONE_PER_MS * w)));
}

/**
 * One oscillator and one gain node, held open between switches so the browser's gesture rule is
 * satisfied by the tap that asks for sound and by no later frame.
 */
export class Tone {
  constructor() {
    /** Whether the player has asked for sound. Off until they do: nothing plays by itself. */
    this.enabled = false;
    /** Whether an oscillator is actually running. False where there is no audio, which is said out
     * loud on the button rather than left as a control that does nothing. */
    this.running = false;
    /** The smoothed m/s the current pitch came from, on the model's clock. */
    this.w = 0;
    /** @type {number|null} the model time of the last sample, to take dt off the day rather than the wall */
    this.at = null;
    /** @type {{osc: OscillatorNode, gain: GainNode, ctx: AudioContext}|null} */
    this.nodes = null;
    /** Why there is no sound, when the browser refused to give any. */
    this.reason = null;
  }

  /**
   * Ask for sound. Called from the click or key press and nothing else: a context built outside a
   * gesture is created suspended, and then silently never starts.
   * @returns {void}
   */
  enable() {
    this.enabled = true;
    if (this.nodes !== null) return;
    try {
      if (window.AudioContext === undefined) throw new Error('this browser has no Web Audio');
      const ctx = new window.AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = toneHz(this.w);
      gain.gain.value = 0;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      this.nodes = { osc, gain, ctx };
      this.running = true;
      this.reason = null;
    } catch (e) {
      this.running = false;
      this.reason = e instanceof Error ? e.message : String(e);
    }
  }

  /** A new day. The player's choice of sound stands; the pitch starts from still air again. */
  /** @returns {void} */
  reset() {
    this.w = 0;
    this.at = null;
  }

  /** @returns {void} */
  disable() {
    this.enabled = false;
    if (this.nodes !== null) this.nodes.gain.gain.value = 0;
  }

  /**
   * Follow the air.
   *
   * @param {number} w the same m/s the panel prints
   * @param {number} time the model's clock, in seconds, so a frozen day keeps a frozen pitch
   * @param {number} [loud] 0 to silence the tone without switching the player's choice off -- the
   *   day ending is not a change of preference
   * @returns {void}
   */
  set(w, time, loud = 1) {
    const dt = this.at === null ? 0 : Math.max(0, time - this.at);
    this.at = time;
    const k = 1 - Math.exp(-dt / TONE_TAU);
    this.w += (w - this.w) * k;
    if (this.nodes === null || !this.enabled) return;
    this.nodes.osc.frequency.value = toneHz(this.w);
    // -26 dB: loud enough to hear over a cockpit of wind, quiet enough that leaving it on for
    // an afternoon is not a punishment.
    this.nodes.gain.gain.value = 0.05 * loud;
  }
}

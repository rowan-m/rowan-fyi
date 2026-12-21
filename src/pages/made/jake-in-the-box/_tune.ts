export type NoteName = "G3" | "C4" | "D4" | "E4" | "F4" | "G4" | "A4";

export const NOTE_FREQUENCIES: Readonly<Record<NoteName, number>> = {
  G3: 196.0,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  F4: 349.23,
  G4: 392.0,
  A4: 440.0,
};

export const TUNE_NOTES: Readonly<Record<number, NoteName>> = {
  1: "C4",
  2: "C4",
  3: "D4",
  4: "D4",
  5: "E4",
  6: "G4",
  8: "E4",
  9: "C4",

  11: "G3",
  13: "C4",
  14: "C4",
  16: "D4",
  17: "D4",
  19: "E4",
  20: "C4",

  22: "G3",
  24: "C4",
  25: "C4",
  27: "D4",
  28: "D4",
  30: "E4",
  31: "G4",
  32: "E4",
  33: "C4",

  35: "A4",
  37: "D4",
  39: "F4",
  41: "E4",
  43: "C4",
};

/**
 * Returns the next note to play when crossing into a new integer crank step.
 */
export function getNoteForCrankChange(prevValue: number, curValue: number): NoteName | null {
  const prevStep = Math.floor(prevValue);
  const curStep = Math.floor(curValue);
  if (prevStep === curStep) {
    return null;
  }
  return Object.hasOwn(TUNE_NOTES, curStep) ? TUNE_NOTES[curStep] : null;
}

/**
 * Creates a lightweight Web Audio API synthesizer lazily initialized on first user gesture.
 */
export function createMusicBoxSynth(): { playNote: (note: NoteName, durationSec?: number) => void } {
  let ctx: AudioContext | null = null;

  return {
    playNote(note: NoteName, durationSec = 0.25): void {
      if (typeof window === "undefined") return;
      const AudioCtx = window.AudioContext;
      if (!AudioCtx) return;

      ctx ??= new AudioCtx();
      if (ctx.state === "suspended") {
        void ctx.resume();
      }

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(NOTE_FREQUENCIES[note], now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.28, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    },
  };
}

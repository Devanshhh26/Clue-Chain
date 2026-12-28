/**
 * Lightweight procedural Web Audio synthesizer for ClueChain.
 * Zero external audio files. Strictly respects YouTube Playables host mute
 * (host mute ALWAYS overrides local preferences) and halts cleanly on pause.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private hostAudioEnabled = true;
  private sfxEnabled = true;
  private chimesEnabled = true;
  private paused = false;

  public setHostAudioEnabled(enabled: boolean): void {
    this.hostAudioEnabled = Boolean(enabled);
    if (!this.hostAudioEnabled) {
      this.suspend();
    } else if (!this.paused) {
      this.resumeContextIfNeeded();
    }
  }

  public setPreferences(sfxEnabled: boolean, chimesEnabled: boolean): void {
    this.sfxEnabled = Boolean(sfxEnabled);
    this.chimesEnabled = Boolean(chimesEnabled);
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.suspend();
    } else if (this.hostAudioEnabled) {
      this.resumeContextIfNeeded();
    }
  }

  public unlock(): void {
    if (!this.hostAudioEnabled || this.paused) return;
    if (!this.sfxEnabled && !this.chimesEnabled) return;
    this.ensureContext();
  }

  private ensureContext(): AudioContext | null {
    if (!this.hostAudioEnabled || this.paused) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {
        // Autoplay restriction; will unlock on next gesture
      });
    }
    return this.ctx;
  }

  private suspend(): void {
    if (this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }

  private resumeContextIfNeeded(): void {
    if (this.ctx && this.ctx.state === 'suspended' && (this.sfxEnabled || this.chimesEnabled)) {
      this.ctx.resume().catch(() => {});
    }
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0,
    endFreq?: number,
  ): void {
    if (!this.hostAudioEnabled || this.paused) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  public playClick(): void {
    if (!this.sfxEnabled) return;
    this.playTone(520, 0.05, 'triangle', 0.05, 0, 420);
  }

  public playRevealClue(): void {
    if (!this.sfxEnabled) return;
    this.playTone(440, 0.12, 'sine', 0.06, 0, 620);
    this.playTone(660, 0.16, 'sine', 0.05, 0.06, 780);
  }

  public playCommitTick(): void {
    if (!this.sfxEnabled) return;
    this.playTone(360, 0.035, 'triangle', 0.03, 0, 390);
  }

  public playIncorrect(): void {
    if (!this.sfxEnabled) return;
    this.playTone(210, 0.16, 'sawtooth', 0.045, 0, 155);
    this.playTone(165, 0.2, 'triangle', 0.05, 0.09, 125);
  }

  public playCorrect(): void {
    if (!this.chimesEnabled) return;
    // Crisp uplifting triad chime
    this.playTone(523.25, 0.22, 'sine', 0.08, 0); // C5
    this.playTone(659.25, 0.24, 'sine', 0.07, 0.07); // E5
    this.playTone(783.99, 0.34, 'triangle', 0.07, 0.14); // G5
  }

  public playChainLink(): void {
    if (!this.chimesEnabled) return;
    this.playTone(880, 0.18, 'sine', 0.06, 0, 1046.5);
  }

  public playVictory(): void {
    if (!this.chimesEnabled) return;
    this.playTone(523.25, 0.22, 'triangle', 0.08, 0);
    this.playTone(659.25, 0.22, 'triangle', 0.08, 0.1);
    this.playTone(783.99, 0.24, 'triangle', 0.08, 0.2);
    this.playTone(1046.5, 0.45, 'sine', 0.09, 0.32);
  }

  public playGameOver(): void {
    if (!this.sfxEnabled) return;
    this.playTone(310, 0.22, 'triangle', 0.06, 0, 260);
    this.playTone(230, 0.36, 'triangle', 0.06, 0.16, 175);
  }
}

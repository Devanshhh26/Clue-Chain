import type {
  ActiveRunState,
  GameMode,
  GuessFeedback,
  SaveDataV1,
} from '../types';
import {
  GAME_CONSTANTS,
  advanceToNextPuzzle,
  applyPassiveEnergyRegen,
  calculateEnergyWin,
  canRevealClue,
  clampCommitment,
  formatCountdown,
  getAccuracyPercent,
  getChainTier,
  getCurrentPuzzle,
  getEnergyMultiplierForClues,
  getMultiplierForClues,
  isCategoryRevealed,
  revealNextClue,
  setCommittedEnergy,
  startNewRun,
  submitGuess,
} from '../core/engine';
import { createDefaultSaveData } from '../core/persistence';
import { getDailyPuzzleQueue, getUtcDateString } from '../core/rng';
import { estimateEndlessStanding, renderStandingCurveSvg } from '../core/benchmark';
import { getPuzzleById } from '../data/puzzles';
import { PlayablesAdapter } from '../sdk/playables';
import { SoundEngine } from '../audio/sfx';
import {
  ICON_ARROW_RIGHT,
  ICON_BOLT,
  ICON_CALENDAR,
  ICON_CHART,
  ICON_CHECK,
  ICON_CLOSE,
  ICON_CROWN,
  ICON_EYE,
  ICON_FLAME,
  ICON_HELP,
  ICON_HOME,
  ICON_INFINITY,
  ICON_LINK,
  ICON_LOCK,
  ICON_PAUSE,
  ICON_PLAY,
  ICON_REFRESH,
  ICON_SETTINGS,
  ICON_TROPHY,
  LOGO_MARK_SVG,
} from './icons';

type Screen = 'home' | 'game' | 'summary';
type Modal = 'none' | 'howto' | 'stats' | 'settings' | 'tutorial' | 'energy';

interface FloatingBadge {
  target: 'energy' | 'score';
  text: string;
  tone: 'gain' | 'gold' | 'loss';
  key: number;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function modeLabel(mode: GameMode): string {
  if (mode === 'daily') return 'Daily Chain';
  if (mode === 'perfect') return 'Perfect Chain';
  return 'Endless Chain';
}

export class ClueChainApp {
  private readonly root: HTMLElement;
  private readonly playables: PlayablesAdapter;
  private readonly sfx: SoundEngine;

  private save: SaveDataV1 = createDefaultSaveData();
  private screen: Screen = 'home';
  private modal: Modal = 'none';
  private activeRun: ActiveRunState | null = null;
  private summaryRun: ActiveRunState | null = null;
  private correctOverlay: Extract<GuessFeedback, { kind: 'correct' }> | null = null;

  private userPaused = false;
  private hostPaused = false;
  private submitting = false;
  private feedbackMessage = '';
  private feedbackTone: 'error' | 'close' = 'error';
  private justRevealedClueIndex: number | null = null;
  private pulseStartLetter = false;
  private shakeControlPanel = false;
  private guessDraft = '';

  private displayedEnergy = 100;
  private displayedScore = 0;
  private rafIds = new Set<number>();
  private timeouts = new Set<number>();
  private floatSeq = 0;
  private pendingFloats: FloatingBadge[] = [];
  private regenIntervalId: number | null = null;
  private adBusy = false;
  private adStatusMessage = '';
  private pendingModeAfterRefill: GameMode | null = null;

  // Interactive tutorial state
  private tutorialStep = 0;
  private tutorialQuizAnswer: 'wrong' | 'correct' | null = null;
  private tutorialEnergyDemo = 12;
  private tutorialCluesDemo = 1;
  private pendingStartModeAfterTutorial: GameMode | null = null;

  constructor(root: HTMLElement, playables: PlayablesAdapter) {
    this.root = root;
    this.playables = playables;
    this.sfx = new SoundEngine();
  }

  public async init(): Promise<void> {
    // 1. Register YouTube Playables lifecycle handlers (no visibilitychange/blur fallback!)
    this.playables.bindLifecycle({
      onAudioEnabledChange: (enabled) => {
        this.sfx.setHostAudioEnabled(enabled);
        if (this.modal === 'settings') {
          this.render();
        }
      },
      onPause: () => this.enterHostPause(),
      onResume: () => this.exitHostPause(),
    });

    this.sfx.setHostAudioEnabled(this.playables.isAudioEnabled());

    // 2. Load cloud save (or standalone localStorage outside Playables) BEFORE any saveData()
    this.save = await this.playables.loadGameData();
    const regen = applyPassiveEnergyRegen(this.save);
    if (regen.changed) {
      void this.playables.saveGameData(this.save);
    }
    this.sfx.setPreferences(this.save.settings.sfxEnabled, this.save.settings.chimesEnabled);
    this.applyMotionPreference();
    this.startRegenTimer();

    // 3. Global keyboard shortcuts
    window.addEventListener('keydown', this.handleGlobalKeydown);

    // 4. First-render Home screen
    this.screen = 'home';
    this.render();

    // 5. Hide boot splash cleanly
    const splash = document.getElementById('boot-splash');
    if (splash) {
      splash.classList.add('hidden');
      this.scheduleTimeout(() => splash.remove(), 260);
    }

    // 6. Signal YouTube Playables that the game is fully interactive
    this.playables.notifyGameReady();
  }

  private get isPaused(): boolean {
    return this.hostPaused || this.userPaused;
  }

  private startRegenTimer(): void {
    if (this.regenIntervalId !== null) return;
    this.regenIntervalId = window.setInterval(() => {
      if (this.isPaused) return;
      const res = applyPassiveEnergyRegen(this.save);
      if (res.changed) {
        void this.playables.saveGameData(this.save);
        if (this.screen === 'home' || this.screen === 'summary' || this.modal === 'energy') {
          this.render();
          return;
        }
      }
      // Update live countdown labels without re-rendering the entire screen
      this.root.querySelectorAll<HTMLElement>('[data-regen-next]').forEach((el) => {
        el.textContent = formatCountdown(res.msToNextTick);
      });
      this.root.querySelectorAll<HTMLElement>('[data-regen-playable]').forEach((el) => {
        el.textContent = formatCountdown(res.msToPlayable);
      });
    }, 1000);
  }

  private stopRegenTimer(): void {
    if (this.regenIntervalId !== null) {
      window.clearInterval(this.regenIntervalId);
      this.regenIntervalId = null;
    }
  }

  private enterHostPause(): void {
    this.hostPaused = true;
    document.body.classList.add('is-paused');
    this.sfx.setPaused(true);
    this.stopRegenTimer();
    this.cancelTransientTimers();
    this.persistCurrentState();
    this.render();
  }

  private exitHostPause(): void {
    this.hostPaused = false;
    if (!this.userPaused) {
      document.body.classList.remove('is-paused');
      this.sfx.setPaused(false);
      const regen = applyPassiveEnergyRegen(this.save);
      if (regen.changed) {
        void this.playables.saveGameData(this.save);
      }
      this.startRegenTimer();
    }
    this.render();
  }

  private toggleUserPause(): void {
    if (this.hostPaused) return;
    this.sfx.unlock();
    this.sfx.playClick();
    this.userPaused = !this.userPaused;
    if (this.userPaused) {
      document.body.classList.add('is-paused');
      this.sfx.setPaused(true);
      this.stopRegenTimer();
      this.cancelTransientTimers();
      this.persistCurrentState();
    } else {
      document.body.classList.remove('is-paused');
      this.sfx.setPaused(false);
      this.startRegenTimer();
    }
    this.render();
  }

  private cancelTransientTimers(): void {
    for (const id of this.rafIds) {
      window.cancelAnimationFrame(id);
    }
    this.rafIds.clear();
    for (const id of this.timeouts) {
      window.clearTimeout(id);
    }
    this.timeouts.clear();
    if (this.activeRun) {
      this.displayedEnergy = this.activeRun.energy;
      this.displayedScore = this.activeRun.score;
    }
  }

  private scheduleTimeout(fn: () => void, ms: number): void {
    if (this.isPaused) return;
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      if (!this.isPaused) fn();
    }, ms);
    this.timeouts.add(id);
  }

  private applyMotionPreference(): void {
    if (this.save.settings.reducedMotion) {
      document.body.classList.add('reduced-motion');
    } else {
      document.body.classList.remove('reduced-motion');
    }
  }

  private async handleWatchAdRefill(): Promise<void> {
    if (this.adBusy || this.isPaused) return;
    this.sfx.unlock();
    this.adBusy = true;
    this.adStatusMessage = '';
    this.render();

    try {
      this.save.adRefillCount += 1;
      const rewardId = `energy-refill-50-${this.save.adRefillCount}`;
      const res = await this.playables.requestRewardedAd(rewardId);

      if (!res.ok) {
        this.adStatusMessage = res.message;
        return;
      }

      const prev = this.save.walletEnergy;
      this.save.walletEnergy = Math.min(GAME_CONSTANTS.MAX_ENERGY, prev + GAME_CONSTANTS.AD_REFILL_AMOUNT);
      if (this.save.walletEnergy >= GAME_CONSTANTS.REGEN_CAP) {
        this.save.lastEnergyRegenAt = Date.now();
      }
      const gained = this.save.walletEnergy - prev;
      this.sfx.playVictory();
      await this.playables.saveGameData(this.save);

      const pendingMode = this.pendingModeAfterRefill;
      this.pendingModeAfterRefill = null;
      if (pendingMode && this.save.walletEnergy >= GAME_CONSTANTS.MIN_ENERGY_TO_START) {
        this.modal = 'none';
        this.adStatusMessage = '';
        this.launchMode(pendingMode);
        return;
      }

      this.adStatusMessage = res.simulated
        ? `+${gained} energy added (local preview mode — real YouTube rewarded ad runs inside Playables).`
        : `+${gained} energy added! Ready to keep chaining.`;
    } finally {
      this.adBusy = false;
      this.render();
    }
  }

  private persistCurrentState(): void {
    if (this.activeRun && this.activeRun.status === 'active') {
      if (this.activeRun.mode === 'daily') {
        this.save.activeDailyRun = this.activeRun;
        this.save.activeRun = this.activeRun;
      } else {
        this.save.activeRun = this.activeRun;
      }
    }
    void this.playables.saveGameData(this.save);
  }

  private clearActiveRunSlot(mode: GameMode): void {
    if (mode === 'daily') {
      this.save.activeDailyRun = null;
    }
    if (this.save.activeRun?.mode === mode) {
      this.save.activeRun = null;
    }
  }

  private handleGlobalKeydown = (e: KeyboardEvent): void => {
    if (this.hostPaused) return;

    if (e.key === 'Escape') {
      if (this.modal !== 'none') {
        e.preventDefault();
        this.closeModal();
      } else if (this.screen === 'game' && !this.correctOverlay) {
        e.preventDefault();
        this.toggleUserPause();
      }
      return;
    }

    if (e.key === 'Enter' && this.correctOverlay && !this.isPaused && this.modal === 'none') {
      e.preventDefault();
      this.handleContinueFromCorrect();
    }
  };

  private openModal(modal: Modal): void {
    this.sfx.unlock();
    this.sfx.playClick();
    this.modal = modal;
    if (modal === 'tutorial') {
      this.tutorialStep = 0;
      this.tutorialQuizAnswer = null;
      this.tutorialEnergyDemo = 12;
      this.tutorialCluesDemo = 1;
    }
    this.render();
  }

  private closeModal(): void {
    this.sfx.unlock();
    this.sfx.playClick();
    const wasTutorial = this.modal === 'tutorial';
    this.modal = 'none';
    if (wasTutorial && !this.save.tutorialCompleted) {
      this.save.tutorialCompleted = true;
      void this.playables.saveGameData(this.save);
    }
    const pendingMode = this.pendingStartModeAfterTutorial;
    this.pendingStartModeAfterTutorial = null;
    if (pendingMode) {
      this.launchMode(pendingMode);
      return;
    }
    this.render();
  }

  private startModeWithTutorialCheck(mode: GameMode): void {
    this.sfx.unlock();
    this.sfx.playClick();
    if (!this.save.tutorialCompleted && !this.getResumableRun(mode)) {
      this.pendingStartModeAfterTutorial = mode;
      this.openModal('tutorial');
      return;
    }
    this.launchMode(mode);
  }

  private getResumableRun(mode: GameMode): ActiveRunState | null {
    const today = getUtcDateString();
    if (mode === 'daily') {
      if (this.save.activeDailyRun && this.save.activeDailyRun.dailyDate === today && this.save.activeDailyRun.status === 'active') {
        return this.save.activeDailyRun;
      }
      return null;
    }
    if (this.save.activeRun && this.save.activeRun.mode === mode && this.save.activeRun.status === 'active') {
      return this.save.activeRun;
    }
    return null;
  }

  private getTodayDailyRecord() {
    return this.save.dailyHistory[getUtcDateString()] ?? null;
  }

  private launchMode(mode: GameMode): void {
    if (this.isPaused) return;
    const today = getUtcDateString();

    // If Daily Chain already completed today, show today's summary
    if (mode === 'daily') {
      const doneToday = this.getTodayDailyRecord();
      const resumableDaily = this.getResumableRun('daily');
      if (resumableDaily) {
        this.resumeRun(resumableDaily);
        return;
      }
      if (doneToday?.completed) {
        this.showDailySummaryFromRecord();
        return;
      }
    }

    const run = startNewRun(mode, { utcDate: today, startingEnergy: this.save.walletEnergy });
    // Enforce minimum 50 energy to start a brand-new run
    const regen = applyPassiveEnergyRegen(this.save);
    if (regen.changed) {
      void this.playables.saveGameData(this.save);
    }
    if (this.save.walletEnergy < GAME_CONSTANTS.MIN_ENERGY_TO_START) {
      this.pendingModeAfterRefill = mode;
      this.adStatusMessage = '';
      this.modal = 'energy';
      this.render();
      return;
    }
    this.activeRun = run;
    this.summaryRun = null;
    this.correctOverlay = null;
    this.feedbackMessage = '';
    this.guessDraft = '';
    this.justRevealedClueIndex = 0;
    this.pulseStartLetter = false;
    this.displayedEnergy = run.energy;
    this.displayedScore = run.score;
    this.screen = 'game';
    this.persistCurrentState();
    this.render();
    this.focusGuessInput();
  }

  private resumeRun(run: ActiveRunState): void {
    if (this.isPaused) return;
    this.sfx.unlock();
    this.sfx.playClick();
    // If run was saved right after a correct answer before clicking Next, advance cleanly
    const lastHist = run.history[run.history.length - 1];
    const currentPuzzle = getCurrentPuzzle(run);
    let readyRun = run;
    if (lastHist && lastHist.solved && lastHist.puzzleId === currentPuzzle.id) {
      readyRun = advanceToNextPuzzle(run);
    }
    this.activeRun = readyRun;
    this.summaryRun = null;
    this.correctOverlay = null;
    this.feedbackMessage = '';
    this.guessDraft = '';
    this.justRevealedClueIndex = null;
    this.pulseStartLetter = Boolean(readyRun.requiredStartLetter);
    this.displayedEnergy = readyRun.energy;
    this.displayedScore = readyRun.score;
    this.screen = 'game';
    this.persistCurrentState();
    this.render();
    this.focusGuessInput();
  }

  private showDailySummaryFromRecord(): void {
    const today = getUtcDateString();
    const record = this.save.dailyHistory[today];
    if (!record) return;
    const queue = getDailyPuzzleQueue(today);
    const lastPuzzle = getPuzzleById(queue[Math.min(queue.length - 1, Math.max(0, record.puzzlesSolved - 1))]) ?? getPuzzleById(queue[0])!;
    this.summaryRun = {
      mode: 'daily',
      status: record.won ? 'won' : 'lost',
      dailyDate: today,
      targetCount: GAME_CONSTANTS.DAILY_COUNT,
      usedPuzzleIds: queue.slice(0, record.puzzlesSolved),
      currentPuzzleId: lastPuzzle.id,
      requiredStartLetter: null,
      previousAnswer: null,
      puzzleNumber: record.puzzlesSolved,
      energy: record.energyRemaining,
      score: record.score,
      chainLength: record.chainLength,
      longestChainInRun: record.chainLength,
      cluesRevealed: 5,
      attemptsUsed: 0,
      committedEnergy: 0,
      currentGuesses: [],
      history: queue.slice(0, record.puzzlesSolved).map((id) => {
        const p = getPuzzleById(id)!;
        return {
          puzzleId: id,
          answer: p.answer,
          category: p.category,
          cluesUsed: 1,
          attemptsUsed: 1,
          energyDelta: 0,
          scoreEarned: 0,
          solved: record.won || id !== lastPuzzle.id,
          startingLetter: p.startingLetter,
          endingLetter: p.endingLetter,
        };
      }),
      totalGuesses: record.puzzlesSolved,
      correctGuesses: Math.round((record.accuracy / 100) * Math.max(1, record.puzzlesSolved)),
      cluesPurchased: 0,
      endReason: record.won ? 'completed' : 'attempts',
      startedAt: Date.now(),
    };
    this.screen = 'summary';
    this.render();
  }

  private goHome(): void {
    this.sfx.unlock();
    this.sfx.playClick();
    if (this.userPaused) {
      this.userPaused = false;
      document.body.classList.remove('is-paused');
      this.sfx.setPaused(false);
    }
    this.persistCurrentState();
    this.correctOverlay = null;
    this.modal = 'none';
    this.screen = 'home';
    this.render();
  }

  private animateNumber(
    from: number,
    to: number,
    durationMs: number,
    onUpdate: (val: number) => void,
    onDone?: () => void,
  ): void {
    if (this.save.settings.reducedMotion || this.isPaused || from === to) {
      onUpdate(to);
      onDone?.();
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      if (this.isPaused) {
        onUpdate(to);
        return;
      }
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      onUpdate(Math.round(from + (to - from) * eased));
      if (t < 1) {
        const id = window.requestAnimationFrame(tick);
        this.rafIds.add(id);
      } else {
        onUpdate(to);
        onDone?.();
      }
    };
    const id = window.requestAnimationFrame(tick);
    this.rafIds.add(id);
  }

  private pushFloat(target: 'energy' | 'score', text: string, tone: 'gain' | 'gold' | 'loss'): void {
    this.floatSeq += 1;
    const key = this.floatSeq;
    this.pendingFloats.push({ target, text, tone, key });
    this.scheduleTimeout(() => {
      this.pendingFloats = this.pendingFloats.filter((f) => f.key !== key);
    }, 1050);
  }

  private handleSubmitGuess(rawGuess: string): void {
    if (!this.activeRun || this.submitting || this.isPaused || this.correctOverlay) return;
    this.sfx.unlock();
    this.submitting = true;

    try {
      const prevEnergy = this.activeRun.energy;
      const prevScore = this.activeRun.score;
      const { run, feedback } = submitGuess(this.activeRun, rawGuess, this.save);

      if (feedback.kind === 'invalid' || feedback.kind === 'close') {
        this.feedbackMessage = feedback.message;
        this.feedbackTone = feedback.kind === 'close' ? 'close' : 'error';
        if (feedback.kind === 'close') {
          this.sfx.playCommitTick();
        } else {
          this.shakeControlPanel = true;
          this.scheduleTimeout(() => {
            this.shakeControlPanel = false;
          }, 380);
        }
        this.render();
        this.focusGuessInput();
        return;
      }

      this.activeRun = run;
      this.feedbackMessage = '';
      this.feedbackTone = 'error';

      if (feedback.kind === 'correct') {
        this.guessDraft = '';
        this.correctOverlay = feedback;
        this.pushFloat('energy', `+${feedback.energyGained}`, 'gold');
        this.pushFloat('score', `+${feedback.scoreEarned}`, 'gain');

        if (feedback.runWon) {
          this.clearActiveRunSlot(run.mode);
          this.sfx.playVictory();
          void this.playables.sendScore(run.score);
        } else {
          this.sfx.playCorrect();
          void this.playables.sendScore(run.score);
        }

        this.persistCurrentState();
        this.render();

        this.animateNumber(prevEnergy, run.energy, 520, (v) => {
          this.displayedEnergy = v;
          const el = this.root.querySelector<HTMLElement>('[data-hud-energy]');
          if (el) el.textContent = String(v);
        });
        this.animateNumber(prevScore, run.score, 520, (v) => {
          this.displayedScore = v;
          const el = this.root.querySelector<HTMLElement>('[data-hud-score]');
          if (el) el.textContent = String(v);
        });
        return;
      }

      // Incorrect guess
      this.guessDraft = '';
      this.sfx.playIncorrect();
      this.shakeControlPanel = true;
      this.pushFloat('energy', `-${feedback.energyLost}`, 'loss');

      if (feedback.runEnded) {
        this.clearActiveRunSlot(run.mode);
        this.summaryRun = run;
        this.activeRun = null;
        this.sfx.playGameOver();
        void this.playables.sendScore(run.score);
        this.persistCurrentState();
        this.render();
        this.scheduleTimeout(() => {
          this.shakeControlPanel = false;
          this.screen = 'summary';
          this.render();
        }, 420);
        return;
      }

      this.justRevealedClueIndex = feedback.clueRevealed ? feedback.newCluesRevealed - 1 : null;
      this.feedbackMessage =
        feedback.clueRevealed
          ? `Not quite! -${feedback.energyLost} energy. Clue ${feedback.newCluesRevealed} unlocked.`
          : `Not quite! -${feedback.energyLost} energy. ${feedback.attemptsRemaining} attempt${feedback.attemptsRemaining === 1 ? '' : 's'} left.`;

      this.persistCurrentState();
      this.render();

      this.animateNumber(prevEnergy, run.energy, 340, (v) => {
        this.displayedEnergy = v;
        const el = this.root.querySelector<HTMLElement>('[data-hud-energy]');
        if (el) el.textContent = String(v);
      });

      const energyPill = this.root.querySelector<HTMLElement>('.hud-pill.energy');
      if (energyPill) {
        energyPill.classList.remove('flash-loss');
        void energyPill.offsetWidth;
        energyPill.classList.add('flash-loss');
      }

      this.scheduleTimeout(() => {
        this.shakeControlPanel = false;
        this.justRevealedClueIndex = null;
      }, 420);
      this.focusGuessInput();
    } finally {
      this.submitting = false;
    }
  }

  private handleContinueFromCorrect(): void {
    if (!this.correctOverlay || !this.activeRun || this.isPaused) return;
    this.sfx.unlock();

    if (this.correctOverlay.runWon) {
      this.summaryRun = this.activeRun;
      this.activeRun = null;
      this.correctOverlay = null;
      this.screen = 'summary';
      this.render();
      return;
    }

    this.sfx.playChainLink();
    this.activeRun = advanceToNextPuzzle(this.activeRun);
    this.correctOverlay = null;
    this.feedbackMessage = '';
    this.guessDraft = '';
    this.justRevealedClueIndex = 0;
    this.pulseStartLetter = true;
    this.persistCurrentState();
    this.render();
    this.scheduleTimeout(() => {
      this.pulseStartLetter = false;
      this.justRevealedClueIndex = null;
    }, 650);
    this.focusGuessInput();
  }

  private handleRevealClue(): void {
    if (!this.activeRun || this.isPaused || this.correctOverlay || this.submitting) return;
    this.sfx.unlock();
    const prevEnergy = this.activeRun.energy;
    const res = revealNextClue(this.activeRun);
    if (!res.ok) {
      this.feedbackMessage = res.message;
      this.render();
      return;
    }
    this.sfx.playRevealClue();
    this.activeRun = res.run;
    const wasAboveCap = this.save.walletEnergy >= GAME_CONSTANTS.REGEN_CAP;
    this.save.walletEnergy = res.run.energy;
    if (wasAboveCap && res.run.energy < GAME_CONSTANTS.REGEN_CAP) {
      this.save.lastEnergyRegenAt = Date.now();
    }
    this.justRevealedClueIndex = res.newCluesRevealed - 1;
    this.feedbackMessage = '';
    this.pushFloat('energy', `-${GAME_CONSTANTS.REVEAL_CLUE_COST}`, 'loss');
    this.persistCurrentState();
    this.render();
    this.animateNumber(prevEnergy, res.run.energy, 300, (v) => {
      this.displayedEnergy = v;
      const el = this.root.querySelector<HTMLElement>('[data-hud-energy]');
      if (el) el.textContent = String(v);
    });
    this.scheduleTimeout(() => {
      this.justRevealedClueIndex = null;
    }, 420);
    this.focusGuessInput();
  }

  private updateCommitUI(newAmount: number): void {
    if (!this.activeRun) return;
    this.activeRun = setCommittedEnergy(this.activeRun, newAmount);
    const val = this.activeRun.committedEnergy;
    const maxCommit = Math.min(GAME_CONSTANTS.MAX_COMMIT, this.activeRun.energy);
    const potentialGain = Math.min(
      GAME_CONSTANTS.MAX_ENERGY - this.activeRun.energy,
      calculateEnergyWin(val, this.activeRun.cluesRevealed),
    );

    const readout = this.root.querySelector<HTMLElement>('[data-commit-readout]');
    if (readout) readout.textContent = String(val);

    const gainEl = this.root.querySelector<HTMLElement>('[data-reward-energy]');
    if (gainEl) gainEl.textContent = `+${potentialGain}`;

    const slider = this.root.querySelector<HTMLInputElement>('[data-commit-slider]');
    if (slider) {
      slider.value = String(val);
      slider.max = String(Math.max(1, maxCommit));
    }

    this.root.querySelectorAll<HTMLButtonElement>('[data-commit-preset]').forEach((btn) => {
      const target = btn.dataset.commitPreset === 'max' ? maxCommit : Number(btn.dataset.commitPreset);
      btn.classList.toggle('active', target === val);
    });
  }

  private focusGuessInput(): void {
    // Only auto-focus on desktop pointers so mobile doesn't jerk the keyboard up abruptly on initial transitions
    const isFinePointer = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
    if (!isFinePointer || this.modal !== 'none' || this.isPaused) return;
    this.scheduleTimeout(() => {
      const input = this.root.querySelector<HTMLInputElement>('[data-guess-input]');
      if (input && !input.disabled) {
        input.focus({ preventScroll: true });
      }
    }, 40);
  }

  // ==================== RENDERING ====================

  private render(): void {
    const parts: string[] = [];

    if (this.screen === 'home') {
      parts.push(this.renderHomeScreen());
    } else if (this.screen === 'game' && this.activeRun) {
      parts.push(this.renderGameScreen(this.activeRun));
    } else if (this.screen === 'summary' && this.summaryRun) {
      parts.push(this.renderSummaryScreen(this.summaryRun));
    } else {
      parts.push(this.renderHomeScreen());
    }

    if (this.correctOverlay && this.activeRun && this.screen === 'game') {
      parts.push(this.renderCorrectOverlay(this.correctOverlay));
    }

    if (this.isPaused && (this.hostPaused || this.modal === 'none')) {
      parts.push(this.renderPauseOverlay());
    } else if (this.modal === 'howto') {
      parts.push(this.renderHowToModal());
    } else if (this.modal === 'stats') {
      parts.push(this.renderStatsModal());
    } else if (this.modal === 'settings') {
      parts.push(this.renderSettingsModal());
    } else if (this.modal === 'tutorial') {
      parts.push(this.renderTutorialModal());
    } else if (this.modal === 'energy') {
      parts.push(this.renderEnergyModal());
    }

    this.root.innerHTML = parts.join('');
    this.bindEvents();
  }

  private renderHomeScreen(): string {
    const { stats } = this.save;
    const dailyDone = this.getTodayDailyRecord();
    const dailyResume = this.getResumableRun('daily');
    const endlessResume = this.getResumableRun('endless');
    const perfectResume = this.getResumableRun('perfect');
    const primaryResume = this.save.activeRun?.status === 'active' ? this.save.activeRun : dailyResume;

    const resumeBanner = primaryResume
      ? `
        <div class="resume-banner">
          <div class="resume-meta">
            <span class="resume-title">Resume ${escapeHtml(modeLabel(primaryResume.mode))}</span>
            <span class="resume-sub tabular">
              Puzzle #${primaryResume.puzzleNumber} &middot; ${primaryResume.energy} energy &middot; ${primaryResume.score} pts
            </span>
          </div>
          <button class="btn btn-primary resume-btn" data-action="resume-primary" type="button">
            ${ICON_PLAY} Resume
          </button>
        </div>`
      : '';

    const dailyBadge = dailyDone?.completed
      ? `<span class="mode-badge done">Done Today</span>`
      : dailyResume
        ? `<span class="mode-badge cyan">In Progress</span>`
        : `<span class="mode-badge cyan">${escapeHtml(getUtcDateString())}</span>`;

    return `
      <main class="screen home-screen" aria-label="ClueChain Home">
        <header class="home-topbar">
          <div class="home-chips-left">
            <button
              class="wallet-chip tabular ${this.save.walletEnergy < GAME_CONSTANTS.MIN_ENERGY_TO_START ? 'is-low' : ''}"
              data-action="open-energy"
              type="button"
              title="Shared Energy Wallet (tap to recharge or view details)"
            >
              ${ICON_BOLT}
              <span>${this.save.walletEnergy}</span>
              ${this.save.walletEnergy < GAME_CONSTANTS.MIN_ENERGY_TO_START ? `<span class="wallet-tag">Low</span>` : ''}
            </button>
            <div class="streak-chip tabular" title="Daily Chain completion streak">
              ${ICON_FLAME}
              <span>${stats.dailyCurrentStreak}d</span>
            </div>
          </div>
          <div class="home-topbar-actions">
            <button class="icon-btn" data-action="open-stats" type="button" aria-label="Personal statistics" title="Statistics">
              ${ICON_CHART}
            </button>
            <button class="icon-btn" data-action="open-howto" type="button" aria-label="How to play" title="How to Play">
              ${ICON_HELP}
            </button>
            <button class="icon-btn" data-action="open-settings" type="button" aria-label="Settings" title="Settings">
              ${ICON_SETTINGS}
            </button>
          </div>
        </header>

        <section class="brand-hero">
          <span class="studio-eyebrow">Word Chain Puzzle</span>
          <div class="brand-logo">${LOGO_MARK_SVG}</div>
          <h1 class="brand-title">Clue<span>Chain</span></h1>
          <p class="brand-tagline">Connect the clues. Trust your instincts. Keep the chain alive.</p>
        </section>

        ${resumeBanner}

        <section class="mode-grid" aria-label="Game modes">
          <button class="mode-card is-daily" data-action="play-daily" type="button">
            <div class="mode-icon cyan">${ICON_CALENDAR}</div>
            <div class="mode-body">
              <div class="mode-title-row">
                <span class="mode-title">Daily Chain</span>
                ${dailyBadge}
              </div>
              <span class="mode-desc">${dailyDone?.completed ? `Today: ${dailyDone.score} pts · View summary` : '5 linked puzzles &middot; Same worldwide UTC chain'}</span>
            </div>
            <span class="mode-arrow">${ICON_ARROW_RIGHT}</span>
          </button>

          <button class="mode-card" data-action="play-endless" type="button">
            <div class="mode-icon gold">${ICON_INFINITY}</div>
            <div class="mode-body">
              <div class="mode-title-row">
                <span class="mode-title">Endless Chain</span>
                ${endlessResume ? `<span class="mode-badge cyan">Saved</span>` : ''}
              </div>
              <span class="mode-desc">Keep chaining as long as energy &amp; attempts last</span>
            </div>
            <span class="mode-arrow">${ICON_ARROW_RIGHT}</span>
          </button>

          <button class="mode-card is-perfect" data-action="play-perfect" type="button">
            <div class="mode-icon purple">${ICON_CROWN}</div>
            <div class="mode-body">
              <div class="mode-title-row">
                <span class="mode-title">Perfect Chain</span>
                ${perfectResume ? `<span class="mode-badge cyan">Saved</span>` : ''}
              </div>
              <span class="mode-desc">10 puzzles &middot; One wrong guess ends the run</span>
            </div>
            <span class="mode-arrow">${ICON_ARROW_RIGHT}</span>
          </button>
        </section>

        <section class="home-stats-bar" aria-label="Highlights">
          <div class="mini-stat">
            <div class="mini-stat-value cyan tabular">${stats.overallBestScore}</div>
            <div class="mini-stat-label">Best Score</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-value gold tabular">${stats.overallLongestChain}</div>
            <div class="mini-stat-label">Longest Chain</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-value tabular">${getAccuracyPercent(stats.totalCorrectGuesses, stats.totalGuesses)}%</div>
            <div class="mini-stat-label">Accuracy</div>
          </div>
        </section>

        <footer class="home-footer-links">
          <button class="btn btn-ghost" data-action="open-tutorial" type="button">
            ${ICON_LINK} Interactive Tutorial
          </button>
          <button class="btn btn-ghost" data-action="open-stats" type="button">
            ${ICON_TROPHY} Stats
          </button>
        </footer>
      </main>
    `;
  }

  private renderGameScreen(run: ActiveRunState): string {
    const puzzle = getCurrentPuzzle(run);
    const tier = getChainTier(run.mode, run.puzzleNumber);
    const showCategory = isCategoryRevealed(run);
    const mult = getMultiplierForClues(run.cluesRevealed);
    const energyMult = getEnergyMultiplierForClues(run.cluesRevealed);
    const maxCommit = Math.min(GAME_CONSTANTS.MAX_COMMIT, run.energy);
    const commitVal = clampCommitment(run.committedEnergy, run.energy);
    const potentialEnergyGain = Math.min(
      GAME_CONSTANTS.MAX_ENERGY - run.energy,
      calculateEnergyWin(commitVal, run.cluesRevealed),
    );
    const potentialScore = GAME_CONSTANTS.BASE_SCORE * mult + tier.scoreBonus;
    const revealAllowed = canRevealClue(run);
    const attemptsLeft = GAME_CONSTANTS.MAX_ATTEMPTS - run.attemptsUsed;

    const puzzleCounter = run.targetCount
      ? `Puzzle ${run.puzzleNumber} / ${run.targetCount}`
      : `Puzzle #${run.puzzleNumber}`;

    const energyFloats = this.pendingFloats
      .filter((f) => f.target === 'energy')
      .map((f) => `<span class="float-delta ${f.tone}">${escapeHtml(f.text)}</span>`)
      .join('');
    const scoreFloats = this.pendingFloats
      .filter((f) => f.target === 'score')
      .map((f) => `<span class="float-delta ${f.tone}">${escapeHtml(f.text)}</span>`)
      .join('');

    const chainStripContent = run.requiredStartLetter
      ? `
        <div class="chain-link-info">
          ${
            run.previousAnswer
              ? `<span class="prev-word-chip"><strong>${escapeHtml(run.previousAnswer.slice(0, -1))}<span class="end-char">${escapeHtml(run.previousAnswer.slice(-1))}</span></strong></span>
                 <span class="chain-arrow-icon">${ICON_ARROW_RIGHT}</span>`
              : ''
          }
          <span class="start-letter-badge">
            <span>Starts with</span>
            <span class="start-letter-tile ${this.pulseStartLetter ? 'pulse' : ''}">${escapeHtml(run.requiredStartLetter)}</span>
          </span>
        </div>`
      : `
        <div class="chain-link-info">
          <span class="start-letter-badge">First link &middot; Any starting letter</span>
        </div>`;

    const attemptPips = Array.from({ length: GAME_CONSTANTS.MAX_ATTEMPTS }, (_, i) => {
      const isUsed = i >= attemptsLeft;
      const isDanger = !isUsed && attemptsLeft === 1;
      return `<span class="attempt-pip ${isUsed ? 'used' : ''} ${isDanger ? 'danger' : ''}" aria-hidden="true"></span>`;
    }).join('');

    const clueCards = puzzle.clues
      .map((clueText, idx) => {
        const clueNumber = idx + 1;
        const isRevealed = clueNumber <= run.cluesRevealed;
        const isCurrentMult = clueNumber === run.cluesRevealed;
        const isJustRevealed = this.justRevealedClueIndex === idx;
        const clueMult = getMultiplierForClues(clueNumber);

        return `
          <div class="clue-card ${isRevealed ? 'is-revealed' : 'is-locked'} ${isCurrentMult ? 'is-current-mult' : ''} ${isJustRevealed ? 'is-just-revealed' : ''}">
            <span class="clue-num">${clueNumber}</span>
            <span class="clue-text">
              ${
                isRevealed
                  ? escapeHtml(clueText)
                  : `${ICON_LOCK}<span>Locked clue</span>`
              }
            </span>
            <span class="clue-mult-tag tabular">${clueMult}x</span>
          </div>`;
      })
      .join('');

    const wrongGuesses = run.currentGuesses.filter((g) => !g.correct);
    const wrongChips = wrongGuesses.length
      ? `<div class="wrong-guesses-row" aria-label="Previous incorrect guesses">
          ${wrongGuesses
            .map(
              (g) =>
                `<span class="wrong-guess-chip">&times; ${escapeHtml(g.text)} <span class="tabular">(${g.energyDelta})</span></span>`,
            )
            .join('')}
        </div>`
      : '';

    const presetOptions = [
      { label: '1', val: 1 },
      { label: '5', val: 5 },
      { label: '10', val: 10 },
      { label: '20', val: 20 },
      { label: 'MAX', val: maxCommit },
    ];

    const revealNote =
      run.cluesRevealed >= GAME_CONSTANTS.MAX_CLUES
        ? 'All clues revealed'
        : run.energy <= GAME_CONSTANTS.REVEAL_CLUE_COST
          ? 'Need 11+ energy to reveal a clue safely'
          : `Next clue lowers multiplier to ${getMultiplierForClues(run.cluesRevealed + 1)}x`;

    return `
      <main class="screen game-screen" aria-label="ClueChain Gameplay">
        <header class="hud">
          <div class="hud-left">
            <button class="icon-btn" data-action="pause" type="button" aria-label="Pause game" title="Pause">
              ${ICON_PAUSE}
            </button>
            <div class="hud-mode-block">
              <span class="hud-mode-name">${escapeHtml(modeLabel(run.mode))}</span>
              <span class="hud-puzzle-num tabular">${puzzleCounter}</span>
            </div>
          </div>

          <div class="hud-stats">
            <div class="hud-pill energy tabular" aria-label="Energy balance">
              ${ICON_BOLT}
              <span data-hud-energy>${this.displayedEnergy}</span>
              <span class="hud-pill-label">Energy</span>
              ${energyFloats}
            </div>
            <div class="hud-pill score tabular" aria-label="Score">
              <span data-hud-score>${this.displayedScore}</span>
              <span class="hud-pill-label">Pts</span>
              ${scoreFloats}
            </div>
            <div class="hud-pill chain tabular" aria-label="Current chain">
              ${ICON_LINK}
              <span>${run.chainLength}</span>
            </div>
          </div>
        </header>

        <div class="game-layout">
          <section class="game-col-clues">
            <div class="chain-strip">
              ${chainStripContent}
              ${
                showCategory
                  ? `<span class="category-pill">${escapeHtml(puzzle.category)}</span>`
                  : `<span class="category-pill is-hidden" title="Category unlocks at Clue ${tier.hideCategoryUntilClue}">? Clue ${tier.hideCategoryUntilClue}</span>`
              }
            </div>

            <div class="clue-panel">
              <div class="clue-panel-header">
                <div class="clue-panel-meta">
                  <span class="clue-panel-title">Clues &middot; ${run.cluesRevealed}/5</span>
                  <span class="diff-badge diff-${puzzle.difficulty}" title="${tier.name} tier (difficulty ${puzzle.difficulty}/3)">
                    ${escapeHtml(tier.name)} &middot; ${'●'.repeat(puzzle.difficulty)}${'○'.repeat(3 - puzzle.difficulty)}
                  </span>
                </div>
                <div class="attempts-pips" aria-label="${attemptsLeft} attempts remaining">
                  <span class="attempts-label">${attemptsLeft} left</span>
                  ${attemptPips}
                </div>
              </div>
              <div class="clues-list">
                ${clueCards}
              </div>
              ${wrongChips}
            </div>
          </section>

          <section class="game-col-controls">
            <div class="control-panel ${this.shakeControlPanel ? 'shake' : ''}">
              ${
                run.mode === 'perfect'
                  ? `<div class="perfect-warning">${ICON_CROWN}<span>One wrong guess ends Perfect Chain</span></div>`
                  : ''
              }

              <form class="guess-form" data-guess-form novalidate>
                <label for="guess-input" class="sr-only">Enter your guess</label>
                <div class="input-wrap">
                  <input
                    id="guess-input"
                    data-guess-input
                    class="guess-input ${run.requiredStartLetter ? 'has-start-hint' : ''}"
                    type="text"
                    autocomplete="off"
                    autocorrect="off"
                    autocapitalize="characters"
                    spellcheck="false"
                    enterkeyhint="done"
                    maxlength="60"
                    placeholder="${run.requiredStartLetter ? `Starts with ${run.requiredStartLetter}…` : 'Type your answer…'}"
                    value="${escapeHtml(this.guessDraft)}"
                    ${this.isPaused ? 'disabled' : ''}
                  />
                  ${
                    run.requiredStartLetter
                      ? `<span class="input-start-pill" aria-hidden="true">${escapeHtml(run.requiredStartLetter)}</span>`
                      : ''
                  }
                </div>

                <p class="feedback-line ${this.feedbackTone === 'close' ? 'is-close' : ''} ${this.feedbackMessage ? '' : 'empty'}" role="status" aria-live="polite">
                  ${escapeHtml(this.feedbackMessage)}
                </p>

                <div class="commit-box">
                  <div class="commit-header">
                    <span class="commit-label">Energy Commitment</span>
                    <span class="commit-value-readout tabular">
                      ${ICON_BOLT}
                      <span data-commit-readout>${commitVal}</span>
                    </span>
                  </div>
                  <input
                    data-commit-slider
                    class="commit-slider"
                    type="range"
                    min="1"
                    max="${Math.max(1, maxCommit)}"
                    step="1"
                    value="${commitVal}"
                    aria-label="Energy to commit"
                    ${maxCommit <= 1 || this.isPaused ? 'disabled' : ''}
                  />
                  <div class="commit-presets">
                    ${presetOptions
                      .map((opt) => {
                        const disabled = opt.val > maxCommit || opt.val <= 0;
                        const active = opt.val === commitVal && !disabled;
                        return `<button
                          class="preset-btn tabular ${active ? 'active' : ''}"
                          type="button"
                          data-commit-preset="${opt.label === 'MAX' ? 'max' : opt.val}"
                          ${disabled ? 'disabled' : ''}
                        >${opt.label}</button>`;
                      })
                      .join('')}
                  </div>
                  <div class="reward-preview">
                    <div class="reward-cell">
                      <div class="reward-cell-label">Energy Rate</div>
                      <div class="reward-cell-val purple tabular">${energyMult}x</div>
                    </div>
                    <div class="reward-cell">
                      <div class="reward-cell-label">Win Energy</div>
                      <div class="reward-cell-val gold tabular" data-reward-energy>+${potentialEnergyGain}</div>
                    </div>
                    <div class="reward-cell">
                      <div class="reward-cell-label">Win Score</div>
                      <div class="reward-cell-val cyan tabular">+${potentialScore}</div>
                    </div>
                  </div>
                </div>

                <div class="action-row">
                  <button
                    class="btn btn-gold"
                    type="button"
                    data-action="reveal-clue"
                    ${revealAllowed && !this.isPaused ? '' : 'disabled'}
                  >
                    ${ICON_EYE}
                    <span>Clue (-10)</span>
                  </button>
                  <button
                    class="btn btn-primary"
                    type="submit"
                    data-action="submit-guess"
                    ${this.isPaused ? 'disabled' : ''}
                  >
                    <span>Submit Answer</span>
                  </button>
                </div>
                <p class="reveal-hint-note">${revealNote}</p>
              </form>
            </div>
          </section>
        </div>
      </main>
    `;
  }

  private renderCorrectOverlay(fb: Extract<GuessFeedback, { kind: 'correct' }>): string {
    const ans = fb.puzzle.answer;
    const lastIdx = (() => {
      for (let i = ans.length - 1; i >= 0; i--) {
        if (/[A-Za-z]/.test(ans[i])) return i;
      }
      return ans.length - 1;
    })();
    const beforeLast = escapeHtml(ans.slice(0, lastIdx));
    const lastChar = escapeHtml(ans[lastIdx]);
    const afterLast = escapeHtml(ans.slice(lastIdx + 1));

    const handoff = !fb.runWon
      ? `
        <div class="chain-handoff">
          <span class="handoff-letter from">${escapeHtml(fb.nextStartLetter)}</span>
          <span class="handoff-arrow">
            ${ICON_ARROW_RIGHT}
            <span>Next answer starts with</span>
          </span>
          <span class="handoff-letter to">${escapeHtml(fb.nextStartLetter)}</span>
        </div>`
      : '';

    return `
      <div class="overlay" role="dialog" aria-modal="true" aria-label="Correct answer">
        <div class="modal-card correct-card">
          <span class="correct-badge">${ICON_CHECK} ${fb.multiplier}x Chain Hit</span>
          ${
            fb.tierUpTo
              ? `<span class="tier-up-pill">Tier Up &rarr; ${escapeHtml(fb.tierUpTo.name)}${
                  fb.tierUpTo.hideCategoryUntilClue > 1
                    ? ` &middot; Mystery Category!`
                    : ` &middot; +${fb.tierUpTo.scoreBonus} Bonus`
                }</span>`
              : ''
          }
          <div class="revealed-answer">${beforeLast}<span class="last-letter-highlight">${lastChar}</span>${afterLast}</div>
          <p class="correct-explanation">${escapeHtml(fb.puzzle.explanation)}</p>

          <div class="reward-summary-grid">
            <div class="reward-summary-box">
              <div class="reward-summary-val gold tabular">+${fb.energyGained}</div>
              <div class="reward-summary-label">${fb.cappedEnergy ? `Energy (Cap ${GAME_CONSTANTS.MAX_ENERGY})` : `Energy (${fb.energyMultiplier}x)`}</div>
            </div>
            <div class="reward-summary-box">
              <div class="reward-summary-val cyan tabular">+${fb.scoreEarned}</div>
              <div class="reward-summary-label">${fb.tierBonus > 0 ? `Score (+${fb.tierBonus} tier)` : 'Score Earned'}</div>
            </div>
          </div>

          ${handoff}

          <button class="btn btn-primary" type="button" data-action="next-puzzle">
            <span>${fb.runWon ? 'View Results' : 'Next Puzzle'}</span>
            ${ICON_ARROW_RIGHT}
          </button>
        </div>
      </div>
    `;
  }

  private renderSummaryScreen(run: ActiveRunState): string {
    const won = run.status === 'won';
    const lastPuzzle = getPuzzleById(run.currentPuzzleId) ?? getPuzzleById(run.history[run.history.length - 1]?.puzzleId ?? '');
    const accuracy = getAccuracyPercent(run.correctGuesses, run.totalGuesses);

    let subtitle = '';
    if (won && run.mode === 'daily') subtitle = 'Daily Chain Complete';
    else if (won && run.mode === 'perfect') subtitle = 'Flawless 10-Link Chain';
    else if (run.endReason === 'wrong_perfect') subtitle = 'Chain Broken';
    else if (run.endReason === 'energy') subtitle = 'Out of Energy';
    else subtitle = 'Out of Attempts';

    const trail = run.history.length
      ? `<div class="chain-trail" aria-label="Chain sequence">
          ${run.history
            .map(
              (h) => `<span class="trail-chip ${h.solved ? 'solved' : 'missed'}">${escapeHtml(h.answer)}</span>`,
            )
            .join('')}
        </div>`
      : '';

    const showBest = Boolean(run.isNewBestScore || run.isNewBestChain);
    const endlessStandingHtml =
      run.mode === 'endless'
        ? (() => {
            const standing = estimateEndlessStanding(run.chainLength, run.score);
            return `
              <section class="standing-card" aria-label="Estimated Endless standing">
                <div class="standing-header">
                  <span class="standing-rank">${escapeHtml(standing.rankTitle)}</span>
                  <span class="standing-pill tabular">${escapeHtml(standing.topLabel)}</span>
                </div>
                ${renderStandingCurveSvg(standing)}
                <p class="standing-note">Estimated difficulty curve &middot; Local only, no player data stored</p>
              </section>`;
          })()
        : '';

    return `
      <main class="screen summary-screen" aria-label="Run Summary">
        <div class="summary-card">
          <span class="summary-badge ${won ? 'won' : 'lost'}">${escapeHtml(modeLabel(run.mode))}</span>
          <h1 class="summary-title">${escapeHtml(subtitle)}</h1>

          ${showBest ? `<span class="pb-pill">${ICON_TROPHY} New Personal Best!</span>` : ''}

          ${endlessStandingHtml}

          ${
            lastPuzzle
              ? `
                <div class="summary-final-answer">
                  <div class="summary-final-label">${won ? 'Final Link' : 'Final Puzzle Answer'}</div>
                  <div class="summary-final-word">${escapeHtml(lastPuzzle.answer)}</div>
                  <div class="summary-final-expl">${escapeHtml(lastPuzzle.explanation)}</div>
                </div>`
              : ''
          }

          <div class="summary-stats-grid">
            <div class="summary-stat-cell">
              <div class="summary-stat-val cyan tabular">${run.score}</div>
              <div class="summary-stat-label">Final Score</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val purple tabular">${run.longestChainInRun}</div>
              <div class="summary-stat-label">Longest Chain</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${run.chainLength}</div>
              <div class="summary-stat-label">Puzzles Solved</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${accuracy}%</div>
              <div class="summary-stat-label">Guess Accuracy</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val gold tabular">${run.energy}</div>
              <div class="summary-stat-label">Energy Left</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${this.save.stats.dailyCurrentStreak}</div>
              <div class="summary-stat-label">Daily Streak</div>
            </div>
          </div>

          ${trail}

          ${
            this.save.walletEnergy < GAME_CONSTANTS.MIN_ENERGY_TO_START
              ? (() => {
                  const regen = applyPassiveEnergyRegen(this.save);
                  return `
                    <div class="low-energy-box">
                      <div class="low-energy-title">Need ${GAME_CONSTANTS.MIN_ENERGY_TO_START} energy to start a new run</div>
                      <div class="low-energy-sub tabular">
                        Recharging +${GAME_CONSTANTS.REGEN_AMOUNT}/min &middot; Ready in <strong data-regen-playable>${formatCountdown(regen.msToPlayable)}</strong>
                      </div>
                      <button class="btn btn-gold" type="button" data-action="watch-ad-refill" ${this.adBusy ? 'disabled' : ''}>
                        ${ICON_BOLT} ${this.adBusy ? 'Loading Ad…' : `Watch Ad (+${GAME_CONSTANTS.AD_REFILL_AMOUNT})`}
                      </button>
                    </div>`;
                })()
              : ''
          }

          <div class="summary-actions">
            <button class="btn btn-secondary" type="button" data-action="go-home">
              ${ICON_HOME} Home
            </button>
            <button class="btn btn-primary" type="button" data-action="play-again" data-mode="${run.mode}">
              ${ICON_REFRESH} ${run.mode === 'daily' ? 'Endless' : 'Play Again'}
            </button>
          </div>
        </div>
      </main>
    `;
  }

  private renderPauseOverlay(): string {
    const label = this.hostPaused ? 'Paused' : 'Game Paused';
    const note = this.hostPaused
      ? 'ClueChain is paused by YouTube. Your progress is saved and play will resume automatically when you return.'
      : 'Your run progress is saved automatically.';
    return `
      <div class="overlay pause-overlay" role="dialog" aria-modal="true" aria-label="Game paused">
        <div class="modal-card" style="text-align: center;">
          <h2 class="modal-title">${label}</h2>
          <p class="modal-body-text">${note}</p>
          ${
            this.hostPaused
              ? ''
              : `
                <button class="btn btn-primary" type="button" data-action="resume-pause">
                  ${ICON_PLAY} Resume
                </button>
                <button class="btn btn-secondary" type="button" data-action="go-home">
                  ${ICON_HOME} Home
                </button>
                <button class="btn btn-ghost" type="button" data-action="open-settings">
                  ${ICON_SETTINGS} Settings
                </button>
              `
          }
        </div>
      </div>
    `;
  }

  private renderHowToModal(): string {
    return `
      <div class="overlay" data-overlay-backdrop role="dialog" aria-modal="true" aria-label="How to play ClueChain">
        <div class="modal-card">
          <div class="modal-header">
            <h2 class="modal-title">How to Play</h2>
            <button class="icon-btn" data-action="close-modal" type="button" aria-label="Close">${ICON_CLOSE}</button>
          </div>

          <div class="howto-list">
            <div class="howto-item">
              <span class="howto-num">1</span>
              <span class="howto-text"><strong>Deduce from clues.</strong> Each puzzle hides one answer behind five clues—from tricky to crystal clear.</span>
            </div>
            <div class="howto-item">
              <span class="howto-num">2</span>
              <span class="howto-text"><strong>Commit energy (1–30).</strong> Higher confidence earns bigger rewards. A wrong guess deducts your commitment and unlocks the next clue.</span>
            </div>
            <div class="howto-item">
              <span class="howto-num">3</span>
              <span class="howto-text"><strong>Optional Reveal Clue.</strong> Spend 10 energy to reveal the next clue without spending an attempt.</span>
            </div>
            <div class="howto-item">
              <span class="howto-num">4</span>
              <span class="howto-text"><strong>Keep the chain alive.</strong> The last letter of each canonical answer becomes the first letter of the next puzzle.</span>
            </div>
          </div>

          <table class="mult-table" aria-label="Multiplier table">
            <thead>
              <tr><th>Clues</th><th>Energy Gain</th><th>Score Bonus</th></tr>
            </thead>
            <tbody>
              <tr><td>1 clue</td><td><strong>1.2x</strong></td><td>+500</td></tr>
              <tr><td>2 clues</td><td><strong>0.9x</strong></td><td>+400</td></tr>
              <tr><td>3 clues</td><td><strong>0.6x</strong></td><td>+300</td></tr>
              <tr><td>4 clues</td><td><strong>0.35x</strong></td><td>+200</td></tr>
              <tr><td>5 clues</td><td><strong>0.15x</strong></td><td>+100</td></tr>
            </tbody>
          </table>

          <p class="modal-body-text" style="font-size:12px;text-align:center;">
            Your energy wallet carries across all modes (max 500). It recharges +5 every minute up to 100.
          </p>

          <button class="btn btn-primary" type="button" data-action="close-modal">Got It</button>
        </div>
      </div>
    `;
  }

  private renderStatsModal(): string {
    const s = this.save.stats;
    const acc = getAccuracyPercent(s.totalCorrectGuesses, s.totalGuesses);
    const bestEndlessStanding =
      s.endlessLongestChain > 0 || s.endlessBestScore > 0
        ? estimateEndlessStanding(s.endlessLongestChain, s.endlessBestScore)
        : null;
    return `
      <div class="overlay" data-overlay-backdrop role="dialog" aria-modal="true" aria-label="Personal statistics">
        <div class="modal-card">
          <div class="modal-header">
            <h2 class="modal-title">Your Statistics</h2>
            <button class="icon-btn" data-action="close-modal" type="button" aria-label="Close">${ICON_CLOSE}</button>
          </div>

          ${
            bestEndlessStanding
              ? `
                <section class="standing-card standing-card-compact" aria-label="Best Endless standing">
                  <div class="standing-header">
                    <span class="standing-rank">Endless: ${escapeHtml(bestEndlessStanding.rankTitle)}</span>
                    <span class="standing-pill tabular">${escapeHtml(bestEndlessStanding.topLabel)}</span>
                  </div>
                  ${renderStandingCurveSvg(bestEndlessStanding)}
                  <p class="standing-note">Estimated curve based on your best Endless run &middot; Local only</p>
                </section>`
              : ''
          }

          <div class="stats-grid-modal">
            <div class="summary-stat-cell">
              <div class="summary-stat-val cyan tabular">${s.overallBestScore}</div>
              <div class="summary-stat-label">Best Score</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val purple tabular">${s.overallLongestChain}</div>
              <div class="summary-stat-label">Longest Chain</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val gold tabular">${s.dailyCurrentStreak}</div>
              <div class="summary-stat-label">Daily Streak</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${s.dailyLongestStreak}</div>
              <div class="summary-stat-label">Best Daily Streak</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${s.endlessBestScore}</div>
              <div class="summary-stat-label">Endless Best</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${s.perfectCompletions}</div>
              <div class="summary-stat-label">Perfect Wins</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${s.totalPuzzlesSolved}</div>
              <div class="summary-stat-label">Puzzles Solved</div>
            </div>
            <div class="summary-stat-cell">
              <div class="summary-stat-val tabular">${acc}%</div>
              <div class="summary-stat-label">Accuracy</div>
            </div>
          </div>

          <button class="btn btn-secondary" type="button" data-action="close-modal">Close</button>
        </div>
      </div>
    `;
  }

  private renderEnergyModal(): string {
    const regen = applyPassiveEnergyRegen(this.save);
    const energy = this.save.walletEnergy;
    const minPlay = GAME_CONSTANTS.MIN_ENERGY_TO_START;
    const needMore = energy < minPlay;
    const fillPct = Math.min(100, Math.round((energy / GAME_CONSTANTS.REGEN_CAP) * 100));
    const isInPlayables = this.playables.isInPlayablesEnv();

    return `
      <div class="overlay" data-overlay-backdrop role="dialog" aria-modal="true" aria-label="Energy wallet and recharge">
        <div class="modal-card" style="text-align:center;">
          <div class="modal-header">
            <h2 class="modal-title">Energy Wallet</h2>
            <button class="icon-btn" data-action="close-modal" type="button" aria-label="Close">${ICON_CLOSE}</button>
          </div>

          <div class="energy-wallet-hero tabular">
            ${ICON_BOLT}
            <span>${energy}</span>
            <small>/ ${GAME_CONSTANTS.MAX_ENERGY} max</small>
          </div>

          <div class="energy-meter" aria-label="Recharge progress toward ${GAME_CONSTANTS.REGEN_CAP}">
            <div class="energy-meter-fill" style="width:${fillPct}%"></div>
            <span class="energy-meter-mark" style="left:50%" title="50 energy needed to play"></span>
          </div>

          <p class="modal-body-text" style="font-size:13px;">
            ${
              needMore
                ? `You need at least <strong>${minPlay} energy</strong> to start a new game. Auto-recharge restores <strong>+${GAME_CONSTANTS.REGEN_AMOUNT} every minute</strong> up to ${GAME_CONSTANTS.REGEN_CAP}.`
                : energy < GAME_CONSTANTS.REGEN_CAP
                  ? `Passive recharge is active: <strong>+${GAME_CONSTANTS.REGEN_AMOUNT} every minute</strong> until you reach ${GAME_CONSTANTS.REGEN_CAP}.`
                  : `Your wallet is full for auto-recharge! Win smart bets to push it up to ${GAME_CONSTANTS.MAX_ENERGY}.`
            }
          </p>

          ${
            energy < GAME_CONSTANTS.REGEN_CAP
              ? `
                <div class="reward-summary-grid">
                  <div class="reward-summary-box">
                    <div class="reward-summary-val gold tabular" data-regen-next>${formatCountdown(regen.msToNextTick)}</div>
                    <div class="reward-summary-label">Next +${GAME_CONSTANTS.REGEN_AMOUNT}</div>
                  </div>
                  <div class="reward-summary-box">
                    <div class="reward-summary-val cyan tabular" data-regen-playable>${needMore ? formatCountdown(regen.msToPlayable) : 'READY'}</div>
                    <div class="reward-summary-label">${needMore ? `Until ${minPlay}` : 'Can Play'}</div>
                  </div>
                </div>`
              : ''
          }

          ${
            this.adStatusMessage
              ? `<p class="feedback-line is-close" role="status" aria-live="polite" style="margin:0;">${escapeHtml(this.adStatusMessage)}</p>`
              : ''
          }

          <button
            class="btn btn-gold"
            type="button"
            data-action="watch-ad-refill"
            ${this.adBusy || energy >= GAME_CONSTANTS.MAX_ENERGY ? 'disabled' : ''}
          >
            ${ICON_BOLT}
            <span>${
              this.adBusy
                ? 'Loading Ad…'
                : isInPlayables
                  ? `Watch Ad (+${GAME_CONSTANTS.AD_REFILL_AMOUNT} Energy)`
                  : `Refill +${GAME_CONSTANTS.AD_REFILL_AMOUNT} Energy (Ad Preview)`
            }</span>
          </button>

          <button class="btn btn-secondary" type="button" data-action="close-modal">Close</button>
        </div>
      </div>
    `;
  }

  private renderSettingsModal(): string {
    const hostMuted = !this.playables.isAudioEnabled();
    const { sfxEnabled, chimesEnabled, reducedMotion } = this.save.settings;

    return `
      <div class="overlay" data-overlay-backdrop role="dialog" aria-modal="true" aria-label="Settings">
        <div class="modal-card">
          <div class="modal-header">
            <h2 class="modal-title">Settings</h2>
            <button class="icon-btn" data-action="close-modal" type="button" aria-label="Close">${ICON_CLOSE}</button>
          </div>

          ${
            hostMuted
              ? `<div class="host-mute-note">Audio is currently muted by YouTube. Unmute in YouTube controls to hear sound effects.</div>`
              : ''
          }

          <div>
            <div class="setting-row">
              <div class="setting-meta">
                <span class="setting-name">Interaction Sounds</span>
                <span class="setting-desc">Clicks, clue reveals, and wrong-guess cues</span>
              </div>
              <button
                class="switch ${sfxEnabled && !hostMuted ? 'on' : ''}"
                type="button"
                role="switch"
                aria-checked="${sfxEnabled && !hostMuted}"
                aria-label="Toggle interaction sounds"
                data-action="toggle-sfx"
                ${hostMuted ? 'disabled' : ''}
              ></button>
            </div>

            <div class="setting-row">
              <div class="setting-meta">
                <span class="setting-name">Answer Chimes</span>
                <span class="setting-desc">Musical chimes for chain hits and victories</span>
              </div>
              <button
                class="switch ${chimesEnabled && !hostMuted ? 'on' : ''}"
                type="button"
                role="switch"
                aria-checked="${chimesEnabled && !hostMuted}"
                aria-label="Toggle answer chimes"
                data-action="toggle-chimes"
                ${hostMuted ? 'disabled' : ''}
              ></button>
            </div>

            <div class="setting-row">
              <div class="setting-meta">
                <span class="setting-name">Reduced Motion</span>
                <span class="setting-desc">Minimize shakes, pops, and sliding transitions</span>
              </div>
              <button
                class="switch ${reducedMotion ? 'on' : ''}"
                type="button"
                role="switch"
                aria-checked="${reducedMotion}"
                aria-label="Toggle reduced motion"
                data-action="toggle-motion"
              ></button>
            </div>
          </div>

          <button class="btn btn-secondary" type="button" data-action="open-tutorial">
            ${ICON_LINK} Replay Interactive Tutorial
          </button>
          <button class="btn btn-primary" type="button" data-action="close-modal">Done</button>
        </div>
      </div>
    `;
  }

  private renderTutorialModal(): string {
    const step = this.tutorialStep;
    const dots = [0, 1, 2, 3]
      .map((i) => `<span class="tutorial-dot ${i === step ? 'active' : ''}"></span>`)
      .join('');

    let body = '';
    if (step === 0) {
      body = `
        <h3 class="modal-title" style="font-size:18px;">1. Crack the clue</h3>
        <p class="modal-body-text">Each puzzle starts with just <strong>Clue 1</strong>. Try solving this quick demo:</p>
        <div class="tutorial-demo-box">
          <div class="clue-card is-revealed is-current-mult">
            <span class="clue-num">1</span>
            <span class="clue-text">Acoustic reflection</span>
            <span class="clue-mult-tag tabular">5x</span>
          </div>
          <div class="tutorial-choices">
            <button class="tutorial-choice-btn ${this.tutorialQuizAnswer === 'wrong' ? 'wrong' : ''}" type="button" data-tut-choice="wrong">Shadow</button>
            <button class="tutorial-choice-btn ${this.tutorialQuizAnswer === 'correct' ? 'correct' : ''}" type="button" data-tut-choice="correct">Echo</button>
            <button class="tutorial-choice-btn ${this.tutorialQuizAnswer === 'wrong' ? 'wrong' : ''}" type="button" data-tut-choice="wrong">Prism</button>
          </div>
          <span class="modal-body-text" style="font-size:12.5px;text-align:center;">
            ${
              this.tutorialQuizAnswer === 'correct'
                ? 'Spot on! Answering on Clue 1 earns a huge 5x bonus.'
                : this.tutorialQuizAnswer === 'wrong'
                  ? 'Try again — think of a sound bouncing off canyon walls.'
                  : 'Tap an answer above to test it.'
            }
          </span>
        </div>
      `;
    } else if (step === 1) {
      const demoGain = calculateEnergyWin(this.tutorialEnergyDemo, 1);
      body = `
        <h3 class="modal-title" style="font-size:18px;">2. Bet your confidence</h3>
        <p class="modal-body-text">Energy carries across every game! Commit <strong>1 to 30 energy</strong> per guess — solve early to grow your wallet.</p>
        <div class="tutorial-demo-box">
          <div class="commit-header">
            <span class="commit-label">Demo Commitment</span>
            <span class="commit-value-readout tabular">${ICON_BOLT} <span data-tut-energy>${this.tutorialEnergyDemo}</span></span>
          </div>
          <input class="commit-slider" type="range" min="1" max="30" value="${this.tutorialEnergyDemo}" data-tut-slider />
          <div class="reward-preview">
            <div class="reward-cell">
              <div class="reward-cell-label">Win (1.2x)</div>
              <div class="reward-cell-val gold tabular" data-tut-win>+${demoGain}</div>
            </div>
            <div class="reward-cell">
              <div class="reward-cell-label">Miss</div>
              <div class="reward-cell-val tabular" style="color:var(--rose);" data-tut-lose>-${this.tutorialEnergyDemo}</div>
            </div>
            <div class="reward-cell">
              <div class="reward-cell-label">Score</div>
              <div class="reward-cell-val cyan tabular">+500</div>
            </div>
          </div>
        </div>
      `;
    } else if (step === 2) {
      const mult = getMultiplierForClues(this.tutorialCluesDemo);
      const eMult = getEnergyMultiplierForClues(this.tutorialCluesDemo);
      body = `
        <h3 class="modal-title" style="font-size:18px;">3. Clues trade off reward</h3>
        <p class="modal-body-text">Wrong guesses auto-unlock a clue. You can also tap <strong>Reveal Clue (-10)</strong> without losing an attempt—rewards drop each time.</p>
        <div class="tutorial-demo-box">
          <div class="commit-header">
            <span class="commit-label">Clues shown: ${this.tutorialCluesDemo} / 5</span>
            <span class="category-pill tabular">${eMult}x Energy</span>
          </div>
          <button class="btn btn-gold" type="button" data-tut-reveal ${this.tutorialCluesDemo >= 5 ? 'disabled' : ''}>
            ${ICON_EYE} ${this.tutorialCluesDemo >= 5 ? 'All Clues Revealed' : 'Reveal Next Clue'}
          </button>
          <span class="modal-body-text" style="font-size:12.5px;text-align:center;">
            10 energy bet earns <strong style="color:#a86800;">+${calculateEnergyWin(10, this.tutorialCluesDemo)} energy</strong> &amp; <strong style="color:var(--lettuce-dark);">+${100 * mult} score</strong>.
          </span>
        </div>
      `;
    } else {
      body = `
        <h3 class="modal-title" style="font-size:18px;">4. Link the chain</h3>
        <p class="modal-body-text">Every solved puzzle hands its <strong>last letter</strong> forward to start the very next answer:</p>
        <div class="tutorial-demo-box">
          <div class="tutorial-chain-example">
            <span>PLANET<span class="lit">S</span></span>
            <span class="arrow">&rarr;</span>
            <span><span class="lit">S</span>OCCE<span class="lit">R</span></span>
            <span class="arrow">&rarr;</span>
            <span><span class="lit">R</span>OBO<span class="lit">T</span></span>
            <span class="arrow">&rarr;</span>
            <span><span class="lit">T</span>ELESCOP<span class="lit">E</span></span>
          </div>
          <span class="modal-body-text" style="font-size:12.5px;text-align:center;">
            Use that starting letter to narrow every guess and build huge streaks!
          </span>
        </div>
      `;
    }

    return `
      <div class="overlay" role="dialog" aria-modal="true" aria-label="Interactive tutorial">
        <div class="modal-card">
          <div class="modal-header">
            <span class="category-pill">Quick Guide</span>
            <button class="btn btn-ghost" style="min-height:34px;padding:0 10px;font-size:13px;" type="button" data-action="skip-tutorial">Skip</button>
          </div>
          ${body}
          <div class="tutorial-steps-dots">${dots}</div>
          <div class="tutorial-actions">
            <button class="btn btn-secondary" type="button" data-action="tut-prev" ${step === 0 ? 'disabled' : ''}>Back</button>
            <button class="btn btn-primary" type="button" data-action="tut-next">
              ${step === 3 ? (this.pendingStartModeAfterTutorial ? 'Start Playing' : 'Done') : 'Next'}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  // ==================== EVENT BINDING ====================

  private bindEvents(): void {
    // Backdrop click closes non-mandatory modals
    const backdrop = this.root.querySelector<HTMLElement>('[data-overlay-backdrop]');
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) this.closeModal();
      });
    }

    // Guess input state preservation & mobile keyboard ergonomics
    const input = this.root.querySelector<HTMLInputElement>('[data-guess-input]');
    if (input) {
      input.addEventListener('input', () => {
        this.guessDraft = input.value;
        if (this.feedbackMessage) {
          const line = this.root.querySelector<HTMLElement>('.feedback-line');
          if (line) {
            line.textContent = '';
            line.classList.add('empty');
          }
          this.feedbackMessage = '';
        }
      });
      input.addEventListener('focus', () => {
        this.scheduleTimeout(() => {
          input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 180);
      });
    }

    // Guess form submit
    const form = this.root.querySelector<HTMLFormElement>('[data-guess-form]');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = input ? input.value : this.guessDraft;
        this.handleSubmitGuess(val);
      });
    }

    // Energy commitment slider (live smooth DOM update without full re-render)
    const slider = this.root.querySelector<HTMLInputElement>('[data-commit-slider]');
    if (slider) {
      slider.addEventListener('input', () => {
        this.sfx.unlock();
        this.sfx.playCommitTick();
        this.updateCommitUI(Number(slider.value));
      });
    }

    // Preset commitment buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-commit-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.activeRun || this.isPaused) return;
        this.sfx.unlock();
        this.sfx.playClick();
        const maxCommit = Math.min(GAME_CONSTANTS.MAX_COMMIT, this.activeRun.energy);
        const val = btn.dataset.commitPreset === 'max' ? maxCommit : Number(btn.dataset.commitPreset);
        this.updateCommitUI(val);
      });
    });

    // Tutorial interactive controls
    this.root.querySelectorAll<HTMLButtonElement>('[data-tut-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.sfx.unlock();
        const choice = btn.dataset.tutChoice as 'correct' | 'wrong';
        this.tutorialQuizAnswer = choice;
        if (choice === 'correct') this.sfx.playCorrect();
        else this.sfx.playIncorrect();
        this.render();
      });
    });

    const tutSlider = this.root.querySelector<HTMLInputElement>('[data-tut-slider]');
    if (tutSlider) {
      tutSlider.addEventListener('input', () => {
        const val = Number(tutSlider.value);
        this.tutorialEnergyDemo = val;
        const eEl = this.root.querySelector<HTMLElement>('[data-tut-energy]');
        const wEl = this.root.querySelector<HTMLElement>('[data-tut-win]');
        const lEl = this.root.querySelector<HTMLElement>('[data-tut-lose]');
        if (eEl) eEl.textContent = String(val);
        if (wEl) wEl.textContent = `+${calculateEnergyWin(val, 1)}`;
        if (lEl) lEl.textContent = `-${val}`;
      });
    }

    const tutReveal = this.root.querySelector<HTMLButtonElement>('[data-tut-reveal]');
    if (tutReveal) {
      tutReveal.addEventListener('click', () => {
        this.sfx.unlock();
        this.sfx.playRevealClue();
        this.tutorialCluesDemo = Math.min(5, this.tutorialCluesDemo + 1);
        this.render();
      });
    }

    // Action buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (this.hostPaused) return;

        switch (action) {
          case 'play-daily':
            this.startModeWithTutorialCheck('daily');
            break;
          case 'play-endless':
            this.startModeWithTutorialCheck('endless');
            break;
          case 'play-perfect':
            this.startModeWithTutorialCheck('perfect');
            break;
          case 'resume-primary': {
            const target = this.save.activeRun?.status === 'active' ? this.save.activeRun : this.getResumableRun('daily');
            if (target) this.resumeRun(target);
            break;
          }
          case 'reveal-clue':
            this.handleRevealClue();
            break;
          case 'next-puzzle':
            this.handleContinueFromCorrect();
            break;
          case 'pause':
          case 'resume-pause':
            this.toggleUserPause();
            break;
          case 'go-home':
            this.goHome();
            break;
          case 'play-again': {
            const prevMode = btn.dataset.mode as GameMode | undefined;
            this.launchMode(prevMode === 'daily' ? 'endless' : (prevMode ?? 'endless'));
            break;
          }
          case 'open-howto':
            this.openModal('howto');
            break;
          case 'open-stats':
            this.openModal('stats');
            break;
          case 'open-settings':
            this.openModal('settings');
            break;
          case 'open-tutorial':
            this.openModal('tutorial');
            break;
          case 'open-energy':
            this.adStatusMessage = '';
            this.openModal('energy');
            break;
          case 'watch-ad-refill':
            void this.handleWatchAdRefill();
            break;
          case 'close-modal':
          case 'skip-tutorial':
            this.closeModal();
            break;
          case 'tut-prev':
            this.sfx.playClick();
            this.tutorialStep = Math.max(0, this.tutorialStep - 1);
            this.render();
            break;
          case 'tut-next':
            this.sfx.playClick();
            if (this.tutorialStep < 3) {
              this.tutorialStep += 1;
              this.render();
            } else {
              this.closeModal();
            }
            break;
          case 'toggle-sfx':
            this.save.settings.sfxEnabled = !this.save.settings.sfxEnabled;
            this.sfx.setPreferences(this.save.settings.sfxEnabled, this.save.settings.chimesEnabled);
            if (this.save.settings.sfxEnabled) this.sfx.playClick();
            void this.playables.saveGameData(this.save);
            this.render();
            break;
          case 'toggle-chimes':
            this.save.settings.chimesEnabled = !this.save.settings.chimesEnabled;
            this.sfx.setPreferences(this.save.settings.sfxEnabled, this.save.settings.chimesEnabled);
            if (this.save.settings.chimesEnabled) this.sfx.playChainLink();
            void this.playables.saveGameData(this.save);
            this.render();
            break;
          case 'toggle-motion':
            this.save.settings.reducedMotion = !this.save.settings.reducedMotion;
            this.applyMotionPreference();
            void this.playables.saveGameData(this.save);
            this.render();
            break;
        }
      });
    });
  }
}

import type {
  ActiveRunState,
  ChainTierInfo,
  GameMode,
  GuessFeedback,
  PlayerStats,
  Puzzle,
  SaveDataV1,
} from '../types';
import { getPuzzleById } from '../data/puzzles';
import { checkGuessMatch, validateGuessInput } from './normalize';
import {
  buildPlannedChain,
  getDailyPuzzleQueue,
  getPreviousUtcDateString,
  getUtcDateString,
  hashString,
  selectNextEndlessPuzzle,
} from './rng';

export const GAME_CONSTANTS = {
  STARTING_ENERGY: 100,
  MAX_ENERGY: 500,
  MIN_ENERGY_TO_START: 50,
  REGEN_CAP: 100,
  REGEN_AMOUNT: 5,
  REGEN_INTERVAL_MS: 60_000, // +5 energy every 1 minute (0 -> 50 takes 10 min)
  AD_REFILL_AMOUNT: 50,
  MIN_COMMIT: 1,
  MAX_COMMIT: 30,
  DEFAULT_COMMIT: 10,
  REVEAL_CLUE_COST: 10,
  MAX_CLUES: 5,
  MAX_ATTEMPTS: 5,
  BASE_SCORE: 100,
  DAILY_COUNT: 5,
  PERFECT_COUNT: 10,
} as const;

export function getMultiplierForClues(cluesRevealed: number): number {
  const clamped = Math.max(1, Math.min(GAME_CONSTANTS.MAX_CLUES, Math.floor(cluesRevealed)));
  return 6 - clamped; // Score multiplier: 1->5x, 2->4x, 3->3x, 4->2x, 5->1x
}

/**
 * Tighter, anti-hoarding energy profit multiplier per clue count:
 * 1 clue -> 1.2x (+36 on 30 bet)
 * 2 clues -> 0.9x (+27 on 30 bet)
 * 3 clues -> 0.6x (+18 on 30 bet)
 * 4 clues -> 0.35x (+11 on 30 bet)
 * 5 clues -> 0.15x (+5 on 30 bet)
 */
const ENERGY_MULTIPLIERS = [1.2, 0.9, 0.6, 0.35, 0.15] as const;

export function getEnergyMultiplierForClues(cluesRevealed: number): number {
  const clamped = Math.max(1, Math.min(GAME_CONSTANTS.MAX_CLUES, Math.floor(cluesRevealed)));
  return ENERGY_MULTIPLIERS[clamped - 1];
}

export function calculateEnergyWin(committed: number, cluesRevealed: number): number {
  if (committed <= 0) return 0;
  return Math.max(1, Math.round(committed * getEnergyMultiplierForClues(cluesRevealed)));
}

/**
 * Applies elapsed passive energy recharge (+5 every minute up to REGEN_CAP = 100).
 * Returns whether walletEnergy changed so callers know whether to persist.
 */
export function applyPassiveEnergyRegen(save: SaveDataV1, nowMs: number = Date.now()): {
  changed: boolean;
  added: number;
  msToNextTick: number;
  msToPlayable: number;
} {
  const cap = GAME_CONSTANTS.REGEN_CAP;
  const interval = GAME_CONSTANTS.REGEN_INTERVAL_MS;
  const step = GAME_CONSTANTS.REGEN_AMOUNT;

  if (save.walletEnergy >= cap) {
    save.lastEnergyRegenAt = nowMs;
    return { changed: false, added: 0, msToNextTick: 0, msToPlayable: 0 };
  }

  const last = save.lastEnergyRegenAt > 0 && save.lastEnergyRegenAt <= nowMs ? save.lastEnergyRegenAt : nowMs;
  const elapsed = nowMs - last;
  const ticks = Math.floor(elapsed / interval);
  let added = 0;
  let changed = false;

  if (ticks > 0) {
    const nextEnergy = Math.min(cap, save.walletEnergy + ticks * step);
    added = nextEnergy - save.walletEnergy;
    save.walletEnergy = nextEnergy;
    changed = added > 0;
    if (save.walletEnergy >= cap) {
      save.lastEnergyRegenAt = nowMs;
    } else {
      save.lastEnergyRegenAt = last + ticks * interval;
    }
  }

  const remainingToNext =
    save.walletEnergy >= cap ? 0 : Math.max(0, interval - (nowMs - save.lastEnergyRegenAt));

  let msToPlayable = 0;
  if (save.walletEnergy < GAME_CONSTANTS.MIN_ENERGY_TO_START) {
    const deficit = GAME_CONSTANTS.MIN_ENERGY_TO_START - save.walletEnergy;
    const ticksNeeded = Math.ceil(deficit / step);
    msToPlayable = remainingToNext + Math.max(0, ticksNeeded - 1) * interval;
  }

  return { changed, added, msToNextTick: remainingToNext, msToPlayable };
}

export function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/**
 * Progressive difficulty tier based on mode and 1-based puzzleNumber.
 * - Warm-Up (Tier 1): standard play, category visible, +0 bonus
 * - Rising  (Tier 2): medium puzzles, category visible, +50 bonus
 * - Sharp   (Tier 3): hard puzzles, category hidden until Clue 2, +100 bonus
 * - Master  (Tier 4): hardest puzzles, category hidden until Clue 3, +150 bonus
 */
export function getChainTier(mode: GameMode, puzzleNumber: number): ChainTierInfo {
  if (mode === 'daily') {
    if (puzzleNumber <= 2) return { level: 1, name: 'Warm-Up', scoreBonus: 0, hideCategoryUntilClue: 1 };
    if (puzzleNumber <= 4) return { level: 2, name: 'Rising', scoreBonus: 50, hideCategoryUntilClue: 1 };
    return { level: 3, name: 'Sharp', scoreBonus: 100, hideCategoryUntilClue: 2 };
  }
  if (mode === 'perfect') {
    if (puzzleNumber <= 3) return { level: 1, name: 'Warm-Up', scoreBonus: 0, hideCategoryUntilClue: 1 };
    if (puzzleNumber <= 6) return { level: 2, name: 'Rising', scoreBonus: 50, hideCategoryUntilClue: 1 };
    if (puzzleNumber <= 8) return { level: 3, name: 'Sharp', scoreBonus: 100, hideCategoryUntilClue: 2 };
    return { level: 4, name: 'Master', scoreBonus: 150, hideCategoryUntilClue: 3 };
  }
  // Endless Chain
  if (puzzleNumber <= 3) return { level: 1, name: 'Warm-Up', scoreBonus: 0, hideCategoryUntilClue: 1 };
  if (puzzleNumber <= 6) return { level: 2, name: 'Rising', scoreBonus: 50, hideCategoryUntilClue: 1 };
  if (puzzleNumber <= 10) return { level: 3, name: 'Sharp', scoreBonus: 100, hideCategoryUntilClue: 2 };
  return { level: 4, name: 'Master', scoreBonus: 150, hideCategoryUntilClue: 3 };
}

export function isCategoryRevealed(run: ActiveRunState): boolean {
  const tier = getChainTier(run.mode, run.puzzleNumber);
  return run.cluesRevealed >= tier.hideCategoryUntilClue;
}

export function clampCommitment(amount: number, energy: number): number {
  const maxAllowed = Math.min(GAME_CONSTANTS.MAX_COMMIT, Math.max(0, Math.floor(energy)));
  if (maxAllowed <= 0) return 0;
  return Math.max(GAME_CONSTANTS.MIN_COMMIT, Math.min(maxAllowed, Math.floor(amount)));
}

export function canRevealClue(run: ActiveRunState): boolean {
  if (run.status !== 'active') return false;
  if (run.cluesRevealed >= GAME_CONSTANTS.MAX_CLUES) return false;
  // Player must keep at least 1 energy point left over to place a guess
  return run.energy > GAME_CONSTANTS.REVEAL_CLUE_COST;
}

export function getAccuracyPercent(correctGuesses: number, totalGuesses: number): number {
  if (totalGuesses <= 0) return 0;
  return Math.round((correctGuesses / totalGuesses) * 100);
}

export function getCurrentPuzzle(run: ActiveRunState): Puzzle {
  const puzzle = getPuzzleById(run.currentPuzzleId);
  if (!puzzle) {
    throw new Error(`Missing puzzle for id "${run.currentPuzzleId}"`);
  }
  return puzzle;
}

export function startNewRun(
  mode: GameMode,
  options?: { utcDate?: string; seed?: number; startingEnergy?: number },
): ActiveRunState {
  const utcDate = options?.utcDate ?? getUtcDateString();
  const initialEnergy =
    typeof options?.startingEnergy === 'number' && Number.isFinite(options.startingEnergy)
      ? Math.max(1, Math.min(GAME_CONSTANTS.MAX_ENERGY, Math.floor(options.startingEnergy)))
      : GAME_CONSTANTS.STARTING_ENERGY;
  let firstPuzzle: Puzzle;
  let plannedQueue: string[] | undefined;
  let targetCount: number | null = null;

  if (mode === 'daily') {
    plannedQueue = getDailyPuzzleQueue(utcDate);
    targetCount = GAME_CONSTANTS.DAILY_COUNT;
    firstPuzzle = getPuzzleById(plannedQueue[0])!;
  } else if (mode === 'perfect') {
    const seed = options?.seed ?? hashString(`ClueChain-Perfect-${Date.now()}-${Math.random()}`);
    plannedQueue = buildPlannedChain(GAME_CONSTANTS.PERFECT_COUNT, seed, 'perfect');
    targetCount = GAME_CONSTANTS.PERFECT_COUNT;
    firstPuzzle = getPuzzleById(plannedQueue[0])!;
  } else {
    firstPuzzle = selectNextEndlessPuzzle(null, [], 0);
  }

  return {
    mode,
    status: 'active',
    dailyDate: mode === 'daily' ? utcDate : null,
    targetCount,
    usedPuzzleIds: [firstPuzzle.id],
    currentPuzzleId: firstPuzzle.id,
    requiredStartLetter: null,
    previousAnswer: null,
    puzzleNumber: 1,
    energy: initialEnergy,
    score: 0,
    chainLength: 0,
    longestChainInRun: 0,
    cluesRevealed: 1,
    attemptsUsed: 0,
    committedEnergy: clampCommitment(GAME_CONSTANTS.DEFAULT_COMMIT, initialEnergy),
    currentGuesses: [],
    history: [],
    totalGuesses: 0,
    correctGuesses: 0,
    cluesPurchased: 0,
    endReason: null,
    startedAt: Date.now(),
    plannedQueue,
  };
}

export function setCommittedEnergy(run: ActiveRunState, amount: number): ActiveRunState {
  if (run.status !== 'active') return run;
  return {
    ...run,
    committedEnergy: clampCommitment(amount, run.energy),
  };
}

export function revealNextClue(
  run: ActiveRunState,
): { ok: true; run: ActiveRunState; newCluesRevealed: number; newMultiplier: number } | { ok: false; message: string } {
  if (run.status !== 'active') {
    return { ok: false, message: 'This run has already ended.' };
  }
  if (run.cluesRevealed >= GAME_CONSTANTS.MAX_CLUES) {
    return { ok: false, message: 'All five clues are already revealed.' };
  }
  if (run.energy <= GAME_CONSTANTS.REVEAL_CLUE_COST) {
    return { ok: false, message: 'Need at least 11 energy to reveal a clue and keep guessing.' };
  }

  const nextEnergy = run.energy - GAME_CONSTANTS.REVEAL_CLUE_COST;
  const nextClues = run.cluesRevealed + 1;
  const updated: ActiveRunState = {
    ...run,
    energy: nextEnergy,
    cluesRevealed: nextClues,
    cluesPurchased: run.cluesPurchased + 1,
    committedEnergy: clampCommitment(run.committedEnergy, nextEnergy),
  };

  return {
    ok: true,
    run: updated,
    newCluesRevealed: nextClues,
    newMultiplier: getMultiplierForClues(nextClues),
  };
}

function finalizeRunStats(
  save: SaveDataV1,
  run: ActiveRunState,
): { isNewBestScore: boolean; isNewBestChain: boolean } {
  const stats: PlayerStats = { ...save.stats };
  stats.totalRuns += 1;
  stats.totalPuzzlesSolved += run.chainLength;
  stats.totalCorrectGuesses += run.correctGuesses;
  stats.totalGuesses += run.totalGuesses;
  stats.totalCluesPurchased += run.cluesPurchased;

  const isNewBestScore = run.score > stats.overallBestScore && run.score > 0;
  const isNewBestChain = run.longestChainInRun > stats.overallLongestChain && run.longestChainInRun > 0;

  let modeBestScoreBeat = false;
  if (run.mode === 'endless') {
    if (run.score > stats.endlessBestScore) {
      stats.endlessBestScore = run.score;
      modeBestScoreBeat = true;
    }
    stats.endlessLongestChain = Math.max(stats.endlessLongestChain, run.longestChainInRun);
  } else if (run.mode === 'perfect') {
    if (run.score > stats.perfectBestScore) {
      stats.perfectBestScore = run.score;
      modeBestScoreBeat = true;
    }
    stats.perfectLongestChain = Math.max(stats.perfectLongestChain, run.longestChainInRun);
    if (run.status === 'won') {
      stats.perfectCompletions += 1;
    }
  } else if (run.mode === 'daily') {
    if (run.score > stats.dailyBestScore) {
      stats.dailyBestScore = run.score;
      modeBestScoreBeat = true;
    }
    const dailyDate = run.dailyDate ?? getUtcDateString();
    const existing = save.dailyHistory[dailyDate];
    if (!existing || run.score >= existing.score) {
      save.dailyHistory[dailyDate] = {
        date: dailyDate,
        completed: true,
        won: run.status === 'won',
        score: run.score,
        chainLength: run.chainLength,
        energyRemaining: run.energy,
        accuracy: getAccuracyPercent(run.correctGuesses, run.totalGuesses),
        puzzlesSolved: run.chainLength,
      };
    }

    if (run.status === 'won') {
      stats.dailyCompletions += 1;
      if (stats.lastDailyCompletedDate !== dailyDate) {
        const yesterday = getPreviousUtcDateString(dailyDate);
        if (stats.lastDailyCompletedDate === yesterday) {
          stats.dailyCurrentStreak += 1;
        } else {
          stats.dailyCurrentStreak = 1;
        }
        stats.dailyLongestStreak = Math.max(stats.dailyLongestStreak, stats.dailyCurrentStreak);
        stats.lastDailyCompletedDate = dailyDate;
      }
    } else if (stats.lastDailyCompletedDate !== dailyDate) {
      // Only break streak if player hasn't already completed today
      const yesterday = getPreviousUtcDateString(dailyDate);
      if (stats.lastDailyCompletedDate !== yesterday) {
        stats.dailyCurrentStreak = 0;
      }
    }
  }

  stats.overallBestScore = Math.max(stats.overallBestScore, run.score);
  stats.overallLongestChain = Math.max(stats.overallLongestChain, run.longestChainInRun);
  save.stats = stats;

  return {
    isNewBestScore: isNewBestScore || (modeBestScoreBeat && run.score > 0),
    isNewBestChain,
  };
}

/**
 * Advances a run from a solved puzzle to the next connected puzzle.
 * Only call after celebrating/confirming a correct answer (when !runEnded).
 */
export function advanceToNextPuzzle(run: ActiveRunState): ActiveRunState {
  if (run.status !== 'active') return run;
  const lastRecord = run.history[run.history.length - 1];
  if (!lastRecord || !lastRecord.solved) return run;

  const requiredStart = lastRecord.endingLetter;
  let nextPuzzle: Puzzle | undefined;

  if (run.plannedQueue && run.puzzleNumber < run.plannedQueue.length) {
    const candidate = getPuzzleById(run.plannedQueue[run.puzzleNumber]);
    if (candidate && candidate.startingLetter === requiredStart) {
      nextPuzzle = candidate;
    }
  }

  if (!nextPuzzle) {
    nextPuzzle = selectNextEndlessPuzzle(requiredStart, run.usedPuzzleIds, run.chainLength);
  }

  return {
    ...run,
    usedPuzzleIds: [...run.usedPuzzleIds, nextPuzzle.id],
    currentPuzzleId: nextPuzzle.id,
    requiredStartLetter: requiredStart,
    previousAnswer: lastRecord.answer,
    puzzleNumber: run.puzzleNumber + 1,
    cluesRevealed: 1,
    attemptsUsed: 0,
    committedEnergy: clampCommitment(run.committedEnergy, run.energy),
    currentGuesses: [],
  };
}

/**
 * Submits a guess against the current puzzle. Mutates nothing on input `save`
 * except when finalizing a completed/ended run, returning a fresh `run` object.
 */
export function submitGuess(
  run: ActiveRunState,
  rawInput: string,
  save: SaveDataV1,
): { run: ActiveRunState; feedback: GuessFeedback } {
  if (run.status !== 'active') {
    return {
      run,
      feedback: { kind: 'invalid', message: 'This run has already finished.' },
    };
  }

  const validation = validateGuessInput(rawInput);
  if (!validation.ok) {
    return {
      run,
      feedback: { kind: 'invalid', message: validation.message },
    };
  }

  const puzzle = getCurrentPuzzle(run);
  const committed = clampCommitment(run.committedEnergy, run.energy);
  if (committed <= 0) {
    return {
      run,
      feedback: { kind: 'invalid', message: 'No energy left to commit.' },
    };
  }

  const match = checkGuessMatch(validation.clean, puzzle.answer, puzzle.acceptedAnswers);
  if (match === 'close') {
    return {
      run,
      feedback: {
        kind: 'close',
        message: 'So close! Check your spelling — no energy or attempt lost.',
      },
    };
  }
  const correct = match === 'exact';

  if (correct) {
    const multiplier = getMultiplierForClues(run.cluesRevealed);
    const energyMultiplier = getEnergyMultiplierForClues(run.cluesRevealed);
    const currentTier = getChainTier(run.mode, run.puzzleNumber);
    const tierBonus = currentTier.scoreBonus;
    const rawEnergyGain = calculateEnergyWin(committed, run.cluesRevealed);
    const tentativeEnergy = run.energy + rawEnergyGain;
    const newEnergy = Math.min(GAME_CONSTANTS.MAX_ENERGY, tentativeEnergy);
    const actualEnergyGained = newEnergy - run.energy;
    const cappedEnergy = tentativeEnergy > GAME_CONSTANTS.MAX_ENERGY;
    const scoreEarned = GAME_CONSTANTS.BASE_SCORE * multiplier + tierBonus;
    const newScore = run.score + scoreEarned;
    const newChainLength = run.chainLength + 1;
    const newLongest = Math.max(run.longestChainInRun, newChainLength);

    const runWon = run.targetCount !== null && newChainLength >= run.targetCount;
    const nextTier = !runWon ? getChainTier(run.mode, run.puzzleNumber + 1) : null;
    const tierUpTo = nextTier && nextTier.level > currentTier.level ? nextTier : null;

    const stepRecord = {
      puzzleId: puzzle.id,
      answer: puzzle.answer,
      category: puzzle.category,
      cluesUsed: run.cluesRevealed,
      attemptsUsed: run.attemptsUsed + 1,
      energyDelta: actualEnergyGained,
      scoreEarned,
      solved: true,
      startingLetter: puzzle.startingLetter,
      endingLetter: puzzle.endingLetter,
    };

    const updatedRun: ActiveRunState = {
      ...run,
      energy: newEnergy,
      score: newScore,
      chainLength: newChainLength,
      longestChainInRun: newLongest,
      attemptsUsed: run.attemptsUsed + 1,
      totalGuesses: run.totalGuesses + 1,
      correctGuesses: run.correctGuesses + 1,
      committedEnergy: clampCommitment(committed, newEnergy),
      currentGuesses: [
        ...run.currentGuesses,
        { text: validation.clean, correct: true, energyDelta: actualEnergyGained },
      ],
      history: [...run.history, stepRecord],
      status: runWon ? 'won' : 'active',
      endReason: runWon ? 'completed' : null,
    };

    // Persist shared wallet energy directly across runs
    save.walletEnergy = newEnergy;
    if (newEnergy >= GAME_CONSTANTS.REGEN_CAP) {
      save.lastEnergyRegenAt = Date.now();
    }

    let isNewBestScore = false;
    let isNewBestChain = false;
    if (runWon) {
      const res = finalizeRunStats(save, updatedRun);
      isNewBestScore = res.isNewBestScore;
      isNewBestChain = res.isNewBestChain;
      updatedRun.isNewBestScore = isNewBestScore;
      updatedRun.isNewBestChain = isNewBestChain;
    }

    return {
      run: updatedRun,
      feedback: {
        kind: 'correct',
        puzzle,
        submitted: validation.clean,
        multiplier,
        energyMultiplier,
        tierBonus,
        tierUpTo,
        energyCommitted: committed,
        energyGained: actualEnergyGained,
        scoreEarned,
        newEnergy,
        newScore,
        cappedEnergy,
        nextStartLetter: puzzle.endingLetter,
        runEnded: runWon,
        runWon,
        isNewBestScore,
        isNewBestChain,
      },
    };
  }

  // Incorrect guess path
  const newEnergy = Math.max(0, run.energy - committed);
  // Sync wallet energy immediately on loss too
  const wasAboveCap = save.walletEnergy >= GAME_CONSTANTS.REGEN_CAP;
  save.walletEnergy = newEnergy;
  if (wasAboveCap && newEnergy < GAME_CONSTANTS.REGEN_CAP) {
    save.lastEnergyRegenAt = Date.now();
  }
  const newAttemptsUsed = run.attemptsUsed + 1;
  const attemptsRemaining = Math.max(0, GAME_CONSTANTS.MAX_ATTEMPTS - newAttemptsUsed);

  let endReason: 'attempts' | 'energy' | 'wrong_perfect' | null = null;
  if (run.mode === 'perfect') {
    endReason = 'wrong_perfect';
  } else if (newEnergy <= 0) {
    endReason = 'energy';
  } else if (newAttemptsUsed >= GAME_CONSTANTS.MAX_ATTEMPTS) {
    endReason = 'attempts';
  }

  const runEnded = endReason !== null;
  const shouldRevealClue = !runEnded && run.cluesRevealed < GAME_CONSTANTS.MAX_CLUES;
  const newCluesRevealed = shouldRevealClue ? run.cluesRevealed + 1 : run.cluesRevealed;

  const history = runEnded
    ? [
        ...run.history,
        {
          puzzleId: puzzle.id,
          answer: puzzle.answer,
          category: puzzle.category,
          cluesUsed: run.cluesRevealed,
          attemptsUsed: newAttemptsUsed,
          energyDelta: -committed,
          scoreEarned: 0,
          solved: false,
          startingLetter: puzzle.startingLetter,
          endingLetter: puzzle.endingLetter,
        },
      ]
    : run.history;

  const updatedRun: ActiveRunState = {
    ...run,
    energy: newEnergy,
    attemptsUsed: newAttemptsUsed,
    cluesRevealed: newCluesRevealed,
    totalGuesses: run.totalGuesses + 1,
    committedEnergy: newEnergy > 0 ? clampCommitment(committed, newEnergy) : 0,
    currentGuesses: [
      ...run.currentGuesses,
      { text: validation.clean, correct: false, energyDelta: -committed },
    ],
    history,
    status: runEnded ? 'lost' : 'active',
    endReason,
  };

  let isNewBestScore = false;
  let isNewBestChain = false;
  if (runEnded) {
    const res = finalizeRunStats(save, updatedRun);
    isNewBestScore = res.isNewBestScore;
    isNewBestChain = res.isNewBestChain;
    updatedRun.isNewBestScore = isNewBestScore;
    updatedRun.isNewBestChain = isNewBestChain;
  }

  return {
    run: updatedRun,
    feedback: {
      kind: 'incorrect',
      puzzle,
      submitted: validation.clean,
      energyLost: committed,
      newEnergy,
      clueRevealed: shouldRevealClue,
      newCluesRevealed,
      attemptsRemaining,
      runEnded,
      endReason,
      isNewBestScore,
      isNewBestChain,
    },
  };
}

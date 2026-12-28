import type {
  ActiveRunState,
  AudioSettings,
  DailyCompletionRecord,
  PlayerStats,
  SaveDataV1,
} from '../types';
import { getPuzzleById } from '../data/puzzles';

export const SAVE_SCHEMA_VERSION = 1;
const MAX_ENERGY = 500;
const STARTING_ENERGY = 100;
const MAX_CLUES = 5;
const MAX_ATTEMPTS = 5;

export function createDefaultStats(): PlayerStats {
  return {
    totalRuns: 0,
    totalPuzzlesSolved: 0,
    totalCorrectGuesses: 0,
    totalGuesses: 0,
    totalCluesPurchased: 0,
    endlessBestScore: 0,
    endlessLongestChain: 0,
    perfectBestScore: 0,
    perfectLongestChain: 0,
    perfectCompletions: 0,
    dailyBestScore: 0,
    dailyCompletions: 0,
    dailyCurrentStreak: 0,
    dailyLongestStreak: 0,
    lastDailyCompletedDate: null,
    overallLongestChain: 0,
    overallBestScore: 0,
  };
}

export function createDefaultSettings(): AudioSettings {
  let prefersReduced = false;
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  } catch {
    prefersReduced = false;
  }
  return {
    sfxEnabled: true,
    chimesEnabled: true,
    reducedMotion: prefersReduced,
  };
}

export function createDefaultSaveData(): SaveDataV1 {
  const now = Date.now();
  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    updatedAt: now,
    tutorialCompleted: false,
    walletEnergy: STARTING_ENERGY,
    lastEnergyRegenAt: now,
    adRefillCount: 0,
    settings: createDefaultSettings(),
    stats: createDefaultStats(),
    dailyHistory: {},
    activeRun: null,
    activeDailyRun: null,
  };
}

function finiteNonNegInt(val: unknown, fallback = 0): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.floor(val));
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

function sanitizeActiveRun(raw: unknown): ActiveRunState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const mode = r.mode;
  if (mode !== 'daily' && mode !== 'endless' && mode !== 'perfect') return null;
  if (r.status !== 'active') return null;
  if (typeof r.currentPuzzleId !== 'string' || !getPuzzleById(r.currentPuzzleId)) return null;

  const usedPuzzleIds = Array.isArray(r.usedPuzzleIds)
    ? r.usedPuzzleIds.filter((id): id is string => typeof id === 'string' && Boolean(getPuzzleById(id)))
    : [r.currentPuzzleId];

  const plannedQueue = Array.isArray(r.plannedQueue)
    ? r.plannedQueue.filter((id): id is string => typeof id === 'string' && Boolean(getPuzzleById(id)))
    : undefined;

  const energy = clampInt(r.energy, 1, MAX_ENERGY, 100);
  const currentGuesses = Array.isArray(r.currentGuesses)
    ? r.currentGuesses
        .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
        .map((g) => ({
          text: typeof g.text === 'string' ? g.text.slice(0, 80) : '',
          correct: Boolean(g.correct),
          energyDelta: typeof g.energyDelta === 'number' && Number.isFinite(g.energyDelta) ? Math.floor(g.energyDelta) : 0,
        }))
    : [];

  const history = Array.isArray(r.history)
    ? r.history
        .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
        .map((h) => ({
          puzzleId: typeof h.puzzleId === 'string' ? h.puzzleId : '',
          answer: typeof h.answer === 'string' ? h.answer : '',
          category: (typeof h.category === 'string' ? h.category : 'General Knowledge') as ActiveRunState['history'][number]['category'],
          cluesUsed: clampInt(h.cluesUsed, 1, MAX_CLUES, 1),
          attemptsUsed: clampInt(h.attemptsUsed, 1, MAX_ATTEMPTS, 1),
          energyDelta: typeof h.energyDelta === 'number' && Number.isFinite(h.energyDelta) ? Math.floor(h.energyDelta) : 0,
          scoreEarned: finiteNonNegInt(h.scoreEarned, 0),
          solved: Boolean(h.solved),
          startingLetter: typeof h.startingLetter === 'string' ? h.startingLetter.slice(0, 1).toUpperCase() : '',
          endingLetter: typeof h.endingLetter === 'string' ? h.endingLetter.slice(0, 1).toUpperCase() : '',
        }))
    : [];

  return {
    mode,
    status: 'active',
    dailyDate: typeof r.dailyDate === 'string' ? r.dailyDate : null,
    targetCount: mode === 'daily' ? 5 : mode === 'perfect' ? 10 : null,
    usedPuzzleIds,
    currentPuzzleId: r.currentPuzzleId,
    requiredStartLetter:
      typeof r.requiredStartLetter === 'string' && r.requiredStartLetter.length === 1
        ? r.requiredStartLetter.toUpperCase()
        : null,
    previousAnswer: typeof r.previousAnswer === 'string' ? r.previousAnswer : null,
    puzzleNumber: clampInt(r.puzzleNumber, 1, 9999, 1),
    energy,
    score: finiteNonNegInt(r.score, 0),
    chainLength: finiteNonNegInt(r.chainLength, 0),
    longestChainInRun: finiteNonNegInt(r.longestChainInRun, 0),
    cluesRevealed: clampInt(r.cluesRevealed, 1, MAX_CLUES, 1),
    attemptsUsed: clampInt(r.attemptsUsed, 0, MAX_ATTEMPTS - 1, 0),
    committedEnergy: clampInt(r.committedEnergy, 1, Math.min(30, energy), Math.min(10, energy)),
    currentGuesses,
    history,
    totalGuesses: finiteNonNegInt(r.totalGuesses, 0),
    correctGuesses: finiteNonNegInt(r.correctGuesses, 0),
    cluesPurchased: finiteNonNegInt(r.cluesPurchased, 0),
    endReason: null,
    startedAt: finiteNonNegInt(r.startedAt, Date.now()),
    plannedQueue,
  };
}

function sanitizeDailyHistory(raw: unknown): Record<string, DailyCompletionRecord> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, DailyCompletionRecord> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  // Keep at most the most recent 120 daily entries to stay compact
  const sorted = entries
    .filter(([date]) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 120);

  for (const [date, val] of sorted) {
    if (!val || typeof val !== 'object') continue;
    const v = val as Record<string, unknown>;
    out[date] = {
      date,
      completed: Boolean(v.completed),
      won: Boolean(v.won),
      score: finiteNonNegInt(v.score, 0),
      chainLength: finiteNonNegInt(v.chainLength, 0),
      energyRemaining: clampInt(v.energyRemaining, 0, MAX_ENERGY, 0),
      accuracy: clampInt(v.accuracy, 0, 100, 0),
      puzzlesSolved: finiteNonNegInt(v.puzzlesSolved, 0),
    };
  }
  return out;
}

/**
 * Safely parses and sanitizes a serialized save string.
 * Handles missing, empty, truncated, malformed, or older-schema saves gracefully.
 */
export function deserializeSaveData(rawJson: string | null | undefined): SaveDataV1 {
  const defaults = createDefaultSaveData();
  if (!rawJson || typeof rawJson !== 'string') return defaults;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return defaults;
  }

  if (!parsed || typeof parsed !== 'object') return defaults;
  const data = parsed as Record<string, unknown>;

  const rawSettings = (data.settings && typeof data.settings === 'object' ? data.settings : {}) as Record<string, unknown>;
  const rawStats = (data.stats && typeof data.stats === 'object' ? data.stats : {}) as Record<string, unknown>;

  const stats: PlayerStats = {
    totalRuns: finiteNonNegInt(rawStats.totalRuns, 0),
    totalPuzzlesSolved: finiteNonNegInt(rawStats.totalPuzzlesSolved, 0),
    totalCorrectGuesses: finiteNonNegInt(rawStats.totalCorrectGuesses, 0),
    totalGuesses: finiteNonNegInt(rawStats.totalGuesses, 0),
    totalCluesPurchased: finiteNonNegInt(rawStats.totalCluesPurchased, 0),
    endlessBestScore: finiteNonNegInt(rawStats.endlessBestScore, 0),
    endlessLongestChain: finiteNonNegInt(rawStats.endlessLongestChain, 0),
    perfectBestScore: finiteNonNegInt(rawStats.perfectBestScore, 0),
    perfectLongestChain: finiteNonNegInt(rawStats.perfectLongestChain, 0),
    perfectCompletions: finiteNonNegInt(rawStats.perfectCompletions, 0),
    dailyBestScore: finiteNonNegInt(rawStats.dailyBestScore, 0),
    dailyCompletions: finiteNonNegInt(rawStats.dailyCompletions, 0),
    dailyCurrentStreak: finiteNonNegInt(rawStats.dailyCurrentStreak, 0),
    dailyLongestStreak: finiteNonNegInt(rawStats.dailyLongestStreak, 0),
    lastDailyCompletedDate:
      typeof rawStats.lastDailyCompletedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawStats.lastDailyCompletedDate)
        ? rawStats.lastDailyCompletedDate
        : null,
    overallLongestChain: finiteNonNegInt(rawStats.overallLongestChain, 0),
    overallBestScore: finiteNonNegInt(rawStats.overallBestScore, 0),
  };

  const walletEnergy =
    typeof data.walletEnergy === 'number' && Number.isFinite(data.walletEnergy)
      ? clampInt(data.walletEnergy, 0, MAX_ENERGY, STARTING_ENERGY)
      : defaults.walletEnergy;
  const lastEnergyRegenAt =
    typeof data.lastEnergyRegenAt === 'number' && Number.isFinite(data.lastEnergyRegenAt)
      ? Math.max(0, Math.min(Date.now(), Math.floor(data.lastEnergyRegenAt)))
      : defaults.lastEnergyRegenAt;

  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    updatedAt: finiteNonNegInt(data.updatedAt, Date.now()),
    tutorialCompleted: Boolean(data.tutorialCompleted),
    walletEnergy,
    lastEnergyRegenAt,
    adRefillCount: finiteNonNegInt(data.adRefillCount, 0),
    settings: {
      sfxEnabled: typeof rawSettings.sfxEnabled === 'boolean' ? rawSettings.sfxEnabled : defaults.settings.sfxEnabled,
      chimesEnabled:
        typeof rawSettings.chimesEnabled === 'boolean' ? rawSettings.chimesEnabled : defaults.settings.chimesEnabled,
      reducedMotion:
        typeof rawSettings.reducedMotion === 'boolean' ? rawSettings.reducedMotion : defaults.settings.reducedMotion,
    },
    stats,
    dailyHistory: sanitizeDailyHistory(data.dailyHistory),
    activeRun: sanitizeActiveRun(data.activeRun),
    activeDailyRun: sanitizeActiveRun(data.activeDailyRun),
  };
}

export function serializeSaveData(save: SaveDataV1): string {
  const payload: SaveDataV1 = {
    ...save,
    schemaVersion: SAVE_SCHEMA_VERSION,
    updatedAt: Date.now(),
  };
  return JSON.stringify(payload);
}

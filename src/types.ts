export type Difficulty = 1 | 2 | 3;

export type GameMode = 'daily' | 'endless' | 'perfect';

export type PuzzleCategory =
  | 'Science'
  | 'Technology'
  | 'Geography'
  | 'Animals'
  | 'Food'
  | 'Everyday Objects'
  | 'Sports'
  | 'History'
  | 'Nature'
  | 'Mathematics'
  | 'Space'
  | 'Travel'
  | 'General Knowledge'
  | 'Word Associations'
  | 'Logical Connections';

export interface RawPuzzle {
  id: string;
  answer: string;
  acceptedAnswers: string[];
  clues: [string, string, string, string, string];
  category: PuzzleCategory;
  difficulty: Difficulty;
  explanation: string;
}

export interface Puzzle extends RawPuzzle {
  startingLetter: string;
  endingLetter: string;
}

export interface ChainStepRecord {
  puzzleId: string;
  answer: string;
  category: PuzzleCategory;
  cluesUsed: number;
  attemptsUsed: number;
  energyDelta: number;
  scoreEarned: number;
  solved: boolean;
  startingLetter: string;
  endingLetter: string;
}

export type RunStatus = 'active' | 'won' | 'lost';

export interface ActiveRunState {
  mode: GameMode;
  status: RunStatus;
  /** UTC YYYY-MM-DD for daily runs, null otherwise */
  dailyDate: string | null;
  /** Target puzzle count for bounded modes (5 daily, 10 perfect), null for endless */
  targetCount: number | null;
  /** Pre-selected puzzle sequence for daily/perfect runs, or growing sequence for endless */
  usedPuzzleIds: string[];
  /** Current puzzle ID */
  currentPuzzleId: string;
  /** Required starting letter (null only on puzzle #1) */
  requiredStartLetter: string | null;
  /** Canonical answer of the immediately preceding solved puzzle */
  previousAnswer: string | null;
  /** 1-based index of the current puzzle within the run */
  puzzleNumber: number;
  /** Energy balance (0..999) */
  energy: number;
  /** Score (separate from energy) */
  score: number;
  /** Current unbroken chain length (number of solved puzzles in this run) */
  chainLength: number;
  /** Longest chain achieved in this run */
  longestChainInRun: number;
  /** Number of clues currently revealed for the active puzzle (1..5) */
  cluesRevealed: number;
  /** Guessing attempts used on the active puzzle (0..5) */
  attemptsUsed: number;
  /** Currently selected energy commitment (1..30) */
  committedEnergy: number;
  /** History of guesses submitted on the current puzzle */
  currentGuesses: Array<{ text: string; correct: boolean; energyDelta: number }>;
  /** Completed puzzles in this run */
  history: ChainStepRecord[];
  /** Run-level counters */
  totalGuesses: number;
  correctGuesses: number;
  cluesPurchased: number;
  /** Reason the run ended */
  endReason: 'completed' | 'attempts' | 'energy' | 'wrong_perfect' | null;
  /** Timestamp (ms) run started */
  startedAt: number;
  /** Optional pre-computed deterministic queue for daily runs */
  plannedQueue?: string[];
  /** Whether a new personal best was achieved on this run */
  isNewBestScore?: boolean;
  isNewBestChain?: boolean;
}

export interface DailyCompletionRecord {
  date: string;
  completed: boolean;
  won: boolean;
  score: number;
  chainLength: number;
  energyRemaining: number;
  accuracy: number;
  puzzlesSolved: number;
}

export interface AudioSettings {
  /** User preference for procedural sound effects (never overrides YouTube mute) */
  sfxEnabled: boolean;
  /** User preference for subtle UI chimes (never overrides YouTube mute) */
  chimesEnabled: boolean;
  /** Respect reduced motion (auto-detected initially, user-overridable) */
  reducedMotion: boolean;
}

export interface PlayerStats {
  totalRuns: number;
  totalPuzzlesSolved: number;
  totalCorrectGuesses: number;
  totalGuesses: number;
  totalCluesPurchased: number;
  endlessBestScore: number;
  endlessLongestChain: number;
  perfectBestScore: number;
  perfectLongestChain: number;
  perfectCompletions: number;
  dailyBestScore: number;
  dailyCompletions: number;
  dailyCurrentStreak: number;
  dailyLongestStreak: number;
  lastDailyCompletedDate: string | null;
  overallLongestChain: number;
  overallBestScore: number;
}

export interface SaveDataV1 {
  schemaVersion: 1;
  updatedAt: number;
  tutorialCompleted: boolean;
  /** Persistent shared energy balance carried across all runs (0..500) */
  walletEnergy: number;
  /** UTC epoch ms timestamp of last passive energy recharge tick */
  lastEnergyRegenAt: number;
  /** Non-PII counter for generating readable rewarded-ad reward IDs */
  adRefillCount: number;
  settings: AudioSettings;
  stats: PlayerStats;
  dailyHistory: Record<string, DailyCompletionRecord>;
  /** Interrupted active run (one slot) for seamless save & resume */
  activeRun: ActiveRunState | null;
  /** Separate saved daily status for today if interrupted */
  activeDailyRun: ActiveRunState | null;
}

export interface ChainTierInfo {
  level: 1 | 2 | 3 | 4;
  name: 'Warm-Up' | 'Rising' | 'Sharp' | 'Master';
  scoreBonus: number;
  /** Number of initial clues during which the category pill stays hidden as a challenge */
  hideCategoryUntilClue: number;
}

export type GuessFeedback =
  | {
      kind: 'correct';
      puzzle: Puzzle;
      submitted: string;
      multiplier: number;
      energyMultiplier: number;
      tierBonus: number;
      tierUpTo: ChainTierInfo | null;
      energyCommitted: number;
      energyGained: number;
      scoreEarned: number;
      newEnergy: number;
      newScore: number;
      cappedEnergy: boolean;
      nextStartLetter: string;
      runEnded: boolean;
      runWon: boolean;
      isNewBestScore: boolean;
      isNewBestChain: boolean;
    }
  | {
      kind: 'incorrect';
      puzzle: Puzzle;
      submitted: string;
      energyLost: number;
      newEnergy: number;
      clueRevealed: boolean;
      newCluesRevealed: number;
      attemptsRemaining: number;
      runEnded: boolean;
      endReason: 'attempts' | 'energy' | 'wrong_perfect' | null;
      isNewBestScore: boolean;
      isNewBestChain: boolean;
    }
  | {
      kind: 'close';
      message: string;
    }
  | {
      kind: 'invalid';
      message: string;
    };

export interface PlayablesStatus {
  inPlayablesEnv: boolean;
  sdkAvailable: boolean;
  audioEnabledByHost: boolean;
  language: string;
  storageMode: 'youtube-cloud' | 'standalone-local' | 'memory-only';
}

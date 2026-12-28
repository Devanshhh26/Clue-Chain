import type { Difficulty, Puzzle } from '../types';
import { ALL_PUZZLES, PUZZLES_BY_START_LETTER } from '../data/puzzles';

/**
 * Deterministic 32-bit FNV-1a hash for seeding daily chains from UTC date strings.
 */
export function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Fast, deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Returns UTC date formatted as YYYY-MM-DD.
 */
export function getUtcDateString(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the previous UTC date string (YYYY-MM-DD).
 */
export function getPreviousUtcDateString(utcDateStr: string): string {
  const parts = utcDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return getUtcDateString(dt);
}

/**
 * Deterministic Fisher-Yates shuffle.
 */
export function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function getTargetDifficultiesForStep(stepIndex: number, mode: 'daily' | 'perfect' | 'endless'): Difficulty[] {
  if (mode === 'daily') {
    if (stepIndex === 0) return [1, 2, 3];
    if (stepIndex === 1) return [1, 2, 3];
    if (stepIndex === 2) return [2, 1, 3];
    if (stepIndex === 3) return [2, 3, 1];
    return [3, 2, 1];
  }
  if (mode === 'perfect') {
    if (stepIndex <= 2) return [1, 2, 3];
    if (stepIndex <= 5) return [2, 1, 3];
    if (stepIndex <= 7) return [2, 3, 1];
    return [3, 2, 1];
  }
  // Endless escalates sharply across 4 tiers: Warm-Up (0-2), Rising (3-5), Sharp (6-9), Master (10+)
  if (stepIndex <= 2) return [1, 2, 3];
  if (stepIndex <= 5) return [2, 1, 3];
  if (stepIndex <= 9) return [3, 2, 1];
  return [3, 2, 1];
}

function sortByDifficultyPreference(
  candidates: Puzzle[],
  prefOrder: Difficulty[],
  rng: () => number,
): Puzzle[] {
  const buckets = new Map<Difficulty, Puzzle[]>();
  for (const d of prefOrder) buckets.set(d, []);
  for (const p of candidates) {
    buckets.get(p.difficulty)?.push(p);
  }
  const out: Puzzle[] = [];
  for (const d of prefOrder) {
    out.push(...shuffleWithRng(buckets.get(d) ?? [], rng));
  }
  return out;
}

/**
 * Uses DFS backtracking with lookahead to build a guaranteed unbroken chain
 * of `length` unique puzzles.
 */
export function buildPlannedChain(
  length: number,
  seed: number,
  mode: 'daily' | 'perfect',
  pool: readonly Puzzle[] = ALL_PUZZLES,
): string[] {
  const rng = createSeededRng(seed);
  const byStart = new Map<string, Puzzle[]>();
  for (const p of pool) {
    const list = byStart.get(p.startingLetter);
    if (list) list.push(p);
    else byStart.set(p.startingLetter, [p]);
  }

  const used = new Set<string>();
  const path: string[] = [];

  function dfs(step: number, requiredStart: string | null): boolean {
    if (step === length) return true;
    const rawCandidates = requiredStart
      ? (byStart.get(requiredStart) ?? []).filter((p) => !used.has(p.id))
      : pool.filter((p) => !used.has(p.id));

    if (rawCandidates.length === 0) return false;

    const prefOrder = getTargetDifficultiesForStep(step, mode);
    const ordered = sortByDifficultyPreference(rawCandidates, prefOrder, rng);

    for (const candidate of ordered) {
      // Quick forward check: if more steps remain, ensure the next letter has at least one unused puzzle
      if (step + 1 < length) {
        const nextAvail = (byStart.get(candidate.endingLetter) ?? []).some(
          (np) => np.id !== candidate.id && !used.has(np.id),
        );
        if (!nextAvail) continue;
      }

      used.add(candidate.id);
      path.push(candidate.id);
      if (dfs(step + 1, candidate.endingLetter)) return true;
      path.pop();
      used.delete(candidate.id);
    }

    return false;
  }

  if (dfs(0, null)) {
    return path;
  }

  throw new Error(`Unable to build a ${length}-puzzle chain for mode "${mode}".`);
}

/**
 * Selects the next puzzle for Endless Chain mode.
 * 1. Strictly prefers unused puzzles matching `requiredStartLetter`.
 * 2. Prefers puzzles whose ending letter has plenty of unused outgoing options.
 * 3. Escalates difficulty smoothly as chain length increases.
 * 4. If every puzzle starting with `requiredStartLetter` was exhausted in a
 *    marathon run, gracefully recycles the least-recently-used matching puzzle
 *    so the chain NEVER breaks.
 */
export function selectNextEndlessPuzzle(
  requiredStartLetter: string | null,
  usedPuzzleIds: readonly string[],
  chainLength: number,
  rng: () => number = Math.random,
): Puzzle {
  const usedSet = new Set(usedPuzzleIds);
  const lastId = usedPuzzleIds.length > 0 ? usedPuzzleIds[usedPuzzleIds.length - 1] : null;
  const prefOrder = getTargetDifficultiesForStep(chainLength, 'endless');

  const baseCandidates = requiredStartLetter
    ? [...(PUZZLES_BY_START_LETTER.get(requiredStartLetter.toUpperCase()) ?? [])]
    : [...ALL_PUZZLES];

  const unused = baseCandidates.filter((p) => !usedSet.has(p.id));

  // Helper to score a puzzle by how richly its ending letter opens into UNUSED puzzles
  const countUnusedAfter = (p: Puzzle): number =>
    (PUZZLES_BY_START_LETTER.get(p.endingLetter) ?? []).filter(
      (np) => np.id !== p.id && !usedSet.has(np.id),
    ).length;

  if (unused.length > 0) {
    // Strongly prioritize target difficulty tier while keeping graph connectivity open
    const scored = unused.map((p) => {
      const nextUnusedCount = countUnusedAfter(p);
      const diffRank = prefOrder.indexOf(p.difficulty);
      const diffBonus = diffRank === 0 ? 18 : diffRank === 1 ? 6 : 0;
      const openBonus = (nextUnusedCount > 0 ? 25 : 0) + Math.min(nextUnusedCount, 8) * 1.1;
      return {
        puzzle: p,
        nextUnusedCount,
        score: openBonus + diffBonus + rng() * 1.6,
      };
    });
    scored.sort((a, b) => b.score - a.score);
    const topSlice = Math.max(1, Math.min(scored.length, 3));
    return scored[Math.floor(rng() * topSlice)].puzzle;
  }

  // Fallback 1: recycle a matching puzzle, strongly preferring one that escapes back to UNUSED puzzles
  if (baseCandidates.length > 0) {
    const recyclable = baseCandidates.filter((p) => p.id !== lastId);
    const pool = recyclable.length > 0 ? recyclable : baseCandidates;
    pool.sort((a, b) => {
      const unusedDiff = countUnusedAfter(b) - countUnusedAfter(a);
      if (unusedDiff !== 0) return unusedDiff;
      return usedPuzzleIds.indexOf(a.id) - usedPuzzleIds.indexOf(b.id);
    });
    return pool[0];
  }

  // Fallback 2 (should never happen with our validated DB): pick any unused puzzle
  const anyUnused = ALL_PUZZLES.filter((p) => !usedSet.has(p.id));
  if (anyUnused.length > 0) {
    return anyUnused[Math.floor(rng() * anyUnused.length)];
  }

  return ALL_PUZZLES[Math.floor(rng() * ALL_PUZZLES.length)];
}

/**
 * Generates today's deterministic Daily Chain of 5 puzzles.
 */
export function getDailyPuzzleQueue(utcDateStr: string = getUtcDateString()): string[] {
  const seed = hashString(`ClueChain-Daily-v1-${utcDateStr}`);
  return buildPlannedChain(5, seed, 'daily');
}

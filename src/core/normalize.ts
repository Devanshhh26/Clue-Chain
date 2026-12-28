/**
 * Answer normalization, compound-word spacing/hyphen tolerance, gentle 1-letter
 * typo detection ("Close!"), and alphabetic chain-letter extraction.
 */

const DIACRITICS_RE = /[\u0300-\u036f]/g;
const NON_ALPHANUM_SPACE_RE = /[^a-z0-9\s]/g;
const MULTI_SPACE_RE = /\s+/g;

/**
 * Normalizes a player guess or canonical answer for fair comparison:
 * - Lowercases
 * - Strips diacritics
 * - Converts hyphens/underscores/slashes to spaces
 * - Removes punctuation
 * - Collapses whitespace & trims
 */
export function normalizeAnswer(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .normalize('NFD')
    .replace(DIACRITICS_RE, '')
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/['’`]/g, '')
    .replace(NON_ALPHANUM_SPACE_RE, ' ')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

/**
 * Removes all spaces after normalization so compound/spaced/hyphenated inputs
 * match seamlessly (e.g. "sun dial", "sun-dial", and "sundial" all become "sundial").
 */
export function compactAnswer(normalized: string): string {
  return normalized.replace(/\s+/g, '');
}

/**
 * Removes leading English articles ("the", "a", "an") for fair comparison.
 */
export function stripLeadingArticle(normalized: string): string {
  return normalized.replace(/^(the|a|an)\s+/, '').trim();
}

/**
 * Returns the first uppercase A-Z alphabetic letter of a string.
 */
export function getFirstAlphaLetter(text: string): string {
  const clean = text.normalize('NFD').replace(DIACRITICS_RE, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i].toUpperCase();
    if (ch >= 'A' && ch <= 'Z') {
      return ch;
    }
  }
  return '';
}

/**
 * Returns the last uppercase A-Z alphabetic letter of a string.
 */
export function getLastAlphaLetter(text: string): string {
  const clean = text.normalize('NFD').replace(DIACRITICS_RE, '');
  for (let i = clean.length - 1; i >= 0; i--) {
    const ch = clean[i].toUpperCase();
    if (ch >= 'A' && ch <= 'Z') {
      return ch;
    }
  }
  return '';
}

/**
 * Computes Damerau-Levenshtein distance (insert, delete, substitute, adjacent swap)
 * for detecting single-character typos cleanly.
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

export type MatchResult = 'exact' | 'close' | 'none';

/**
 * Evaluates a submitted guess against the canonical answer and accepted variations:
 * - 'exact': normalized match OR spaceless/hyphenless match (e.g. "sun dial", "sun-dial" === "sundial")
 * - 'close': genuine 1-character typo on an answer of compact length >= 5 (no energy/attempt penalty!)
 * - 'none': incorrect
 */
export function checkGuessMatch(
  guess: string,
  canonicalAnswer: string,
  acceptedAnswers: readonly string[],
): MatchResult {
  const normGuess = normalizeAnswer(guess);
  if (!normGuess) return 'none';

  const guessNoArticle = stripLeadingArticle(normGuess);
  const compactGuess = compactAnswer(normGuess);
  const compactGuessNoArticle = compactAnswer(guessNoArticle);

  const candidates = [canonicalAnswer, ...acceptedAnswers];

  // Pass 1: exact / spacing / hyphen / punctuation / article-insensitive match
  for (const candidate of candidates) {
    const normCand = normalizeAnswer(candidate);
    if (!normCand) continue;
    const candNoArticle = stripLeadingArticle(normCand);
    const compactCand = compactAnswer(normCand);
    const compactCandNoArticle = compactAnswer(candNoArticle);

    if (
      normGuess === normCand ||
      (candNoArticle && guessNoArticle === candNoArticle) ||
      compactGuess === compactCand ||
      (compactCandNoArticle && compactGuessNoArticle === compactCandNoArticle)
    ) {
      return 'exact';
    }
  }

  // Pass 2: gentle 1-typo detection for longer words (length >= 5)
  for (const candidate of candidates) {
    const compactCand = compactAnswer(stripLeadingArticle(normalizeAnswer(candidate)));
    if (compactCand.length >= 5) {
      const dist = damerauLevenshtein(compactGuessNoArticle, compactCand);
      if (dist === 1) {
        return 'close';
      }
    }
  }

  return 'none';
}

/**
 * Convenience boolean wrapper for exact/compound-normalized matches.
 */
export function isGuessCorrect(
  guess: string,
  canonicalAnswer: string,
  acceptedAnswers: readonly string[],
): boolean {
  return checkGuessMatch(guess, canonicalAnswer, acceptedAnswers) === 'exact';
}

/**
 * Validates whether a guess meets the basic input requirement (contains at least
 * one alphanumeric character and isn't absurdly long).
 */
export function validateGuessInput(guess: string): { ok: true; clean: string } | { ok: false; message: string } {
  const trimmed = guess.trim();
  if (!trimmed) {
    return { ok: false, message: 'Type your answer before submitting.' };
  }
  const normalized = normalizeAnswer(trimmed);
  if (!normalized) {
    return { ok: false, message: 'Use letters or numbers in your guess.' };
  }
  if (trimmed.length > 60) {
    return { ok: false, message: 'Keep your guess under 60 characters.' };
  }
  return { ok: true, clean: trimmed };
}

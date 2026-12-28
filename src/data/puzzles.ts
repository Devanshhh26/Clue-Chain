import type { Puzzle, RawPuzzle } from '../types';
import { getFirstAlphaLetter, getLastAlphaLetter } from '../core/normalize';
import { PUZZLES_A } from './puzzles-a';
import { PUZZLES_B } from './puzzles-b';
import { PUZZLES_C } from './puzzles-c';
import { PUZZLES_D } from './puzzles-d';
import { PUZZLES_E } from './puzzles-e';
import { PUZZLES_F } from './puzzles-f';
import { PUZZLES_G } from './puzzles-g';
import { PUZZLES_H } from './puzzles-h';

function hydratePuzzle(raw: RawPuzzle): Puzzle {
  return {
    ...raw,
    startingLetter: getFirstAlphaLetter(raw.answer),
    endingLetter: getLastAlphaLetter(raw.answer),
  };
}

export const ALL_PUZZLES: readonly Puzzle[] = [
  ...PUZZLES_A,
  ...PUZZLES_B,
  ...PUZZLES_C,
  ...PUZZLES_D,
  ...PUZZLES_E,
  ...PUZZLES_F,
  ...PUZZLES_G,
  ...PUZZLES_H,
].map(hydratePuzzle);

export const PUZZLE_BY_ID: ReadonlyMap<string, Puzzle> = new Map(
  ALL_PUZZLES.map((p) => [p.id, p]),
);

export const PUZZLES_BY_START_LETTER: ReadonlyMap<string, readonly Puzzle[]> = (() => {
  const map = new Map<string, Puzzle[]>();
  for (const puzzle of ALL_PUZZLES) {
    const bucket = map.get(puzzle.startingLetter);
    if (bucket) {
      bucket.push(puzzle);
    } else {
      map.set(puzzle.startingLetter, [puzzle]);
    }
  }
  return map;
})();

export function getPuzzleById(id: string): Puzzle | undefined {
  return PUZZLE_BY_ID.get(id);
}

export function getPuzzlesStartingWith(letter: string): readonly Puzzle[] {
  return PUZZLES_BY_START_LETTER.get(letter.toUpperCase()) ?? [];
}

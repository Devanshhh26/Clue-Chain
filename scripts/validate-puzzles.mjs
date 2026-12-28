import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const tmpDir = path.join(rootDir, '.tmp-check');
fs.mkdirSync(tmpDir, { recursive: true });

const bundlePath = path.join(tmpDir, 'puzzles-bundle.mjs');
const rngBundlePath = path.join(tmpDir, 'rng-bundle.mjs');

await build({
  entryPoints: [path.join(rootDir, 'src/data/puzzles.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
});

await build({
  entryPoints: [path.join(rootDir, 'src/core/rng.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: rngBundlePath,
});

await build({
  entryPoints: [path.join(rootDir, 'src/core/normalize.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: path.join(tmpDir, 'normalize-bundle.mjs'),
});

const { ALL_PUZZLES } = await import(pathToFileURL(bundlePath).href);
const { getDailyPuzzleQueue, buildPlannedChain, hashString, getUtcDateString } = await import(
  pathToFileURL(rngBundlePath).href
);
const { normalizeAnswer, getFirstAlphaLetter, getLastAlphaLetter } = await import(
  pathToFileURL(path.join(tmpDir, 'normalize-bundle.mjs')).href
);

const errors = [];
const warnings = [];

console.log(`\nValidating ClueChain puzzle database (${ALL_PUZZLES.length} puzzles)...\n`);

if (ALL_PUZZLES.length < 200) {
  errors.push(`Expected at least 200 puzzles, found ${ALL_PUZZLES.length}.`);
}

const idSet = new Set();
const answerSet = new Set();
const variantToOwner = new Map();
const startCounts = new Map();
const endCounts = new Map();
const categoryCounts = new Map();
const difficultyCounts = new Map();

for (const p of ALL_PUZZLES) {
  // Unique ID
  if (!p.id || typeof p.id !== 'string') {
    errors.push(`Puzzle missing string id: ${JSON.stringify(p.answer)}`);
  } else if (idSet.has(p.id)) {
    errors.push(`Duplicate puzzle ID: ${p.id}`);
  } else {
    idSet.add(p.id);
  }

  // Answer format
  if (!p.answer || typeof p.answer !== 'string' || p.answer !== p.answer.trim()) {
    errors.push(`[${p.id}] Invalid canonical answer formatting: "${p.answer}"`);
  }
  const normAns = normalizeAnswer(p.answer);
  if (!normAns) {
    errors.push(`[${p.id}] Canonical answer normalizes to empty string: "${p.answer}"`);
  }
  if (answerSet.has(normAns)) {
    errors.push(`[${p.id}] Duplicate canonical answer: "${p.answer}"`);
  } else {
    answerSet.add(normAns);
  }

  // Starting / ending letters
  const expectedStart = getFirstAlphaLetter(p.answer);
  const expectedEnd = getLastAlphaLetter(p.answer);
  if (!expectedStart || !expectedEnd) {
    errors.push(`[${p.id}] Could not derive alpha start/end letter for "${p.answer}"`);
  }
  if (p.startingLetter !== expectedStart || p.endingLetter !== expectedEnd) {
    errors.push(`[${p.id}] Mismatched start/end letters for "${p.answer}"`);
  }

  startCounts.set(expectedStart, (startCounts.get(expectedStart) ?? 0) + 1);
  endCounts.set(expectedEnd, (endCounts.get(expectedEnd) ?? 0) + 1);
  categoryCounts.set(p.category, (categoryCounts.get(p.category) ?? 0) + 1);
  difficultyCounts.set(p.difficulty, (difficultyCounts.get(p.difficulty) ?? 0) + 1);

  // Accepted variations check
  if (!Array.isArray(p.acceptedAnswers)) {
    errors.push(`[${p.id}] acceptedAnswers must be an array`);
  } else {
    const localSeen = new Set([normAns]);
    for (const alt of p.acceptedAnswers) {
      const normAlt = normalizeAnswer(alt);
      if (!normAlt) {
        errors.push(`[${p.id}] Empty accepted answer variation: "${alt}"`);
        continue;
      }
      if (localSeen.has(normAlt)) {
        warnings.push(`[${p.id}] Redundant accepted answer variation: "${alt}"`);
      }
      localSeen.add(normAlt);
      if (variantToOwner.has(normAlt) && variantToOwner.get(normAlt) !== p.id) {
        errors.push(`[${p.id}] Accepted answer "${alt}" collides with puzzle ${variantToOwner.get(normAlt)}`);
      } else {
        variantToOwner.set(normAlt, p.id);
      }
    }
    if (variantToOwner.has(normAns) && variantToOwner.get(normAns) !== p.id) {
      errors.push(`[${p.id}] Canonical answer "${p.answer}" collides with variant of ${variantToOwner.get(normAns)}`);
    } else {
      variantToOwner.set(normAns, p.id);
    }
  }

  // Exactly 5 clues
  if (!Array.isArray(p.clues) || p.clues.length !== 5) {
    errors.push(`[${p.id}] Must have exactly 5 clues, found ${p.clues?.length}`);
  } else {
    const seenClues = new Set();
    const answerRegex = new RegExp(`\\b${p.answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    for (let i = 0; i < 5; i++) {
      const clue = p.clues[i];
      if (!clue || typeof clue !== 'string' || clue.trim().length < 2) {
        errors.push(`[${p.id}] Clue ${i + 1} is empty or too short: "${clue}"`);
      }
      const normClue = normalizeAnswer(clue);
      if (seenClues.has(normClue)) {
        errors.push(`[${p.id}] Duplicate clue text in same puzzle: "${clue}"`);
      }
      seenClues.add(normClue);
      if (answerRegex.test(clue)) {
        warnings.push(`[${p.id}] Clue ${i + 1} may reveal the exact answer "${p.answer}": "${clue}"`);
      }
      if (/\b(?:starts?|begins?)\s+with\s+(?:the\s+)?letter\b|\bfirst\s+letter\s+is\b/i.test(clue)) {
        warnings.push(`[${p.id}] Clue ${i + 1} redundantly states starting letter: "${clue}"`);
      }
    }
  }

  // Explanation
  if (!p.explanation || typeof p.explanation !== 'string' || p.explanation.trim().length < 15) {
    errors.push(`[${p.id}] Explanation missing or too short.`);
  }
}

// Check graph connectivity: every ending letter MUST have outgoing starting puzzles
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const missingStarts = alphabet.filter((l) => (startCounts.get(l) ?? 0) === 0);
if (missingStarts.length > 0) {
  warnings.push(`Starting letters with 0 puzzles: ${missingStarts.join(', ')}`);
}

for (const [endLetter, count] of endCounts.entries()) {
  const outDegree = startCounts.get(endLetter) ?? 0;
  if (outDegree === 0) {
    errors.push(`Dead-end letter "${endLetter}": ${count} puzzle(s) end with it, 0 start with it!`);
  } else if (outDegree < 3) {
    warnings.push(`Low out-degree letter "${endLetter}": ${count} end with it, only ${outDegree} start with it.`);
  }
}

// Verify 365 consecutive UTC Daily Chains
const byId = new Map(ALL_PUZZLES.map((p) => [p.id, p]));
const startDate = new Date(Date.UTC(2026, 0, 1));
for (let d = 0; d < 365; d++) {
  const dt = new Date(startDate);
  dt.setUTCDate(startDate.getUTCDate() + d);
  const dateStr = getUtcDateString(dt);
  const q = getDailyPuzzleQueue(dateStr);
  if (q.length !== 5) {
    errors.push(`Daily queue for ${dateStr} has ${q.length} puzzles (expected 5).`);
    continue;
  }
  const uniqueQ = new Set(q);
  if (uniqueQ.size !== 5) {
    errors.push(`Daily queue for ${dateStr} contains duplicate puzzles.`);
  }
  for (let i = 1; i < q.length; i++) {
    const prev = byId.get(q[i - 1]);
    const curr = byId.get(q[i]);
    if (!prev || !curr || prev.endingLetter !== curr.startingLetter) {
      errors.push(`Broken daily chain link on ${dateStr} between ${prev?.answer} and ${curr?.answer}`);
    }
  }
}

// Verify 500 Perfect Chains (length 10, unique, unbroken)
for (let s = 0; s < 500; s++) {
  const seed = hashString(`perfect-validation-seed-${s}`);
  const q = buildPlannedChain(10, seed, 'perfect');
  if (q.length !== 10 || new Set(q).size !== 10) {
    errors.push(`Perfect chain seed ${s} invalid length/uniqueness.`);
    continue;
  }
  for (let i = 1; i < q.length; i++) {
    const prev = byId.get(q[i - 1]);
    const curr = byId.get(q[i]);
    if (!prev || !curr || prev.endingLetter !== curr.startingLetter) {
      errors.push(`Broken perfect chain seed ${s} between ${prev?.answer} and ${curr?.answer}`);
    }
  }
}

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('Category distribution:');
for (const [cat, count] of [...categoryCounts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  - ${cat.padEnd(22)} ${count}`);
}
console.log('\nDifficulty distribution:');
for (const d of [1, 2, 3]) {
  console.log(`  - Difficulty ${d}: ${difficultyCounts.get(d) ?? 0}`);
}

console.log('\nStarting letter coverage:');
console.log(
  '  ' + alphabet.map((l) => `${l}:${startCounts.get(l) ?? 0}`).join('  '),
);

console.log('\nEnding letter outgoing options:');
console.log(
  '  ' +
    [...endCounts.keys()]
      .sort()
      .map((l) => `${l}→${startCounts.get(l) ?? 0}`)
      .join('  '),
);

if (warnings.length > 0) {
  console.log(`\nWarnings (${warnings.length}):`);
  for (const w of warnings) console.log(`  [WARN] ${w}`);
}

if (errors.length > 0) {
  console.error(`\nValidation FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error(`  [ERR] ${e}`);
  process.exit(1);
}

console.log('\nAll validation checks PASSED (365 Daily Chains + 500 Perfect Chains verified)!\n');

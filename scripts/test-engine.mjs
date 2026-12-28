import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const tmpDir = path.join(rootDir, '.tmp-test');
fs.mkdirSync(tmpDir, { recursive: true });

async function bundle(entry, outName) {
  const outPath = path.join(tmpDir, outName);
  await build({
    entryPoints: [path.join(rootDir, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: outPath,
  });
  return import(pathToFileURL(outPath).href);
}

const engine = await bundle('src/core/engine.ts', 'engine.mjs');
const norm = await bundle('src/core/normalize.ts', 'normalize.mjs');
const persist = await bundle('src/core/persistence.ts', 'persistence.mjs');
const rng = await bundle('src/core/rng.ts', 'rng.mjs');
const puzzlesMod = await bundle('src/data/puzzles.ts', 'puzzles.mjs');
const sdkMod = await bundle('src/sdk/playables.ts', 'playables.mjs');
const benchMod = await bundle('src/core/benchmark.ts', 'benchmark.mjs');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

console.log('\nRunning ClueChain engine & SDK adapter tests...\n');

await test('Normalization: case, spaces, punctuation, diacritics, articles, compounds', () => {
  assert.equal(norm.isGuessCorrect('  planets!! ', 'PLANETS', ['planet']), true);
  assert.equal(norm.isGuessCorrect('the  planet', 'PLANETS', ['planet']), true);
  assert.equal(norm.isGuessCorrect('wi-fi', 'WIFI', ['wi-fi', 'wireless']), true);
  assert.equal(norm.isGuessCorrect('X-Rays', 'XRAY', ['x-ray', 'x rays']), true);
  assert.equal(norm.isGuessCorrect('sun dial', 'SUNDIAL', []), true);
  assert.equal(norm.isGuessCorrect('sun-dial', 'SUNDIAL', []), true);
  assert.equal(norm.isGuessCorrect('sun_dial', 'SUNDIAL', []), true);
  assert.equal(norm.isGuessCorrect('rain forest', 'RAINFOREST', []), true);
  assert.equal(norm.isGuessCorrect('water melon', 'WATERMELON', []), true);
  assert.equal(norm.isGuessCorrect('key-board', 'KEYBOARD', []), true);
  assert.equal(norm.isGuessCorrect('WRONG', 'PLANETS', ['planet']), false);
  assert.equal(norm.getFirstAlphaLetter('  Echo!'), 'E');
  assert.equal(norm.getLastAlphaLetter('Planets.'), 'S');
});

await test('Close typo nudge: 1-letter typos return close with zero energy/attempt loss', () => {
  assert.equal(norm.checkGuessMatch('sundiall', 'SUNDIAL', []), 'close');
  assert.equal(norm.checkGuessMatch('sunidal', 'SUNDIAL', []), 'close');
  assert.equal(norm.checkGuessMatch('telescpe', 'TELESCOPE', []), 'close');
  assert.equal(norm.checkGuessMatch('rainforst', 'RAINFOREST', []), 'close');
  assert.equal(norm.checkGuessMatch('robot', 'SUNDIAL', []), 'none');
  // Short words (< 5 letters) must NOT trigger close
  assert.equal(norm.checkGuessMatch('nut', 'NET', []), 'none');

  const save = persist.createDefaultSaveData();
  const sundial = puzzlesMod.ALL_PUZZLES.find((p) => p.answer === 'SUNDIAL');
  assert.ok(sundial);
  let run = { ...engine.startNewRun('perfect'), currentPuzzleId: sundial.id, usedPuzzleIds: [sundial.id] };

  const typoRes = engine.submitGuess(run, 'sundiall', save);
  assert.equal(typoRes.feedback.kind, 'close');
  assert.equal(typoRes.run.energy, run.energy);
  assert.equal(typoRes.run.attemptsUsed, 0);
  assert.equal(typoRes.run.status, 'active'); // Perfect Chain stays alive!

  const compoundRes = engine.submitGuess(run, 'sun dial', save);
  assert.equal(compoundRes.feedback.kind, 'correct');
  assert.equal(compoundRes.feedback.nextStartLetter, 'L');
});

await test('Multiplier table: 1→5x, 2→4x, 3→3x, 4→2x, 5→1x', () => {
  assert.equal(engine.getMultiplierForClues(1), 5);
  assert.equal(engine.getMultiplierForClues(2), 4);
  assert.equal(engine.getMultiplierForClues(3), 3);
  assert.equal(engine.getMultiplierForClues(4), 2);
  assert.equal(engine.getMultiplierForClues(5), 1);
});

await test('Correct guess: reward calculation, separate score, canonical chain letter', () => {
  const save = persist.createDefaultSaveData();
  let run = engine.startNewRun('endless', { startingEnergy: save.walletEnergy });
  // Force a puzzle with an accepted answer having a DIFFERENT last letter than canonical
  const wifiPuzzle = puzzlesMod.ALL_PUZZLES.find((p) => p.answer === 'WIFI');
  assert.ok(wifiPuzzle);
  run = { ...run, currentPuzzleId: wifiPuzzle.id, usedPuzzleIds: [wifiPuzzle.id], committedEnergy: 30, cluesRevealed: 2 };

  // Submit 'wireless' (ends in S, while canonical 'WIFI' ends in I!)
  const { run: after, feedback } = engine.submitGuess(run, 'wireless', save);
  assert.equal(feedback.kind, 'correct');
  assert.equal(feedback.multiplier, 4); // Score multiplier stays 4x
  assert.equal(feedback.energyMultiplier, 0.9); // Tighter anti-hoarding energy rate
  assert.equal(feedback.energyGained, 27); // round(30 * 0.9) = 27
  assert.equal(after.energy, 127);
  assert.equal(save.walletEnergy, 127); // Persisted to shared wallet!
  assert.equal(feedback.scoreEarned, 400); // 100 * 4
  assert.equal(after.score, 400);
  assert.equal(feedback.nextStartLetter, 'I'); // Canonical ending letter!
  const nextRun = engine.advanceToNextPuzzle(after);
  assert.equal(nextRun.requiredStartLetter, 'I');
  assert.equal(engine.getCurrentPuzzle(nextRun).startingLetter, 'I');
});

await test('Energy cap at 500 & anti-hoarding multipliers', () => {
  assert.equal(engine.calculateEnergyWin(30, 1), 36); // 1.2x
  assert.equal(engine.calculateEnergyWin(30, 2), 27); // 0.9x
  assert.equal(engine.calculateEnergyWin(30, 3), 18); // 0.6x
  assert.equal(engine.calculateEnergyWin(30, 4), 11); // 0.35x
  assert.equal(engine.calculateEnergyWin(30, 5), 5);  // 0.15x

  const save = persist.createDefaultSaveData();
  let run = engine.startNewRun('endless', { startingEnergy: 485 });
  const p = engine.getCurrentPuzzle(run);
  run = { ...run, committedEnergy: 30, cluesRevealed: 1 };
  const { run: after, feedback } = engine.submitGuess(run, p.answer, save);
  assert.equal(feedback.kind, 'correct');
  assert.equal(after.energy, 500);
  assert.equal(save.walletEnergy, 500);
  assert.equal(feedback.cappedEnergy, true);
  assert.equal(feedback.energyGained, 15);
});

await test('Passive energy recharge: +5/min up to 100 & countdown math', () => {
  const save = persist.createDefaultSaveData();
  save.walletEnergy = 0;
  save.lastEnergyRegenAt = 1_000_000;

  // After 3 min -> +15 energy, 7 min left to reach 50
  const r1 = engine.applyPassiveEnergyRegen(save, 1_000_000 + 3 * 60_000);
  assert.equal(r1.changed, true);
  assert.equal(r1.added, 15);
  assert.equal(save.walletEnergy, 15);
  assert.equal(r1.msToPlayable, 7 * 60_000);

  // After 30 min -> capped at REGEN_CAP (100), not over
  const r2 = engine.applyPassiveEnergyRegen(save, 1_000_000 + 33 * 60_000);
  assert.equal(save.walletEnergy, 100);
  assert.equal(r2.msToPlayable, 0);

  // Above 100 -> passive regen does not touch wallet
  save.walletEnergy = 240;
  const r3 = engine.applyPassiveEnergyRegen(save, 1_000_000 + 99 * 60_000);
  assert.equal(r3.changed, false);
  assert.equal(save.walletEnergy, 240);
});

await test('Incorrect guess deducts committed energy & auto-reveals next clue', () => {
  const save = persist.createDefaultSaveData();
  let run = engine.startNewRun('endless');
  run = engine.setCommittedEnergy(run, 15);
  const { run: after, feedback } = engine.submitGuess(run, 'DEFINITELYNOTTHERIGHTWORD', save);
  assert.equal(feedback.kind, 'incorrect');
  assert.equal(after.energy, 85);
  assert.equal(after.attemptsUsed, 1);
  assert.equal(after.cluesRevealed, 2);
  assert.equal(feedback.clueRevealed, true);
  assert.equal(feedback.runEnded, false);
});

await test('Five failed attempts end the run', () => {
  const save = persist.createDefaultSaveData();
  let run = engine.startNewRun('endless');
  run = engine.setCommittedEnergy(run, 5);
  for (let i = 0; i < 4; i++) {
    const res = engine.submitGuess(run, `WRONG${i}`, save);
    assert.equal(res.feedback.runEnded, false);
    run = res.run;
  }
  const final = engine.submitGuess(run, 'WRONG5', save);
  assert.equal(final.feedback.runEnded, true);
  assert.equal(final.feedback.endReason, 'attempts');
  assert.equal(final.run.status, 'lost');
  assert.equal(final.run.energy, 75);
});

await test('Insufficient energy ends the run cleanly', () => {
  const save = persist.createDefaultSaveData();
  let run = engine.startNewRun('endless');
  run = { ...run, energy: 20, committedEnergy: 20 };
  const res = engine.submitGuess(run, 'WRONG', save);
  assert.equal(res.feedback.runEnded, true);
  assert.equal(res.feedback.endReason, 'energy');
  assert.equal(res.run.energy, 0);
});

await test('Commitment clamping respects 1..30 and balance', () => {
  assert.equal(engine.clampCommitment(0, 100), 1);
  assert.equal(engine.clampCommitment(50, 100), 30);
  assert.equal(engine.clampCommitment(25, 12), 12);
  assert.equal(engine.clampCommitment(10, 0), 0);
});

await test('Reveal Clue: costs 10, no attempt consumed, blocked at 5 clues or energy <= 10', () => {
  let run = engine.startNewRun('endless');
  const res1 = engine.revealNextClue(run);
  assert.equal(res1.ok, true);
  assert.equal(res1.run.energy, 90);
  assert.equal(res1.run.cluesRevealed, 2);
  assert.equal(res1.run.attemptsUsed, 0);
  assert.equal(res1.newMultiplier, 4);

  // Blocked when energy <= 10
  const lowEnergy = { ...res1.run, energy: 10 };
  assert.equal(engine.canRevealClue(lowEnergy), false);
  assert.equal(engine.revealNextClue(lowEnergy).ok, false);

  // Blocked when all 5 clues revealed
  const allShown = { ...res1.run, cluesRevealed: 5, energy: 100 };
  assert.equal(engine.canRevealClue(allShown), false);
  assert.equal(engine.revealNextClue(allShown).ok, false);
});

await test('Perfect Chain: ends on first wrong guess; wins on 10th correct answer', () => {
  const save1 = persist.createDefaultSaveData();
  const pRun1 = engine.startNewRun('perfect');
  const miss = engine.submitGuess(pRun1, 'NOPE', save1);
  assert.equal(miss.feedback.runEnded, true);
  assert.equal(miss.feedback.endReason, 'wrong_perfect');

  const save2 = persist.createDefaultSaveData();
  let pRun2 = engine.startNewRun('perfect', { seed: 42 });
  for (let i = 0; i < 10; i++) {
    const puzzle = engine.getCurrentPuzzle(pRun2);
    const res = engine.submitGuess(pRun2, puzzle.answer, save2);
    assert.equal(res.feedback.kind, 'correct');
    pRun2 = res.run;
    if (i < 9) {
      assert.equal(res.feedback.runEnded, false);
      pRun2 = engine.advanceToNextPuzzle(pRun2);
    } else {
      assert.equal(res.feedback.runEnded, true);
      assert.equal(res.feedback.runWon, true);
    }
  }
  assert.equal(save2.stats.perfectCompletions, 1);
  assert.equal(pRun2.chainLength, 10);
});

await test('Daily Chain: deterministic UTC seed & streak tracking', () => {
  const q1 = rng.getDailyPuzzleQueue('2026-12-26');
  const q2 = rng.getDailyPuzzleQueue('2026-12-26');
  const q3 = rng.getDailyPuzzleQueue('2026-12-27');
  assert.deepEqual(q1, q2);
  assert.notDeepEqual(q1, q3);

  const save = persist.createDefaultSaveData();
  for (const date of ['2026-12-25', '2026-12-26']) {
    let run = engine.startNewRun('daily', { utcDate: date });
    for (let i = 0; i < 5; i++) {
      const res = engine.submitGuess(run, engine.getCurrentPuzzle(run).answer, save);
      run = i < 4 ? engine.advanceToNextPuzzle(res.run) : res.run;
    }
    assert.equal(run.status, 'won');
  }
  assert.equal(save.stats.dailyCurrentStreak, 2);
  assert.equal(save.stats.dailyLongestStreak, 2);
  assert.equal(save.stats.dailyCompletions, 2);
});

await test('Endless Chain marathon: 120 consecutive linked puzzles with zero breaks', () => {
  const save = persist.createDefaultSaveData();
  let run = engine.startNewRun('endless');
  for (let i = 0; i < 120; i++) {
    const p = engine.getCurrentPuzzle(run);
    if (run.requiredStartLetter) {
      assert.equal(p.startingLetter, run.requiredStartLetter);
    }
    const res = engine.submitGuess(run, p.answer, save);
    assert.equal(res.feedback.kind, 'correct');
    run = engine.advanceToNextPuzzle(res.run);
  }
  assert.equal(run.chainLength, 120);
  const uniqueCount = new Set(run.usedPuzzleIds).size;
  assert.ok(uniqueCount >= 100, `Expected >= 100 unique puzzles in 120-link run, got ${uniqueCount}`);
});

await test('Persistence: handles corrupted/missing/partial saves & round-trips active run', () => {
  const fromEmpty = persist.deserializeSaveData(null);
  assert.equal(fromEmpty.schemaVersion, 1);
  assert.equal(fromEmpty.stats.overallBestScore, 0);

  const fromCorrupt = persist.deserializeSaveData('{not valid json');
  assert.equal(fromCorrupt.schemaVersion, 1);

  const fromNegative = persist.deserializeSaveData(
    JSON.stringify({ stats: { overallBestScore: -999, dailyCurrentStreak: 'bad' }, activeRun: { mode: 'bogus' } }),
  );
  assert.equal(fromNegative.stats.overallBestScore, 0);
  assert.equal(fromNegative.stats.dailyCurrentStreak, 0);
  assert.equal(fromNegative.activeRun, null);

  const valid = persist.createDefaultSaveData();
  valid.activeRun = engine.startNewRun('endless');
  valid.stats.overallBestScore = 1500;
  const restored = persist.deserializeSaveData(persist.serializeSaveData(valid));
  assert.equal(restored.stats.overallBestScore, 1500);
  assert.equal(restored.activeRun?.currentPuzzleId, valid.activeRun.currentPuzzleId);
});

await test('YouTube Playables SDK adapter: lifecycle, loadData-before-saveData, audio, pause/resume, score', async () => {
  const calls = [];
  let audioCb = null;
  let pauseCb = null;
  let resumeCb = null;
  let stored = '';

  globalThis.window = {
    ytgame: {
      IN_PLAYABLES_ENV: true,
      game: {
        firstFrameReady: () => calls.push('firstFrameReady'),
        gameReady: () => calls.push('gameReady'),
        loadData: async () => {
          calls.push('loadData');
          return stored;
        },
        saveData: async (data) => {
          calls.push('saveData');
          stored = data;
        },
      },
      system: {
        isAudioEnabled: () => false,
        onAudioEnabledChange: (cb) => {
          audioCb = cb;
        },
        onPause: (cb) => {
          pauseCb = cb;
        },
        onResume: (cb) => {
          resumeCb = cb;
        },
        getLanguage: async () => 'en-US',
      },
      engagement: {
        sendScore: async (s) => {
          calls.push(`sendScore:${s.value}`);
        },
      },
      ads: {
        requestRewardedAd: async (rewardId) => {
          calls.push(`ad:${rewardId}`);
          if (rewardId === 'fail') throw new Error('no fill');
        },
      },
    },
  };

  const adapter = new sdkMod.PlayablesAdapter();
  assert.equal(adapter.isInPlayablesEnv(), true);
  assert.equal(adapter.getStatus().storageMode, 'youtube-cloud');

  let events = [];
  adapter.bindLifecycle({
    onAudioEnabledChange: (v) => events.push(`audio:${v}`),
    onPause: () => events.push('pause'),
    onResume: () => events.push('resume'),
  });

  // Attempting saveData BEFORE loadGameData MUST be ignored
  await adapter.saveGameData(persist.createDefaultSaveData());
  assert.equal(calls.includes('saveData'), false);

  adapter.notifyFirstFrameReady();
  const loaded = await adapter.loadGameData();
  loaded.stats.overallBestScore = 900;
  await adapter.saveGameData(loaded);
  adapter.notifyGameReady();
  await adapter.sendScore(900);

  assert.equal(adapter.isAudioEnabled(), false);
  audioCb(true);
  pauseCb();
  resumeCb();

  assert.deepEqual(events, ['audio:true', 'pause', 'resume']);
  assert.deepEqual(calls, ['firstFrameReady', 'loadData', 'saveData', 'gameReady', 'sendScore:900']);
  assert.ok(stored.includes('"overallBestScore":900'));

  const adOk = await adapter.requestRewardedAd('energy-refill-50-1');
  assert.equal(adOk.ok, true);
  assert.equal(adOk.simulated, false);
  const adFail = await adapter.requestRewardedAd('fail');
  assert.equal(adFail.ok, false);

  delete globalThis.window;
});

await test('Progressive difficulty: tiers, mystery categories, score bonuses & rising curve', () => {
  assert.equal(engine.getChainTier('endless', 1).name, 'Warm-Up');
  assert.equal(engine.getChainTier('endless', 4).name, 'Rising');
  assert.equal(engine.getChainTier('endless', 4).scoreBonus, 50);
  assert.equal(engine.getChainTier('endless', 7).name, 'Sharp');
  assert.equal(engine.getChainTier('endless', 7).hideCategoryUntilClue, 2);
  assert.equal(engine.getChainTier('endless', 11).name, 'Master');
  assert.equal(engine.getChainTier('endless', 11).scoreBonus, 150);
  assert.equal(engine.getChainTier('endless', 11).hideCategoryUntilClue, 3);

  // Category visibility checks
  const baseRun = engine.startNewRun('endless');
  assert.equal(engine.isCategoryRevealed({ ...baseRun, puzzleNumber: 7, cluesRevealed: 1 }), false);
  assert.equal(engine.isCategoryRevealed({ ...baseRun, puzzleNumber: 7, cluesRevealed: 2 }), true);
  assert.equal(engine.isCategoryRevealed({ ...baseRun, puzzleNumber: 11, cluesRevealed: 2 }), false);
  assert.equal(engine.isCategoryRevealed({ ...baseRun, puzzleNumber: 11, cluesRevealed: 3 }), true);

  // Verify difficulty rises cleanly over a 10-link Perfect Chain
  const pRun = engine.startNewRun('perfect', { seed: 123 });
  const diffs = pRun.plannedQueue.map((id) => puzzlesMod.getPuzzleById(id).difficulty);
  const earlyAvg = (diffs[0] + diffs[1] + diffs[2]) / 3;
  const lateAvg = (diffs[7] + diffs[8] + diffs[9]) / 3;
  assert.ok(lateAvg > earlyAvg, `Expected late difficulty (${lateAvg}) > early (${earlyAvg})`);

  // Verify tier-up feedback and tier bonus awarded on Endless link 3 -> 4
  const save = persist.createDefaultSaveData();
  const tier3Run = { ...baseRun, puzzleNumber: 3, cluesRevealed: 1 };
  const p3 = engine.getCurrentPuzzle(tier3Run);
  const up = engine.submitGuess(tier3Run, p3.answer, save);
  assert.equal(up.feedback.kind, 'correct');
  assert.equal(up.feedback.tierUpTo?.name, 'Rising');
  assert.equal(up.feedback.tierBonus, 0);

  const tier4Run = { ...engine.advanceToNextPuzzle(up.run), cluesRevealed: 1 };
  const p4 = engine.getCurrentPuzzle(tier4Run);
  const r4 = engine.submitGuess(tier4Run, p4.answer, save);
  assert.equal(r4.feedback.tierBonus, 50);
  assert.equal(r4.feedback.scoreEarned, 550); // 100*5 + 50 tier bonus
});

await test('Endless benchmark curve: monotonic, bounded, score-aware & valid SVG', () => {
  const s0 = benchMod.estimateEndlessStanding(0, 0);
  const s6 = benchMod.estimateEndlessStanding(6, 2000);
  const s10Low = benchMod.estimateEndlessStanding(10, 1500);
  const s10High = benchMod.estimateEndlessStanding(10, 5000);
  const s40 = benchMod.estimateEndlessStanding(40, 20000);

  assert.equal(s0.topPercent, 99);
  assert.ok(s6.topPercent > s10Low.topPercent);
  assert.ok(s10Low.topPercent > s10High.topPercent); // Higher efficiency ranks higher
  assert.ok(s10Low.topPercent >= 22 && s10Low.topPercent <= 34); // ~Top 28–31% around 10 links
  assert.ok(s40.topPercent <= 0.5 && s40.topPercent >= 0.1);
  assert.ok(s0.curveX < s6.curveX && s6.curveX < s10High.curveX && s10High.curveX < s40.curveX);

  const svg = benchMod.renderStandingCurveSvg(s10High);
  assert.ok(svg.includes('<svg') && svg.includes('YOU') && svg.includes(s10High.topLabel));
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\nAll ${passed} automated test suites PASSED!\n`);

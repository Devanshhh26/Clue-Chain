# ClueChain — Verification & SDK Integration Test Report

**Date:** 2026-12-26  
**Build Version:** 1.0.0  
**Target Platform:** YouTube Playables (HTML5)

---

## 1. Automated Puzzle Database Validation (`npm run validate:puzzles`)

**Result: PASS (0 errors, 0 warnings)**

| Check | Result |
|---|---|
| Total original puzzles | **251** (requirement: ≥ 200) |
| Unique puzzle IDs & canonical answers | **PASS** |
| Exactly 5 distinct non-empty clues per puzzle | **PASS** |
| No clue leaks its canonical answer verbatim | **PASS** |
| Accepted answer variation uniqueness (zero collisions) | **PASS** |
| Starting/ending letters match canonical answer | **PASS** |
| Full A–Z starting letter coverage | **PASS** (all 26 letters represented) |
| Ending letter graph connectivity (no dead ends) | **PASS** (minimum out-degree: 3, `X→3`) |
| 365 consecutive UTC Daily Chains (length 5, unique, unbroken) | **PASS** |
| 500 random Perfect Chains (length 10, unique, unbroken) | **PASS** |

*Category balance (15 categories):* Everyday Objects (25), Animals (24), Science (21), Nature (19), Geography (18), Food (18), Space (18), Travel (18), Mathematics (17), History (15), Technology (14), Sports (13), General Knowledge (11), Word Associations (11), Logical Connections (9).

*Difficulty distribution:* Level 1: 183 | Level 2: 56 | Level 3: 12.

---

## 2. Automated Engine, Persistence & SDK Adapter Tests (`npm run test:engine`)

**Result: PASS (14/14 test suites)**

- Case-insensitive, whitespace, punctuation, diacritic, and leading-article answer normalization.
- Clue multiplier curve (`1→5x`, `2→4x`, `3→3x`, `4→2x`, `5→1x`).
- Separate energy and score accounting (`100 × multiplier`), plus canonical ending-letter chain handoff even when an accepted alternative answer has a different ending letter (`WIFI` via `wireless` → next letter `I`).
- Energy balance cap at `999`.
- Incorrect guess deduction and automatic next-clue unlock.
- Five failed attempts end-of-run condition.
- Insufficient energy (0 balance) end-of-run condition.
- Energy commitment clamping (`1..30`, limited by available balance).
- Optional **Reveal Clue** (`-10` energy, zero attempt cost, disabled at 5 clues or when energy ≤ 10 so players cannot soft-lock).
- Perfect Chain single-mistake loss & 10-link win detection.
- Deterministic Daily Chain UTC seeding & consecutive-day streak tracking.
- Endless Chain 120-link marathon stress test (zero chain breaks, escape-aware ranking prevents premature repetition).
- Corrupted, missing, negative, and partial save-data deserialization + full active-run save/resume round-trip.
- YouTube Playables SDK adapter mock verification:
  - `IN_PLAYABLES_ENV` environment detection and `youtube-cloud` storage selection.
  - `saveData()` strictly blocked until `loadData()` completes.
  - Exact lifecycle order: `firstFrameReady` → `loadData` → `saveData` → `gameReady` → `sendScore`.
  - `isAudioEnabled()`, `onAudioEnabledChange()`, `onPause()`, `onResume()` callbacks verified.

---

## 3. Production Build & Bundle Compliance (`npm run package`)

**Result: PASS**

| File | Uncompressed Size | Limit |
|---|---:|---|
| `index.html` | 2.6 KiB | < 512 KiB |
| `assets/index-BpbzfcgV.css` | 28.4 KiB | < 512 KiB |
| `assets/cluechain-BXYMzaXX.js` | 151.4 KiB | < 512 KiB |
| **Total `dist/`** | **182.4 KiB** | **< 5,120 KiB** |
| **`cluechain-youtube-playables.zip`** | **53.5 KiB** | `index.html` at root |

- TypeScript strict check (`tsc --noEmit`): **0 errors**.
- Relative asset paths only (`base: './'`).
- Zero unauthorized external URLs (only official `https://www.youtube.com/game_api/v1` SDK script).

---

## 4. Live Browser Visual & Functional QA

Tested against the live production build (`dist/` served via Vite preview at `http://127.0.0.1:4173/`) at both desktop (`1280×800`) and mobile portrait (`390×844`):

| Scenario | Initial Run | Final Run |
|---|---|---|
| Desktop Home, logo, modes, streak, stats, splash removal | PASS | PASS |
| Browser console errors | 0 | **0** |
| 4-step Interactive Tutorial (quiz, slider, clue reveal, chain) | PASS | PASS |
| Desktop Gameplay initial state & zero horizontal overflow | PASS | PASS |
| Commitment presets/slider & `Clue (-10)` multiplier drop | PASS | PASS |
| Empty input validation & wrong guess (`ZZZZZ`, `-20`, auto-clue) | PASS | PASS |
| **Pause modal visibility** (`body.is-paused` CSS freeze fix) | **FAIL** (frozen at `opacity: 0`) | **PASS** |
| **Pause → Settings → Done modal stacking order** | **FAIL** (covered by Pause) | **PASS** |
| Case-insensitive correct answer (`rainforest`) & celebration overlay (`T → T`) | Not yet reached | **PASS** |
| Next puzzle transition (`Puzzle 2 / 5`, `RAINFOREST → STARTS WITH T`) | Not yet reached | **PASS** |
| Reload & Resume Daily Chain persistence banner | PASS | PASS |
| Mobile portrait Home (`390×844`, zero horizontal overflow) | PASS | PASS |
| Mobile portrait Gameplay (`390×844`, zero overflow & fits cleanly) | PASS (40px vertical scroll) | **PASS (exact fit, no scroll)** |

### Bugs Found & Fixed During QA
1. **Pause overlay invisible under `body.is-paused`**: Global `animation-play-state: paused !important` froze `.overlay`'s `fade-in` and `.modal-card`'s `pop-in` at `opacity: 0`. Fixed in `src/ui/styles.css` by forcing `animation: none !important; opacity: 1 !important; transform: none !important;` on `.overlay` and `.overlay .modal-card` when `body.is-paused` is active.
2. **Settings opened from Pause rendered behind Pause overlay**: Fixed in `src/ui/app.ts` by rendering the active modal instead of stacking the Pause overlay after it (closing Settings returns cleanly to the Pause overlay; host YouTube pauses remain strictly non-dismissible).
3. **Tightened mobile portrait spacing (`≤ 440px`)**: Reduced redundant vertical padding/gaps so the entire Gameplay screen including all 5 clue cards, slider, presets, buttons, and helper text fits inside `390×844` without scrolling.

---

## 5. Outstanding Certification Requirements (Manual Portal Step)

Because this environment does not have access to Google's private Playables Developer Portal, the following final steps remain to be completed when uploading:

1. Upload `cluechain-youtube-playables.zip` (or point to an HTTPS staging host of `dist/`) in the **official YouTube Playables SDK Test Suite** and confirm all **MUST** checks show green.
2. Verify live YouTube app host mute, host pause/resume, and cloud save persistence across sessions inside the YouTube Playables Test Suite sandbox.
3. Supply Playables portal listing metadata (icon, cover artwork, screenshots, description, content rating questionnaire).

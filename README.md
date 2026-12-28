# ClueChain

**Connect the clues. Trust your instincts. Keep the chain alive.**

ClueChain is an original, minimalist single-player word deduction and strategy puzzle game built specifically for **YouTube Playables** using HTML5, CSS3, TypeScript, and Vite — with zero runtime dependencies, zero external fonts, zero ads, and all 251 original puzzles bundled locally.

## Features

- **Three Game Modes**:
  - **Daily Chain**: 5 linked puzzles per UTC day, deterministic worldwide seed, completion tracking, and daily streaks.
  - **Endless Chain**: Play indefinitely with escalating difficulty, graph-aware puzzle selection to avoid repeats, and personal best tracking.
  - **Perfect Chain**: 10 connected puzzles where any single incorrect guess ends the run.
- **Confidence-Based Energy System**: Start with 100 energy (capped at 999), commit 1–30 energy per guess, multiply rewards by how early you solve (`5x` on Clue 1 down to `1x` on Clue 5).
- **Optional Clue Reveal**: Spend 10 energy to unlock the next clue without consuming a guessing attempt.
- **Score & Stats**: Score is tracked separately from energy (`100 × multiplier`), along with chain lengths, accuracy, daily streaks, and mode bests.
- **Interactive 4-Step Tutorial**: Concise, skippable walkthrough teaching clues, energy commitments, multiplier trade-offs, and chain linking.
- **Original Procedural Web Audio**: Tiny synthesized SFX and chimes (zero external audio files) that strictly respect YouTube Playables host mute state.
- **Full YouTube Playables SDK Integration**: Dedicated adapter (`src/sdk/playables.ts`) supporting lifecycle signals, cloud save/load, host audio state, pause/resume, engagement scores, and safe standalone development fallback.

## Project Structure

```text
ClueChain/
├── index.html                  # Loads https://www.youtube.com/game_api/v1 before game code
├── package.json                # Build, test, validation, and packaging scripts
├── tsconfig.json               # Strict TypeScript config
├── vite.config.ts              # Relative base ('./') production build config
├── src/
│   ├── main.ts                 # App bootstrap + firstFrameReady() signal
│   ├── types.ts                # Core TypeScript types
│   ├── data/
│   │   ├── puzzles-a.ts        # Original puzzles (A–F)
│   │   ├── puzzles-b.ts        # Original puzzles (G–M)
│   │   ├── puzzles-c.ts        # Original puzzles (N–S)
│   │   ├── puzzles-d.ts        # Original puzzles (T–Z + bridge puzzles)
│   │   └── puzzles.ts          # Hydrated index & lookup maps (251 puzzles)
│   ├── core/
│   │   ├── normalize.ts        # Case/whitespace/punctuation normalization & chain letters
│   │   ├── rng.ts              # Seeded PRNG, UTC Daily Chain, DFS chain builder
│   │   ├── engine.ts           # Pure game state machine & scoring rules
│   │   └── persistence.ts      # Schema-versioned save serialization & sanitization
│   ├── sdk/
│   │   └── playables.ts        # YouTube Playables SDK adapter
│   ├── audio/
│   │   └── sfx.ts              # Procedural Web Audio synthesizer
│   └── ui/
│       ├── icons.ts            # Original inline SVG logo & iconography
│       ├── styles.css          # Responsive design system (portrait & desktop)
│       └── app.ts              # SPA UI controller, overlays, tutorial, animations
├── scripts/
│   ├── validate-puzzles.mjs    # Validates all 251 puzzles + 365 daily + 500 perfect chains
│   ├── test-engine.mjs         # Automated engine, persistence & SDK mock tests
│   └── package-zip.mjs         # Bundle auditor & ZIP packager for YouTube Playables
├── dist/                       # Production build (index.html at root)
└── cluechain-youtube-playables.zip
```

## Quick Start

### Prerequisites
- Node.js 18+ (tested with Node 22)
- Python 3 (only needed for `npm run package` ZIP creation)

### Commands

```bash
# Install dev dependencies
npm install

# Run local development server (standalone mode uses localStorage fallback)
npm run dev

# Validate all 251 puzzles, chain graph connectivity, 365 Daily Chains & 500 Perfect Chains
npm run validate:puzzles

# Run automated gameplay engine, persistence & Playables SDK adapter tests
npm run test:engine

# Typecheck and create production build in dist/
npm run build

# Preview production build locally
npm run preview

# Build, audit bundle compliance, and generate cluechain-youtube-playables.zip
npm run package
```

## Testing Against the Official YouTube Playables SDK Test Suite

1. Run `npm run build` and serve `dist/` locally (e.g. `npm run preview` or `npx serve dist`), or host `dist/` on an HTTPS staging URL.
2. Open the official YouTube Playables SDK Test Suite from the developer portal and load your game URL.
3. Verify:
   - `firstFrameReady()` and `gameReady()` fire cleanly before user interaction.
   - `loadData()` completes before any `saveData()` call.
   - Toggling mute in the Test Suite immediately silences all audio and prevents local toggles from overriding YouTube's mute.
   - Triggering **Pause** immediately freezes animations, audio, timers, and input and auto-saves; **Resume** restores play cleanly.
   - `sendScore()` reports integer high scores.

## Deliverables

- Complete source code (`src/`)
- Validated 251-puzzle database (`src/data/`)
- Production build (`dist/` with `index.html` at root)
- Submission archive (`cluechain-youtube-playables.zip`)
- Compliance checklist (`COMPLIANCE_CHECKLIST.md`)
- Verification report (`TEST_REPORT.md`)

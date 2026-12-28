# YouTube Playables Compliance Checklist — ClueChain

This checklist tracks ClueChain against the official YouTube Playables technical and certification requirements.

## SDK Loading & Initialization

- [x] Official SDK script loaded in `<head>` via `<script src="https://www.youtube.com/game_api/v1"></script>` **before** any game code (`index.html`).
- [x] Environment detected strictly via `ytgame.IN_PLAYABLES_ENV` inside `src/sdk/playables.ts`.
- [x] `ytgame.game.firstFrameReady()` called immediately after the initial frame renders (`src/main.ts`).
- [x] `ytgame.game.gameReady()` called once save data is loaded and the Home screen is interactive (`src/ui/app.ts`).
- [x] All SDK calls wrapped in defensive checks and `try/catch` so standalone mode or transient SDK failures never crash the game.

## Cloud Saves & Persistence

- [x] `ytgame.game.loadData()` is awaited **before** any `ytgame.game.saveData()` call is allowed (enforced by `dataLoaded` guard in `PlayablesAdapter`).
- [x] Save data serialized as valid UTF-16 JSON well below the 3 MiB limit (typically < 15 KiB) with `schemaVersion: 1`.
- [x] Concurrent save calls serialized via promise chain to prevent out-of-order overwrites.
- [x] Auto-saves on run start, clue purchase, guess submission, puzzle transition, run completion, tutorial completion, settings changes, and `onPause()`.
- [x] Corrupted, empty, truncated, or negative/invalid values sanitized cleanly in `src/core/persistence.ts`.
- [x] `localStorage` used **strictly** as a standalone fallback when `!ytgame.IN_PLAYABLES_ENV`.

## Audio Handling

- [x] Reads host audio state with `ytgame.system.isAudioEnabled()`.
- [x] Subscribes to live mute changes with `ytgame.system.onAudioEnabledChange()`.
- [x] When YouTube mute is active, **all** Web Audio output stops immediately and local in-game toggles are disabled and cannot override host mute.
- [x] No overall/master mute button displayed in-game (granular SFX/Chimes toggles only, clearly labeled when muted by YouTube).
- [x] All audio is procedural Web Audio API (no copyrighted or external audio assets).

## Pause & Resume Lifecycle

- [x] Registers `ytgame.system.onPause()` and `ytgame.system.onResume()`.
- [x] On `onPause()`: immediately freezes CSS animations (`body.is-paused`), suspends `AudioContext`, cancels `requestAnimationFrame`/timeout callbacks, disables gameplay inputs, auto-saves progress, and shows a non-dismissible pause overlay.
- [x] Only resumes after `ytgame.system.onResume()` fires.
- [x] Does **not** rely on browser `visibilitychange`, `document.visibilityState`, `window.blur`, or `window.focus` for game pause control.

## Engagement & Localization

- [x] `ytgame.engagement.sendScore({ value })` submits positive integer scores inside `IN_PLAYABLES_ENV`.
- [x] Reads locale safely via `ytgame.system.getLanguage()` with `'en'` fallback.

## Bundle, Paths & Performance

- [x] `index.html` located at the root of both `dist/` and `cluechain-youtube-playables.zip`.
- [x] Relative asset paths only (`base: './'` in `vite.config.ts`). Zero root-relative `/assets/...` references.
- [x] Initial and total bundle size: **181.9 KiB uncompressed / ~54 KiB gzipped** (far below the 5 MB target and 15 MiB recommended limit).
- [x] Every individual file is well below 512 KiB (largest file is ~151 KiB JS uncompressed).
- [x] Zero third-party fonts, CDN assets, analytics, tracking scripts, or unauthorized external network calls.
- [x] Audited automatically by `scripts/package-zip.mjs`.

## Content & Monetization Safety

- [x] **Zero third-party ads**, in-app purchases, real money, cash rewards, gambling mechanics, or cryptocurrency.
- [x] Optional opt-in rewarded ad refill uses **only** the official YouTube Playables SDK (`ytgame.ads.requestRewardedAd(rewardId)`) with non-PII reward IDs and graceful `try/catch` fallbacks when no ad fills.
- [x] Energy points are explicitly fictional, non-transferable in-game resources (shared wallet capped at 500, passive recharge +5/min up to 100).
- [x] No account creation, login screens, or personal information collection.
- [x] No external promotional links.
- [x] 100% original branding, SVG iconography, visual design, and 251-puzzle database.

## Pending Manual Portal Steps

- [ ] Upload `cluechain-youtube-playables.zip` (or host `dist/`) inside the **Google YouTube Playables Developer Portal** and run the official hosted **YouTube Playables SDK Test Suite** (cannot be executed inside an offline local environment).
- [ ] Prepare store listing screenshots, promotional icon/banner assets, and age-rating questionnaire in the Playables Developer Portal.
- [ ] Perform physical-device spot checks on iOS Safari and Android Chrome inside the YouTube app sandbox once uploaded to Playables staging.

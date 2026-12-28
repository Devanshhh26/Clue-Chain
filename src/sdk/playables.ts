import type { PlayablesStatus, SaveDataV1 } from '../types';
import { deserializeSaveData, serializeSaveData } from '../core/persistence';

/**
 * Minimal ambient declaration for the official YouTube Playables SDK (`ytgame`).
 * Loaded globally via <script src="https://www.youtube.com/game_api/v1"></script>.
 */
interface YtGameSdk {
  IN_PLAYABLES_ENV?: boolean;
  game?: {
    firstFrameReady?: () => void;
    gameReady?: () => void;
    loadData?: () => Promise<string>;
    saveData?: (data: string) => Promise<void>;
  };
  system?: {
    isAudioEnabled?: () => boolean;
    onAudioEnabledChange?: (cb: (isAudioEnabled: boolean) => void) => () => void | void;
    onPause?: (cb: () => void) => () => void | void;
    onResume?: (cb: () => void) => () => void | void;
    getLanguage?: () => Promise<string>;
  };
  engagement?: {
    sendScore?: (score: { value: number }) => Promise<void>;
  };
  ads?: {
    requestRewardedAd?: (rewardId: string) => Promise<void>;
    requestInterstitialAd?: () => Promise<void>;
  };
}

declare global {
  interface Window {
    ytgame?: YtGameSdk;
  }
}

const STANDALONE_STORAGE_KEY = 'cluechain_standalone_save_v1';
const MAX_SAVE_BYTES = 2_800_000; // safely below YouTube's 3 MiB UTF-16 limit

export interface PlayablesCallbacks {
  onAudioEnabledChange: (enabled: boolean) => void;
  onPause: () => void;
  onResume: () => void;
}

/**
 * Dedicated adapter isolating all YouTube Playables SDK interactions.
 * - Strictly checks `ytgame.IN_PLAYABLES_ENV` before invoking cloud/engagement APIs.
 * - Guarantees `loadData()` completes before any `saveData()` call is sent.
 * - Serializes concurrent saves cleanly to avoid out-of-order overwrites.
 * - Falls back to localStorage ONLY in standalone development outside Playables.
 */
export class PlayablesAdapter {
  private readonly sdk: YtGameSdk | undefined;
  private readonly inPlayablesEnv: boolean;
  private audioEnabled = true;
  private language = 'en';
  private firstFrameSent = false;
  private gameReadySent = false;
  private dataLoaded = false;
  private saveChain: Promise<void> = Promise.resolve();
  private lastScoreSent = -1;

  constructor() {
    this.sdk = typeof window !== 'undefined' ? window.ytgame : undefined;
    this.inPlayablesEnv = Boolean(this.sdk && this.sdk.IN_PLAYABLES_ENV);
  }

  public getStatus(): PlayablesStatus {
    let storageMode: PlayablesStatus['storageMode'] = 'memory-only';
    if (this.inPlayablesEnv) {
      storageMode = 'youtube-cloud';
    } else if (this.canUseStandaloneLocalStorage()) {
      storageMode = 'standalone-local';
    }
    return {
      inPlayablesEnv: this.inPlayablesEnv,
      sdkAvailable: Boolean(this.sdk),
      audioEnabledByHost: this.audioEnabled,
      language: this.language,
      storageMode,
    };
  }

  public isInPlayablesEnv(): boolean {
    return this.inPlayablesEnv;
  }

  public isAudioEnabled(): boolean {
    if (this.inPlayablesEnv && typeof this.sdk?.system?.isAudioEnabled === 'function') {
      try {
        this.audioEnabled = Boolean(this.sdk.system.isAudioEnabled());
      } catch {
        // Keep last known value if host call fails
      }
    }
    return this.audioEnabled;
  }

  public notifyFirstFrameReady(): void {
    if (this.firstFrameSent) return;
    this.firstFrameSent = true;
    if (this.inPlayablesEnv && typeof this.sdk?.game?.firstFrameReady === 'function') {
      try {
        this.sdk.game.firstFrameReady();
      } catch {
        // Never crash game boot on SDK failure
      }
    }
  }

  public notifyGameReady(): void {
    if (this.gameReadySent) return;
    this.gameReadySent = true;
    if (this.inPlayablesEnv && typeof this.sdk?.game?.gameReady === 'function') {
      try {
        this.sdk.game.gameReady();
      } catch {
        // Never crash game boot on SDK failure
      }
    }
  }

  public bindLifecycle(callbacks: PlayablesCallbacks): void {
    if (!this.inPlayablesEnv || !this.sdk?.system) {
      return;
    }

    try {
      if (typeof this.sdk.system.isAudioEnabled === 'function') {
        this.audioEnabled = Boolean(this.sdk.system.isAudioEnabled());
      }
    } catch {
      this.audioEnabled = true;
    }

    try {
      if (typeof this.sdk.system.onAudioEnabledChange === 'function') {
        this.sdk.system.onAudioEnabledChange((enabled: boolean) => {
          this.audioEnabled = Boolean(enabled);
          callbacks.onAudioEnabledChange(this.audioEnabled);
        });
      }
    } catch {
      // Ignore listener registration errors
    }

    try {
      if (typeof this.sdk.system.onPause === 'function') {
        this.sdk.system.onPause(() => {
          callbacks.onPause();
        });
      }
    } catch {
      // Ignore listener registration errors
    }

    try {
      if (typeof this.sdk.system.onResume === 'function') {
        this.sdk.system.onResume(() => {
          callbacks.onResume();
        });
      }
    } catch {
      // Ignore listener registration errors
    }

    try {
      if (typeof this.sdk.system.getLanguage === 'function') {
        this.sdk.system
          .getLanguage()
          .then((lang) => {
            if (typeof lang === 'string' && lang.trim()) {
              this.language = lang.trim();
            }
          })
          .catch(() => {
            // Keep default 'en'
          });
      }
    } catch {
      // Keep default 'en'
    }
  }

  public async loadGameData(): Promise<SaveDataV1> {
    let raw: string | null = null;

    if (this.inPlayablesEnv && typeof this.sdk?.game?.loadData === 'function') {
      try {
        const result = await this.sdk.game.loadData();
        raw = typeof result === 'string' ? result : null;
      } catch {
        raw = null;
      }
    } else if (!this.inPlayablesEnv && this.canUseStandaloneLocalStorage()) {
      try {
        raw = window.localStorage.getItem(STANDALONE_STORAGE_KEY);
      } catch {
        raw = null;
      }
    }

    this.dataLoaded = true;
    return deserializeSaveData(raw);
  }

  public saveGameData(save: SaveDataV1): Promise<void> {
    // Official Playables rule: never save before loadData completes
    if (!this.dataLoaded) {
      return Promise.resolve();
    }

    let payload = serializeSaveData(save);
    // Estimate UTF-16 byte size safely
    const byteSize = payload.length * 2;
    if (byteSize > MAX_SAVE_BYTES) {
      // Trim daily history gracefully if ever oversized
      const trimmed: SaveDataV1 = {
        ...save,
        dailyHistory: {},
      };
      payload = serializeSaveData(trimmed);
    }

    this.saveChain = this.saveChain
      .then(async () => {
        if (this.inPlayablesEnv && typeof this.sdk?.game?.saveData === 'function') {
          try {
            await this.sdk.game.saveData(payload);
          } catch {
            // Non-fatal; keep running cleanly
          }
        } else if (!this.inPlayablesEnv && this.canUseStandaloneLocalStorage()) {
          try {
            window.localStorage.setItem(STANDALONE_STORAGE_KEY, payload);
          } catch {
            // Storage quota / privacy mode fallback
          }
        }
      })
      .catch(() => {
        // Keep queue alive after unexpected errors
      });

    return this.saveChain;
  }

  public async sendScore(score: number): Promise<void> {
    const cleanScore = Math.max(0, Math.floor(score));
    if (!Number.isFinite(cleanScore) || cleanScore <= 0) return;
    if (cleanScore === this.lastScoreSent) return;

    if (this.inPlayablesEnv && typeof this.sdk?.engagement?.sendScore === 'function') {
      try {
        this.lastScoreSent = cleanScore;
        await this.sdk.engagement.sendScore({ value: cleanScore });
      } catch {
        // Non-fatal engagement reporting error
      }
    }
  }

  /**
   * Requests an opt-in YouTube Playables rewarded ad via official `ytgame.ads.requestRewardedAd`.
   * Never uses third-party ad networks. Always wraps failures gracefully.
   * Outside Playables (standalone local dev), returns a clearly flagged simulated grant.
   */
  public async requestRewardedAd(
    rewardId: string,
  ): Promise<{ ok: true; simulated: boolean } | { ok: false; message: string }> {
    if (this.inPlayablesEnv) {
      if (typeof this.sdk?.ads?.requestRewardedAd !== 'function') {
        return {
          ok: false,
          message: 'Rewarded ads are not available right now. Your energy is recharging automatically!',
        };
      }
      try {
        await this.sdk.ads.requestRewardedAd(rewardId);
        return { ok: true, simulated: false };
      } catch {
        return {
          ok: false,
          message: 'Ad could not be completed. Please try again in a moment or wait for recharge.',
        };
      }
    }

    // Standalone local development fallback only (never active inside YouTube Playables)
    return { ok: true, simulated: true };
  }

  private canUseStandaloneLocalStorage(): boolean {
    try {
      return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
    } catch {
      return false;
    }
  }
}

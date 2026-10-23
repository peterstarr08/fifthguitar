// Shared YouTube IFrame API helpers used by the Looper and the Composer.

export interface YTPlayer {
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  cueVideoById(id: string): void;
  setPlaybackRate(rate: number): void;
  getAvailablePlaybackRates(): number[];
  setVolume(volume: number): void;
  destroy(): void;
}

export interface YTNamespace {
  Player: new (
    el: string | HTMLElement,
    opts: {
      videoId: string;
      playerVars?: Record<string, unknown>;
      events?: Record<string, (e: { data: number }) => void>;
    }
  ) => YTPlayer;
  PlayerState: { PLAYING: number; [key: string]: number };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export const YT_ERRORS: Record<number, string> = {
  2: "Invalid video ID.",
  5: "Player error.",
  100: "Video not found or private.",
  101: "The owner doesn't allow embedding this video.",
  150: "The owner doesn't allow embedding this video.",
  153: "YouTube blocked the player (153). Try opening this page via a proper http(s) origin, and turn off referrer-blocking extensions or browser shields.",
};

export function parseId(s: string): string | null {
  s = s.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.includes("youtu.be")) return u.pathname.slice(1, 12);
    const v = u.searchParams.get("v");
    if (v) return v;
    const m = u.pathname.match(/\/(embed|shorts|live|v)\/([\w-]{11})/);
    if (m) return m[2];
  } catch {
    // not a URL, and not an 11-char id either
  }
  return null;
}

let apiPromise: Promise<YTNamespace> | null = null;

/** Load the IFrame API once (imperative <script>, chaining any existing ready callback). */
export function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(window.YT!);
    };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(tag);
    }
  });
  return apiPromise;
}

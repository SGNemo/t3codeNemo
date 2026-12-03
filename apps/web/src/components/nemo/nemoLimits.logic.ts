import type { ServerProviderUsageWindow } from "@t3tools/contracts";

import { nextPoolReset, type ThreadDetailsLimits } from "../chat/ThreadDetailsUsage.logic";

export const LIMIT_WARNING_PERCENT = 80;
export const LIMIT_CRITICAL_PERCENT = 95;

const MINUTE_MS = 60_000;
const DEFAULT_WINDOW_MS: Partial<Record<ServerProviderUsageWindow["kind"], number>> = {
  session: 5 * 60 * MINUTE_MS,
  weekly: 7 * 24 * 60 * MINUTE_MS,
};

export interface NemoLimitWindow {
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly resetIn: number | null;
  /** Usage at the reset if it keeps growing at the window's average rate. */
  readonly projectedPercent: number | null;
  /** Time until the window is full; set only when that comes before its reset. */
  readonly fullIn: number | null;
}

/** An early reading swings wildly, so the first 3% of a window gives no projection. */
export function forecastWindow(input: {
  readonly usedPercent: number;
  readonly resetIn: number | null;
  readonly windowMs: number | null;
}): Pick<NemoLimitWindow, "projectedPercent" | "fullIn"> {
  const { usedPercent, resetIn, windowMs } = input;
  if (resetIn === null || windowMs === null) return { projectedPercent: null, fullIn: null };
  const elapsed = windowMs - resetIn;
  if (elapsed < windowMs * 0.03) return { projectedPercent: null, fullIn: null };
  const projectedPercent = (usedPercent / elapsed) * windowMs;
  return {
    projectedPercent,
    fullIn:
      projectedPercent > 100 && usedPercent >= 15 && usedPercent < 100
        ? (elapsed * 100) / usedPercent - elapsed
        : null,
  };
}

function shortLabel(window: Pick<ServerProviderUsageWindow, "kind" | "label" | "modelIds">) {
  if (window.modelIds !== undefined) return window.label;
  if (window.kind === "session") return "5h";
  return window.kind === "weekly" ? "7d" : window.label;
}

/** The windows that apply to a model, without those whose reset has passed since the last reading. */
export function nemoLimitWindows(
  limits: ThreadDetailsLimits | null,
  model: string | null,
  now: number,
): ReadonlyArray<NemoLimitWindow> {
  if (limits === null) return [];
  if (limits.kind === "pool") {
    return limits.windows.map((window) => {
      const reset = nextPoolReset(window, now);
      return {
        id: window.id,
        label: shortLabel(window),
        usedPercent: window.usedPercent,
        resetIn: reset ? reset.at - now : null,
        projectedPercent: null,
        fullIn: null,
      };
    });
  }
  return limits.limits.windows.flatMap((window) => {
    if (window.modelIds !== undefined && (model === null || !window.modelIds.includes(model))) {
      return [];
    }
    const resetIn = window.resetsAt === undefined ? null : Date.parse(window.resetsAt) - now;
    if (resetIn !== null && !(resetIn > 0)) return [];
    const windowMs = window.windowDurationMins
      ? window.windowDurationMins * MINUTE_MS
      : (DEFAULT_WINDOW_MS[window.kind] ?? null);
    const is5h = window.kind === "session" && windowMs === DEFAULT_WINDOW_MS.session;
    const is7d = window.kind === "weekly" && windowMs === DEFAULT_WINDOW_MS.weekly;
    return [
      {
        id: window.id,
        label: is5h || is7d ? shortLabel(window) : window.label,
        usedPercent: window.usedPercent,
        resetIn,
        ...forecastWindow({ usedPercent: window.usedPercent, resetIn, windowMs }),
      },
    ];
  });
}

export function hottestPercent(windows: ReadonlyArray<NemoLimitWindow>): number | null {
  return windows.length === 0 ? null : Math.max(...windows.map((window) => window.usedPercent));
}

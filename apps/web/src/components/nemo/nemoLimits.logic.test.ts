import { describe, expect, it } from "vite-plus/test";

import { forecastWindow, hottestPercent, nemoLimitWindows } from "./nemoLimits.logic";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-03T10:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

describe("forecastWindow", () => {
  it("projects the average rate to the reset and says when the window fills", () => {
    const result = forecastWindow({ usedPercent: 60, resetIn: 3 * HOUR, windowMs: 5 * HOUR });
    expect(result.projectedPercent).toBeCloseTo(150);
    expect(result.fullIn).toBeCloseTo((4 / 3) * HOUR);
  });

  it("gives no projection at the very start of a window", () => {
    expect(forecastWindow({ usedPercent: 5, resetIn: 4.9 * HOUR, windowMs: 5 * HOUR })).toEqual({
      projectedPercent: null,
      fullIn: null,
    });
  });
});

describe("nemoLimitWindows", () => {
  it("keeps live windows that apply to the model", () => {
    const windows = nemoLimitWindows(
      {
        kind: "instance",
        limits: {
          checkedAt: at(0),
          windows: [
            {
              id: "5h",
              kind: "session",
              label: "Session",
              usedPercent: 42,
              resetsAt: at(2 * HOUR),
              windowDurationMins: 300,
            },
            { id: "old", kind: "weekly", label: "Weekly", usedPercent: 99, resetsAt: at(-HOUR) },
            {
              id: "other",
              kind: "weekly",
              label: "Other model",
              modelIds: ["other"],
              usedPercent: 97,
              resetsAt: at(HOUR),
            },
          ],
        },
      },
      "opus",
      NOW,
    );
    expect(windows.map(({ id, label }) => ({ id, label }))).toEqual([{ id: "5h", label: "5h" }]);
    expect(hottestPercent(windows)).toBe(42);
  });

  it("has no hottest window without limits", () => {
    expect(hottestPercent(nemoLimitWindows(null, "opus", NOW))).toBeNull();
  });
});

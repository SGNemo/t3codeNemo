import {
  type ModelCapabilities,
  type ModelSelection,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { effortCap, planSaveMode } from "./nemoSaveMode.logic";

const caps: ModelCapabilities = {
  optionDescriptors: [
    {
      type: "select",
      id: "effort",
      label: "Effort",
      options: ["low", "medium", "high", "max"].map((id) => ({ id, label: id })),
    },
  ],
};
const selection = (effort: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "opus",
  options: [
    { id: "fastMode", value: true },
    { id: "effort", value: effort },
  ],
});

describe("effortCap", () => {
  it.each([
    [null, null],
    [79.9, null],
    [80, "medium"],
    [94.9, "medium"],
    [95, "low"],
  ] as const)("at %s%% caps at %s", (percent, cap) => {
    expect(effortCap(percent)).toBe(cap);
  });
});

describe("planSaveMode", () => {
  it("caps a higher effort, keeps other options, and gives the effort back afterwards", () => {
    const capped = planSaveMode({
      selection: selection("max"),
      caps,
      cap: "medium",
      restore: null,
    });
    expect(capped.effort).toMatchObject({ wanted: "max", next: "medium" });
    expect(capped.selection.options).toEqual([
      { id: "fastMode", value: true },
      { id: "effort", value: "medium" },
    ]);

    const tighter = planSaveMode({
      selection: capped.selection,
      caps,
      cap: "low",
      restore: capped.restore,
    });
    expect(tighter.restore).toMatchObject({ from: "max", to: "low" });

    const recovered = planSaveMode({
      selection: tighter.selection,
      caps,
      cap: null,
      restore: tighter.restore,
    });
    expect(recovered.selection).toEqual(selection("max"));
    expect(recovered.restore).toBeNull();
  });

  it("leaves an effort at or below the cap alone", () => {
    const picked = selection("low");
    const plan = planSaveMode({ selection: picked, caps, cap: "medium", restore: null });
    expect(plan.selection).toBe(picked);
    expect(plan.restore).toBeNull();
  });

  it("ignores models without an effort choice", () => {
    const picked = selection("max");
    expect(planSaveMode({ selection: picked, caps: {}, cap: "low", restore: null })).toEqual({
      selection: picked,
      effort: null,
      restore: null,
    });
  });
});

import type { TurnTokenUsage, UsageModelRate } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNemoRuns,
  formatTokens,
  formatUsd,
  mcpServers,
  mergeTools,
  nemoTips,
  pricedModels,
  priceSplit,
  splitTurnTokens,
  sumSplit,
  totalCost,
  type NemoRun,
} from "./nemoRuns.logic";

const usage: TurnTokenUsage = {
  usageScope: "main_agent",
  usageStatus: "complete",
  inputTokens: 1_000_000,
  cachedInputTokens: 700_000,
  cacheCreationTokens: 200_000,
  outputTokens: 50_000,
  hasSubagents: false,
};
const rate: UsageModelRate = {
  input: 5,
  output: 25,
  cacheRead: 0.5,
  cacheWrite: 6.25,
  cacheWrite1h: 10,
};
const run = (ordinal: number, overrides: Partial<NemoRun> = {}): NemoRun => ({
  id: String(ordinal),
  ordinal,
  running: false,
  title: null,
  automatic: false,
  durationMs: null,
  models: [],
  tokens: null,
  cost: null,
  subagentTokens: 0,
  tools: [],
  toolCalls: 0,
  toolsPartial: false,
  contextBefore: null,
  contextAfter: null,
  ...overrides,
});

describe("turn costs", () => {
  it("takes cached tokens out of the total input and prices each part", () => {
    const split = splitTurnTokens(usage);
    expect(split).toEqual({
      cacheRead: 700_000,
      cacheWrite: 200_000,
      output: 50_000,
      input: 100_000,
    });
    if (split === null) return;
    expect(sumSplit(priceSplit(split, rate, true))).toBeCloseTo(0.35 + 2 + 1.25 + 0.5);
    expect(priceSplit(split, rate, false).cacheWrite).toBeCloseTo(1.25);
  });

  it("stays unknown without token counts", () => {
    expect(splitTurnTokens(undefined)).toBeNull();
    expect(
      splitTurnTokens({
        usageScope: "main_agent",
        usageStatus: "unavailable",
        hasSubagents: false,
      }),
    ).toBeNull();
  });
});

describe("buildNemoRuns", () => {
  const time = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 3, 10, minute));
  const turn = (id: string, overrides: object) => ({
    id,
    runAttemptId: `attempt-${id}`,
    tokenUsage: { usedTokens: 50_000, maxTokens: 200_000 },
    turnTokenUsage: usage,
    ...overrides,
  });
  // Only the fields the builder reads.
  const projection = {
    runs: [
      {
        id: "two",
        ordinal: 2,
        startedAt: time(5),
        completedAt: null,
        modelSelection: { model: "sonnet" },
      },
      {
        id: "one",
        ordinal: 1,
        startedAt: time(0),
        completedAt: time(2),
        modelSelection: { model: "opus" },
      },
      { id: "queued", ordinal: 3, startedAt: null, completedAt: null },
    ],
    attempts: [
      { id: "attempt-a", runId: "one" },
      { id: "attempt-b", runId: "two" },
    ],
    providerTurns: [
      turn("a", {}),
      turn("b", { tokenUsage: { usedTokens: 100_000, maxTokens: 200_000 } }),
    ],
  } as unknown as Parameters<typeof buildNemoRuns>[0];
  const items = [
    { item: { runId: "one", type: "user_message", text: "Fix the bug\nplease" } },
    { item: { runId: "one", type: "command_execution" } },
    { item: { runId: "one", type: "command_execution", deferredWork: {} } },
    { item: { runId: "two", type: "user_message", text: "Go on", senderThreadId: "other" } },
    { item: { runId: "two", type: "command_execution" } },
  ] as unknown as Parameters<typeof buildNemoRuns>[1];
  const runs = buildNemoRuns(projection, items, new Map([["opus", rate]]));

  it("orders started runs and follows the context between them", () => {
    expect(runs).toMatchObject([
      {
        ordinal: 1,
        title: "Fix the bug",
        automatic: false,
        running: false,
        durationMs: 120_000,
        toolCalls: 2,
        toolsPartial: true,
        contextBefore: null,
        contextAfter: 25,
      },
      {
        ordinal: 2,
        automatic: true,
        running: true,
        toolsPartial: false,
        contextBefore: 25,
        contextAfter: 50,
      },
    ]);
    expect(mergeTools(runs)).toMatchObject([{ kind: "command", count: 3 }]);
  });

  it("prices only runs whose model has a known rate", () => {
    expect(pricedModels(projection)).toEqual(["opus", "sonnet"]);
    expect(runs[1]?.cost).toBeNull();
    expect(totalCost(runs)).toEqual(runs[0]?.cost);
    expect(totalCost([])).toBeNull();
  });
});

describe("nemoTips", () => {
  it("names the cost driver, the top run, and a full context", () => {
    const tips = nemoTips(
      [
        run(1, { cost: { cacheRead: 0.8, cacheWrite: 0.1, output: 0.1, input: 0 } }),
        run(2, { tokens: { cacheRead: 0, cacheWrite: 70_000, output: 0, input: 0 } }),
      ],
      70,
    );
    expect(tips.map((tip) => tip.kind)).toEqual([
      "cacheRead",
      "bigWrites",
      "topRun",
      "contextFull",
      "smallerModel",
      "readLess",
    ]);
  });

  it("gives only the general tips when nothing is known", () => {
    expect(nemoTips([], null).map((tip) => tip.kind)).toEqual(["smallerModel", "readLess"]);
  });
});

describe("display", () => {
  it("groups MCP tools by server", () => {
    expect(
      mcpServers([
        { key: "a", kind: "tool", name: "mcp__github__list", count: 2 },
        { key: "b", kind: "tool", name: "mcp__github__read", count: 1 },
        { key: "c", kind: "tool", name: "Read", count: 9 },
      ]),
    ).toEqual([{ name: "github", count: 3 }]);
  });

  it("formats amounts", () => {
    expect([formatUsd(0), formatUsd(0.001), formatUsd(1.234)]).toEqual([
      "$0.00",
      "<$0.01",
      "$1.23",
    ]);
    expect([999, 1500, 12_345, 2_000_000].map(formatTokens)).toEqual([
      "999",
      "1.5k",
      "12k",
      "2.0M",
    ]);
  });
});

import type {
  OrchestrationV2ProviderTurn,
  TurnTokenUsage,
  UsageModelRate,
} from "@t3tools/contracts";
import type {
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";

export interface TokenSplit {
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly input: number;
}

const EMPTY_SPLIT: TokenSplit = { cacheRead: 0, cacheWrite: 0, output: 0, input: 0 };

const ONE_HOUR_MS = 60 * 60_000;

export type NemoToolKind =
  | "command"
  | "fileChange"
  | "fileSearch"
  | "webSearch"
  | "subagent"
  | "tool";

export interface NemoToolCount {
  readonly key: string;
  readonly kind: NemoToolKind;
  readonly name: string | null;
  readonly count: number;
}

export interface NemoRun {
  readonly id: string;
  readonly ordinal: number;
  readonly running: boolean;
  readonly title: string | null;
  readonly automatic: boolean;
  readonly durationMs: number | null;
  readonly models: ReadonlyArray<string>;
  /** Null when the provider reported no complete token counts for the run. */
  readonly tokens: TokenSplit | null;
  readonly cost: TokenSplit | null;
  readonly subagentTokens: number;
  readonly tools: ReadonlyArray<NemoToolCount>;
  readonly toolCalls: number;
  /** Some of the run's work is still on the server, so its tool counts are a lower bound. */
  readonly toolsPartial: boolean;
  readonly contextBefore: number | null;
  readonly contextAfter: number | null;
}

type Projection = Pick<ThreadStructure, "runs" | "attempts" | "providerTurns">;

export function sumSplit(split: TokenSplit): number {
  return split.cacheRead + split.cacheWrite + split.output + split.input;
}

function addSplit(left: TokenSplit, right: TokenSplit): TokenSplit {
  return {
    cacheRead: left.cacheRead + right.cacheRead,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    output: left.output + right.output,
    input: left.input + right.input,
  };
}

export function splitTurnTokens(usage: TurnTokenUsage | undefined): TokenSplit | null {
  if (usage === undefined || usage.usageStatus === "unavailable" || usage.localCommand) return null;
  if (usage.inputTokens === undefined || usage.outputTokens === undefined) return null;
  const cacheRead = usage.cachedInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationTokens ?? 0;
  return {
    cacheRead,
    cacheWrite,
    output: usage.outputTokens,
    input: Math.max(0, usage.inputTokens - cacheRead - cacheWrite),
  };
}

export function priceSplit(split: TokenSplit, rate: UsageModelRate, longCache: boolean) {
  return {
    cacheRead: (split.cacheRead * rate.cacheRead) / 1e6,
    cacheWrite: (split.cacheWrite * (longCache ? rate.cacheWrite1h : rate.cacheWrite)) / 1e6,
    output: (split.output * rate.output) / 1e6,
    input: (split.input * rate.input) / 1e6,
  };
}

/** The one model a turn's counters belong to; counters spread over several have no single price. */
function turnModel(turn: OrchestrationV2ProviderTurn, requested: string): string | null {
  const reported = turn.turnTokenUsage?.models;
  if (reported !== undefined && reported.length > 1) return null;
  return reported?.[0] ?? turn.model ?? requested;
}

function contextPercent(turn: OrchestrationV2ProviderTurn): number | null {
  const usage = turn.tokenUsage;
  if (!usage?.maxTokens) return null;
  return Math.min(100, (usage.usedTokens / usage.maxTokens) * 100);
}

function toolOf(
  item: ThreadStructureVisibleTurnItem["item"],
): { readonly kind: NemoToolKind; readonly name: string | null } | null {
  switch (item.type) {
    case "command_execution":
      return { kind: "command", name: null };
    case "file_change":
      return { kind: "fileChange", name: null };
    case "file_search":
      return { kind: "fileSearch", name: null };
    case "web_search":
      return { kind: "webSearch", name: null };
    case "subagent":
      return { kind: "subagent", name: null };
    case "dynamic_tool":
      return { kind: "tool", name: item.toolName };
    default:
      return null;
  }
}

function countTools(
  items: ReadonlyArray<ThreadStructureVisibleTurnItem["item"]>,
): ReadonlyArray<NemoToolCount> {
  const counts = new Map<string, NemoToolCount>();
  for (const item of items) {
    const tool = toolOf(item);
    if (tool === null) continue;
    const key = `${tool.kind}:${tool.name ?? ""}`;
    counts.set(key, { key, ...tool, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()].sort((left, right) => right.count - left.count);
}

export function mergeTools(
  runs: ReadonlyArray<Pick<NemoRun, "tools">>,
): ReadonlyArray<NemoToolCount> {
  const merged = new Map<string, NemoToolCount>();
  for (const tool of runs.flatMap((run) => run.tools)) {
    merged.set(tool.key, { ...tool, count: tool.count + (merged.get(tool.key)?.count ?? 0) });
  }
  return [...merged.values()].sort((left, right) => right.count - left.count);
}

export function mcpServers(tools: ReadonlyArray<NemoToolCount>) {
  const servers = new Map<string, number>();
  for (const tool of tools) {
    const server = tool.name?.startsWith("mcp__") ? tool.name.split("__")[1] : undefined;
    if (server) servers.set(server, (servers.get(server) ?? 0) + tool.count);
  }
  return [...servers].map(([name, count]) => ({ name, count }));
}

/** The models whose prices the thread's loaded runs need. */
export function pricedModels(projection: Projection): ReadonlyArray<string> {
  return [
    ...new Set(
      runTurns(projection).flatMap(({ run, turns }) =>
        turns.flatMap((turn) => {
          const model = turnModel(turn, run.modelSelection.model);
          return splitTurnTokens(turn.turnTokenUsage) !== null && model !== null ? [model] : [];
        }),
      ),
    ),
  ].sort();
}

function runTurns(projection: Projection) {
  const runByAttempt = new Map(projection.attempts.map((attempt) => [attempt.id, attempt.runId]));
  const turnsByRun = new Map<string, OrchestrationV2ProviderTurn[]>();
  for (const turn of projection.providerTurns) {
    const runId = turn.runAttemptId === null ? undefined : runByAttempt.get(turn.runAttemptId);
    if (runId === undefined) continue;
    const turns = turnsByRun.get(runId);
    if (turns) turns.push(turn);
    else turnsByRun.set(runId, [turn]);
  }
  return projection.runs
    .filter((run) => run.startedAt !== null)
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .map((run) => ({ run, turns: turnsByRun.get(run.id) ?? [] }));
}

/** Oldest first. Covers only the history the client has loaded. */
export function buildNemoRuns(
  projection: Projection,
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  rates: ReadonlyMap<string, UsageModelRate>,
): ReadonlyArray<NemoRun> {
  const itemsByRun = new Map<string, ThreadStructureVisibleTurnItem["item"][]>();
  for (const { item } of items) {
    if (item.runId === null) continue;
    const list = itemsByRun.get(item.runId);
    if (list) list.push(item);
    else itemsByRun.set(item.runId, [item]);
  }
  let contextBefore: number | null = null;
  return runTurns(projection).map(({ run, turns }) => {
    const runItems = itemsByRun.get(run.id) ?? [];
    const prompt = runItems.find((item) => item.type === "user_message");
    const running = run.completedAt === null;
    let tokens: TokenSplit | null = null;
    let cost: TokenSplit | null = EMPTY_SPLIT;
    for (const turn of turns) {
      const split = splitTurnTokens(turn.turnTokenUsage);
      if (split === null) {
        // A local command spends nothing; any other turn without counts leaves the run unknown.
        if (!turn.turnTokenUsage?.localCommand) cost = null;
        continue;
      }
      tokens = addSplit(tokens ?? EMPTY_SPLIT, split);
      const rate = rates.get(turnModel(turn, run.modelSelection.model) ?? "");
      const ttl = turn.tokenUsage?.promptCacheTtlMs;
      cost =
        cost === null || rate === undefined
          ? null
          : addSplit(cost, priceSplit(split, rate, ttl === undefined || ttl >= ONE_HOUR_MS));
    }
    const contextAfter = turns.map(contextPercent).findLast((percent) => percent !== null) ?? null;
    const before = contextBefore;
    contextBefore = contextAfter ?? contextBefore;
    const tools = countTools(runItems);
    return {
      id: run.id,
      ordinal: run.ordinal,
      running,
      title: prompt?.text.trim().split("\n", 1)[0] || null,
      automatic:
        prompt === undefined
          ? runItems.length > 0
          : prompt.senderThreadId !== undefined || prompt.scheduledTaskId !== undefined,
      durationMs:
        run.startedAt === null || run.completedAt === null
          ? null
          : DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt),
      models: [
        ...new Set(
          turns.flatMap(
            (turn) => turn.turnTokenUsage?.models ?? [turn.model ?? run.modelSelection.model],
          ),
        ),
      ],
      tokens,
      cost: tokens === null ? null : cost,
      subagentTokens: turns.reduce((total, turn) => {
        const other = turn.turnTokenUsage?.otherUsage;
        return total + (other ? other.inputTokens + other.outputTokens : 0);
      }, 0),
      tools,
      toolCalls: tools.reduce((total, tool) => total + tool.count, 0),
      toolsPartial: runItems.some((item) => item.deferredWork !== undefined),
      contextBefore: before,
      contextAfter,
    };
  });
}

export function totalCost(runs: ReadonlyArray<NemoRun>): TokenSplit | null {
  return runs.reduce<TokenSplit | null>(
    (total, run) => (run.cost === null ? total : addSplit(total ?? EMPTY_SPLIT, run.cost)),
    null,
  );
}

export type NemoTip =
  | { readonly kind: "cacheRead" | "cacheWrite" | "output"; readonly percent: number }
  | { readonly kind: "automatic"; readonly count: number; readonly cost: number }
  | { readonly kind: "bigWrites"; readonly count: number; readonly tokens: number }
  | { readonly kind: "topRun"; readonly ordinal: number; readonly cost: number }
  | { readonly kind: "contextFull"; readonly percent: number }
  | { readonly kind: "smallerModel" | "readLess" };

const BIG_CACHE_WRITE_TOKENS = 60_000;

export function nemoTips(
  runs: ReadonlyArray<NemoRun>,
  contextPercent: number | null,
): ReadonlyArray<NemoTip> {
  const tips: NemoTip[] = [];
  const split = totalCost(runs);
  const total = split === null ? 0 : sumSplit(split);
  if (split !== null && total > 0.2) {
    const percent = (part: number) => Math.round((part / total) * 100);
    if (split.cacheRead / total > 0.4) {
      tips.push({ kind: "cacheRead", percent: percent(split.cacheRead) });
    }
    if (split.cacheWrite / total > 0.35) {
      tips.push({ kind: "cacheWrite", percent: percent(split.cacheWrite) });
    }
    if (split.output / total > 0.3) tips.push({ kind: "output", percent: percent(split.output) });
  }
  const costOf = (run: NemoRun) => (run.cost === null ? 0 : sumSplit(run.cost));
  const automatic = runs.filter((run) => run.automatic);
  if (automatic.length >= 3) {
    tips.push({
      kind: "automatic",
      count: automatic.length,
      cost: automatic.reduce((sum, run) => sum + costOf(run), 0),
    });
  }
  const bigWrites = runs.filter((run) => (run.tokens?.cacheWrite ?? 0) > BIG_CACHE_WRITE_TOKENS);
  if (bigWrites.length > 0) {
    tips.push({
      kind: "bigWrites",
      count: bigWrites.length,
      tokens: bigWrites.reduce((sum, run) => sum + (run.tokens?.cacheWrite ?? 0), 0),
    });
  }
  const top = runs.toSorted((left, right) => costOf(right) - costOf(left))[0];
  if (top !== undefined && costOf(top) >= 0.5) {
    tips.push({ kind: "topRun", ordinal: top.ordinal, cost: costOf(top) });
  }
  if (contextPercent !== null && contextPercent >= 65) {
    tips.push({ kind: "contextFull", percent: Math.round(contextPercent) });
  }
  tips.push({ kind: "smallerModel" }, { kind: "readLess" });
  return tips;
}

export function formatUsd(value: number): string {
  return value > 0 && value < 0.005 ? "<$0.01" : `$${value.toFixed(2)}`;
}

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value));
}

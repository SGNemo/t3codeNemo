import type { ModelCapabilities, ModelSelection } from "@t3tools/contracts";
import {
  getDescriptorStringValue,
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";

import { LIMIT_CRITICAL_PERCENT, LIMIT_WARNING_PERCENT } from "./nemoLimits.logic";

const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];

/** The effort a save-mode send replaced, so the thread gets it back once its limits recover. */
export interface EffortRestore {
  readonly instanceId: string;
  readonly model: string;
  readonly from: string;
  readonly to: string;
}

export interface SaveModePlan {
  readonly selection: ModelSelection;
  readonly effort: {
    readonly descriptorId: string;
    readonly current: string;
    readonly wanted: string;
    readonly next: string;
  } | null;
  readonly restore: EffortRestore | null;
}

export function effortCap(hotPercent: number | null): "medium" | "low" | null {
  if (hotPercent === null || hotPercent < LIMIT_WARNING_PERCENT) return null;
  return hotPercent < LIMIT_CRITICAL_PERCENT ? "medium" : "low";
}

/** What the next request runs on. The user's pick stays in the composer; only the send is capped. */
export function planSaveMode(input: {
  readonly selection: ModelSelection;
  readonly caps: ModelCapabilities;
  readonly cap: "medium" | "low" | null;
  readonly restore: EffortRestore | null;
}): SaveModePlan {
  const { selection, cap } = input;
  const descriptor = getProviderOptionDescriptors({
    caps: input.caps,
    selections: selection.options,
  }).find(isReasoningSelect);
  const current = descriptor ? getDescriptorStringValue(descriptor, selection) : null;
  if (!descriptor || current === null) return { selection, effort: null, restore: null };
  const restore =
    input.restore !== null &&
    input.restore.instanceId === selection.instanceId &&
    input.restore.model === selection.model &&
    input.restore.to === current
      ? input.restore
      : null;
  const wanted = restore?.from ?? current;
  const choices = selectableProviderOptionChoices(descriptor);
  const capped =
    cap !== null &&
    EFFORT_ORDER.indexOf(wanted) > EFFORT_ORDER.indexOf(cap) &&
    choices.some((choice) => choice.id === cap);
  const next = capped ? cap : wanted;
  return {
    selection:
      next === current
        ? selection
        : {
            ...selection,
            options: [
              ...(selection.options ?? []).filter((option) => option.id !== descriptor.id),
              { id: descriptor.id, value: next },
            ],
          },
    effort: { descriptorId: descriptor.id, current, wanted, next },
    restore:
      next === wanted
        ? null
        : {
            instanceId: selection.instanceId,
            model: selection.model,
            from: wanted,
            to: next,
          },
  };
}

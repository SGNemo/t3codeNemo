import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ModelSelection, ScopedThreadRef } from "@t3tools/contracts";

import { getClientSettings } from "../../hooks/useSettings";
import { getProviderModelCapabilities } from "../../providerModels";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentProviders } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { resolveThreadDetailsLimits } from "../chat/ThreadDetailsUsage.logic";
import { hottestPercent, nemoLimitWindows } from "./nemoLimits.logic";
import { effortCap, planSaveMode, type EffortRestore } from "./nemoSaveMode.logic";
import { useNemoStore } from "./nemoStore";

function planSend(
  threadRef: ScopedThreadRef,
  selection: ModelSelection,
  restore: EffortRestore | null,
) {
  const { environmentId } = threadRef;
  const providers = readEnvironmentProviders(environmentId) ?? [];
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  if (!provider) return null;
  const settings = getClientSettings();
  const now = Date.now();
  const limits = resolveThreadDetailsLimits(
    selection.instanceId,
    selection.model,
    providers,
    appAtomRegistry.get(environmentPresentations.serverConfigsAtom).get(environmentId)
      ?.usageLimitSources ?? [],
    now,
  );
  return planSaveMode({
    selection,
    caps: getProviderModelCapabilities(provider.models, selection.model, provider.driver),
    cap:
      settings.nemoBarEnabled && settings.nemoSaveModeEnabled
        ? effortCap(hottestPercent(nemoLimitWindows(limits, selection.model, now)))
        : null,
    restore,
  });
}

/** Caps one model of a multi-model send, which starts threads of its own. */
export function capSelection(threadRef: ScopedThreadRef, selection: ModelSelection) {
  return planSend(threadRef, selection, null)?.selection ?? selection;
}

/** What a send dispatches: the composer's own pick, capped while a usage limit runs hot. */
export function capSend(
  threadRef: ScopedThreadRef,
  routeKind: "server" | "draft",
  selection: ModelSelection,
  promptEffort: string | null,
) {
  const store = useNemoStore.getState();
  // A draft's composer keeps the user's own pick, so there is nothing to restore before it sends.
  const restore =
    routeKind === "server" ? (store.effortRestores[scopedThreadKey(threadRef)] ?? null) : null;
  const plan = planSend(threadRef, selection, restore);
  if (plan === null) {
    return { selectedModelSelection: selection, selectedPromptEffort: promptEffort };
  }
  store.setEffortRestore(threadRef, plan.restore);
  return {
    selectedModelSelection: plan.selection,
    selectedPromptEffort:
      plan.effort !== null && promptEffort === plan.effort.current
        ? plan.effort.next
        : promptEffort,
  };
}

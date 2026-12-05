import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import type { EffortRestore } from "./nemoSaveMode.logic";

const MAX_EFFORT_RESTORES = 100;

interface NemoStore {
  readonly barExpanded: boolean;
  readonly effortRestores: Readonly<Record<string, EffortRestore>>;
  readonly setBarExpanded: (expanded: boolean) => void;
  readonly setEffortRestore: (ref: ScopedThreadRef, restore: EffortRestore | null) => void;
}

export const useNemoStore = create<NemoStore>()(
  persist(
    (set) => ({
      barExpanded: true,
      effortRestores: {},
      setBarExpanded: (barExpanded) => set({ barExpanded }),
      setEffortRestore: (ref, restore) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          const previous = state.effortRestores[key];
          if (restore === null && previous === undefined) return state;
          if (
            restore !== null &&
            previous?.from === restore.from &&
            previous.to === restore.to &&
            previous.model === restore.model &&
            previous.instanceId === restore.instanceId
          ) {
            return state;
          }
          const others = Object.entries(state.effortRestores).filter(([entry]) => entry !== key);
          return {
            effortRestores: Object.fromEntries(
              restore === null
                ? others
                : [...others, [key, restore] as const].slice(-MAX_EFFORT_RESTORES),
            ),
          };
        }),
    }),
    {
      name: "t3code:nemo:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);

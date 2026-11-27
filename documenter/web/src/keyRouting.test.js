// Random runs of `useHelix/quint/key_routing.qnt` replayed against `routeKey`:
// at every key in a run, the code sends it where the model does.
import { describe, expect, it } from "vitest";

import { modelRuns } from "../model_runs.mjs";
import { routeKey } from "./useHelix.js";

const ROUTES = { ToHelix: "helix", ToBrowser: "browser", Swallowed: "swallowed" };

describe("routeKey against its state model", () => {
  const seed = Math.floor(Math.random() * 2 ** 31);
  const runs = modelRuns("src/useHelix/quint/key_routing.qnt", 100, 20, seed);

  it.skipIf(runs.length === 0)("routes every key as the runs of quint/key_routing.qnt do", () => {
    for (const run of runs) {
      let attached = true;
      for (const state of run.states) {
        if (state["mbt::actionTaken"] === "keyPressed") {
          expect(routeKey(attached), `seed ${seed}`).toBe(ROUTES[state.lastRoute.tag]);
        }
        attached = state.keyRoutingState.tag === "Attached";
      }
    }
  });
});

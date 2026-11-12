// Random runs of `quint/macros.qnt` replayed against the engine: the test
// presses the run's keys, feeds a replay's keys back one at a time as the page
// does, and after every step the engine's mode, recording and register are the
// model's.
import { describe, expect, it } from "vitest";

import { modelRuns } from "../../model_runs.mjs";
import { Engine } from "./state.js";

// The model's keys as the engine's. A yank is `h`, which moves and is recorded
// like any key; the test then puts the yanked text in the register itself.
const KEYS = { Record: "Q", Replay: "q", Insert: "i", Escape: "Esc", Yank: "h", Other: "l" };
const keys = (list) => list.map((key) => KEYS[key.tag]);
// A register's keys as the engine stores them.
const encoded = (list) => keys(list).map((key) => (key.length > 1 ? `<${key}>` : key)).join("");

describe("Helix macros against their state model", () => {
  // Different runs each time; a failure names the seed to draw them again.
  const seed = Math.floor(Math.random() * 2 ** 31);
  const runs = modelRuns("src/helix/quint/macros.qnt", 200, 30, seed);

  it.skipIf(runs.length === 0)("follows every run of quint/macros.qnt", () => {
    for (const run of runs) {
      const engine = new Engine();
      const snapshot = { text: "one two\n", selections: [] };
      let replay = [];
      const steps = [];
      for (const [index, state] of run.states.entries()) {
        const action = state["mbt::actionTaken"];
        const before = run.states[index - 1];
        let key;
        if (action === "press") key = state["mbt::nondetPicks"].key.value.tag;
        else if (action === "replayNext") key = before.replay[0].tag;
        steps.push(`${action} ${key ?? ""}`);
        if (key) {
          const replaying = action === "replayNext";
          if (replaying) replay = replay.slice(1);
          const result = engine.handleKey(KEYS[key], snapshot, { replaying });
          if (result.command?.type === "replay") replay = result.command.keys;
          if (key === "Yank" && before.mode.tag === "Normal") engine.setRegister("@", [encoded(state.register)]);
        }
        const where = `after\n  ${steps.join("\n  ")}\n(Quint seed ${seed})\n`;
        expect(engine.mode, where).toBe(state.mode.tag === "Inserting" ? "insert" : "normal");
        expect(Boolean(engine.recording), where).toBe(state.recording);
        expect(engine.recording?.keys ?? [], where).toEqual(keys(state.recorded));
        expect(engine.register("@")[0] ?? "", where).toBe(encoded(state.register));
        expect(replay, where).toEqual(keys(state.replay));
      }
    }
  });

  // The model's commands are single keys; a replay can also leave a register
  // prefix pending, which the user's `Q` then completes.
  it("stops before a command that a replay began", () => {
    const engine = new Engine();
    const snapshot = { text: "one two\n", selections: [] };
    const press = (key, replaying = false) => engine.handleKey(key, snapshot, { replaying });
    engine.setRegister("@", ['"b']);
    press("Q");
    press("l");
    const { command } = press("q");
    for (const key of command.keys) press(key, true);
    press("Q");
    expect(engine.recording).toBeUndefined();
    expect(engine.register("@")).toEqual(["lq"]);
  });
});

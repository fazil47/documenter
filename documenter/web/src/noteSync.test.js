// Deterministic simulation of note pages saving one note, with fast-check's
// scheduler deciding when every request arrives, every reply returns, and
// every change notification lands. The invariants are those of
// `src/server/quint/note_saving.qnt`: no edit is lost unless a user discards
// it, and a page only warns of an outside change when the disk holds something
// it has not loaded. Once things settle, a page without unsaved edits shows
// what is on disk.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { NoteSync } from "./noteSync.js";

const PAGES = 2;

// What users and other programs do, in the order they decide to.
// Mostly typing and saving, the steps whose interleavings matter most.
const action = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("type"), page: fc.nat(PAGES - 1) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("save"), page: fc.nat(PAGES - 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("discard"), page: fc.nat(PAGES - 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("outside") }) },
);

const lines = (text) => text.split("\n").filter((line) => line && !line.startsWith("#"));

async function simulate(scheduler, actions, failures) {
  let disk = "# Note\n";
  const note = () => ({ content: disk, revision: `r${disk.length}:${disk}` });
  const made = new Set();
  const discarded = new Set();
  const pages = [];
  // After every write, each page hears about it at a time of the scheduler's choosing.
  const notify = () => {
    for (const page of pages) scheduler.schedule(Promise.resolve(), "notification").then(() => page.refresh());
  };
  const server = {
    // A request reaches the server, which reads or writes the disk, then the
    // reply travels back: two points the scheduler orders.
    async fetch() {
      await scheduler.schedule(Promise.resolve(), "fetch arrives");
      const current = note();
      await scheduler.schedule(Promise.resolve(), "fetch returns");
      return current;
    },
    async save(content, revision) {
      await scheduler.schedule(Promise.resolve(), "save arrives");
      let outcome;
      if (revision !== note().revision) outcome = Object.assign(new Error("changed on disk"), { status: 409 });
      else if (failures.shift()) outcome = Object.assign(new Error("disk full"), { status: 500 });
      else {
        disk = content;
        notify();
        outcome = note();
      }
      await scheduler.schedule(Promise.resolve(), "save returns");
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
  // Runs scheduled steps one at a time, checking after each, until nothing is left.
  const run = async (check) => {
    do {
      while (scheduler.count() > 0) {
        await scheduler.waitNext(1);
        check();
      }
      await scheduler.waitIdle();
      check();
    } while (scheduler.count() > 0);
  };

  for (let index = 0; index < PAGES; index += 1) pages.push(new NoteSync(server, () => {}));
  for (const page of pages) page.load();
  await run(() => {});

  let typed = 0;
  const perform = {
    type: ({ page }) => {
      const edit = `p${page}-${typed++}`;
      made.add(edit);
      pages[page].edit(`${pages[page].content}${edit}\n`);
    },
    save: ({ page }) => pages[page].save(),
    discard: ({ page }) => {
      const sync = pages[page];
      if (!sync.warning) return null;
      for (const line of lines(sync.content)) if (!lines(sync.document.content).includes(line)) discarded.add(line);
      return sync.discard();
    },
    outside: () => {
      const edit = `outside-${typed++}`;
      disk = `${disk}${edit}\n`;
      made.add(edit);
      notify();
    },
  };
  // Released one at a time, so requests and replies interleave between them.
  scheduler.scheduleSequence(actions.map((each) => ({
    label: each.kind,
    builder: () => {
      perform[each.kind](each);
      return Promise.resolve();
    },
  })));

  const check = () => {
    const lost = [...made].filter((edit) =>
      !lines(disk).includes(edit)
      && !pages.some((page) => lines(page.content).includes(edit))
      && !discarded.has(edit));
    expect(lost).toEqual([]);
    for (const page of pages) {
      if (page.warning) expect(lines(disk).some((line) => !lines(page.document.content).includes(line))).toBe(true);
    }
  };
  await run(check);
  check();
  for (const page of pages) {
    if (!page.dirty) expect(page.content).toBe(disk);
  }
}

// A server whose replies the test releases by hand, in any order.
function manualServer() {
  const server = { disk: "# Note\n", pending: [] };
  const note = () => ({ content: server.disk, revision: server.disk });
  const reply = (label, value) => new Promise((resolve, reject) => {
    server.pending.push({ label, release: () => (value instanceof Error ? reject(value) : resolve(value)) });
  });
  server.fetch = () => reply("fetch", note());
  server.save = (content, revision) => {
    if (revision !== note().revision) return reply("save", Object.assign(new Error("changed"), { status: 409 }));
    server.disk = content;
    return reply("save", note());
  };
  server.release = async (label) => {
    const index = server.pending.findIndex((each) => each.label === label);
    server.pending.splice(index, 1)[0].release();
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
  };
  return server;
}

describe("NoteSync", () => {
  it("does not warn when a fetch from before its own save answers late", async () => {
    const server = manualServer();
    const sync = new NoteSync(server, () => {});
    sync.load();
    await server.release("fetch");
    sync.edit("# Note\nfirst\n");
    sync.save();
    await server.release("save");
    // A notification of that save starts a fetch, which reads the saved note...
    sync.refresh();
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    // ...and while it is in flight the page saves again, then the user types.
    sync.edit("# Note\nfirst\nsecond\n");
    sync.save();
    await server.release("save");
    sync.edit("# Note\nfirst\nsecond\nthird\n");
    await server.release("fetch");
    while (server.pending.length > 0) await server.release(server.pending[0].label);
    expect(sync.warning).toBe(false);
    expect(sync.content).toBe("# Note\nfirst\nsecond\nthird\n");
  });

  it("loses no edit and shows the disk when idle, however requests interleave", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(action, { maxLength: 24 }),
        fc.array(fc.boolean(), { maxLength: 6 }),
        (scheduler, actions, failures) => simulate(scheduler, actions, failures),
      ),
      { numRuns: 3000 },
    );
  });
});

// Random runs of the model, drawn with `seed`, as ITF traces; none without
// Quint, and a model Quint cannot run fails.
function modelRuns(count, steps, seed) {
  const web = fileURLToPath(new URL("..", import.meta.url));
  if (!existsSync(join(web, "node_modules/.bin/quint"))) return [];
  const output = mkdtempSync(join(tmpdir(), "note-saving-"));
  try {
    execFileSync("npx", [
      "--no-install", "quint", "run", "--mbt", `--max-steps=${steps}`, `--n-traces=${count}`,
      `--max-samples=${count}`, `--seed=${seed}`, `--out-itf=${join(output, "run_{seq}.itf.json")}`,
      "../src/server/quint/note_saving.qnt",
    ], { cwd: web, stdio: "pipe" });
    return readdirSync(output).map((file) => JSON.parse(readFileSync(join(output, file), "utf8")));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

// A note's text in the model: the set of edits in it, as the Rust replay writes it.
const noteText = (set) => `# Note\n${set["#set"].map((edit) => Number(edit["#bigint"])).sort((a, b) => a - b).map((edit) => `edit ${edit}\n`).join("")}`;

describe("NoteSync against its state model", () => {
  // Different runs each time; a failure names the seed to draw them again.
  const seed = Math.floor(Math.random() * 2 ** 31);
  const runs = modelRuns(200, 20, seed);

  // The model's runs replayed against the page: the test plays the user and a
  // server whose replies arrive exactly when the run's do, and after every step
  // the editor, the loaded note and the warning are the model's.
  it.skipIf(runs.length === 0)("follows every run of quint/note_saving.qnt", async () => {
    for (const [index, run] of runs.entries()) {
      // A fetch sent before a save may be answered before its reply or after it;
      // runs take turns.
      const fetchesFirst = index % 2 === 0;
      let disk = "";
      const replies = { save: null, fetches: [] };
      const reply = (value) => {
        let settle;
        const promise = new Promise((resolve, reject) => {
          settle = { resolve, reject };
        });
        return { promise, settle, value };
      };
      const server = {
        // Read when the run's readForReload step comes.
        fetch: () => {
          const pending = reply(undefined);
          replies.fetches.push(pending);
          return pending.promise;
        },
        // Checked and written at once, as the model's sendSave is; answered at receiveSave.
        save: (content, revision) => {
          const written = revision === disk;
          if (written) disk = content;
          replies.save = reply(written ? { content, revision: content } : Object.assign(new Error("changed"), { status: 409 }));
          return replies.save.promise;
        },
      };
      // Until every promise the step set off has settled.
      const settle = () => new Promise((resolve) => setImmediate(resolve));
      let sync;
      const steps = [];
      for (const state of run.states) {
        const action = state["mbt::actionTaken"];
        const set = (value) => `{${value["#set"].map((edit) => edit["#bigint"]).join(",")}}`;
        const variant = (value) => value.tag + (value.value["#set"] ? set(value.value) : "");
        steps.push(`${action} → disk ${set(state.disk)} loaded ${set(state.loaded)} editor ${set(state.editor)} save ${variant(state.save)} reload ${variant(state.reload)}${state.warning ? " warning" : ""}`);
        if (action === "init") {
          disk = noteText(state.disk);
          sync = new NoteSync(server, () => {});
          const loading = sync.load();
          replies.fetches.shift().settle.resolve({ content: disk, revision: disk });
          await loading;
        } else if (action === "typeEdit") {
          sync.edit(noteText(state.editor));
        } else if (action === "editOutside") {
          disk = noteText(state.disk);
        } else if (action === "sendSave") {
          sync.save();
        } else if (action === "receiveSave") {
          // A fetch in flight is answered too, and the page fetches again, as it
          // cannot tell whether the file was read before this save.
          const stale = replies.fetches.splice(0);
          const answerStale = () => {
            for (const fetch of stale) fetch.settle.resolve(fetch.value ?? { content: disk, revision: disk });
          };
          const { settle: done, value } = replies.save;
          replies.save = null;
          if (fetchesFirst) answerStale();
          if (value instanceof Error) done.reject(value);
          else done.resolve(value);
          if (!fetchesFirst) {
            await settle();
            answerStale();
          }
        } else if (action === "notify") {
          sync.refresh();
        } else if (action === "discard") {
          sync.discard();
        } else if (action === "readForReload") {
          replies.fetches[0].value = { content: disk, revision: disk };
        } else if (action === "receiveReload") {
          const fetch = replies.fetches.shift();
          fetch.settle.resolve(fetch.value);
        } else {
          throw new Error(`unknown action ${action}`);
        }
        await settle();
        const where = `after\n  ${steps.join("\n  ")}\n(Quint seed ${seed})\n`;
        expect(sync.content, where).toBe(noteText(state.editor));
        expect(sync.document.content, where).toBe(noteText(state.loaded));
        expect(sync.warning, where).toBe(state.warning);
        expect(disk, where).toBe(noteText(state.disk));
        // As many fetches in flight as the model has reloads: none, or one once
        // read; one requested waits for a save in flight before it is sent.
        const reloading = state.reload.tag !== "NoReload";
        const waiting = state.reload.tag === "Requested" && state.save.tag !== "NoSave";
        if (!waiting) expect(replies.fetches.length, where).toBe(reloading ? 1 : 0);
      }
    }
  }, 60_000);
});

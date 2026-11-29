import { describe, expect, it } from "vitest";

import { behaviourElements, graphElements, machineElements, rootElements, rootMachine } from "./graph.js";

describe("graphElements", () => {
  it("contracts folded modules into their nearest visible parents", () => {
    const workspace = {
      modules: [
        module("sample", false),
        module("sample::internal", true),
        module("sample::render_api", false),
        module("sample::render_api::interface", true),
        module("sample::render_api::interface::details", false),
      ],
      edges: [
        edge("sample", "sample::render_api"),
        edge("sample::internal", "sample::render_api"),
        edge("sample::render_api", "sample::render_api::interface"),
        edge("sample::render_api::interface", "sample::render_api::interface::details"),
      ],
    };

    const elements = graphElements(workspace);
    const nodes = elements
      .filter((element) => element.data.item)
      .map((element) => element.data.item);
    const edges = elements
      .filter((element) => element.data.source)
      .map((element) => [element.data.source, element.data.target]);

    expect(nodes).toEqual([
      "sample",
      "sample::render_api",
      "sample::render_api::interface::details",
    ]);
    expect(edges).toEqual([
      ["sample", "sample::render_api"],
      ["sample::render_api", "sample::render_api::interface::details"],
    ]);
  });

  it("folds configured modules transitively", () => {
    const workspace = {
      modules: [module("sample", false), module("sample::internal", true), module("sample::internal::interface", true)],
      edges: [edge("sample::internal::interface", "sample")],
    };

    const elements = graphElements(workspace);
    expect(elements.filter((element) => element.data.item)).toHaveLength(1);
    expect(elements.filter((element) => element.data.source)).toHaveLength(0);
  });

  it("keeps crate roots and their edges alongside visible children", () => {
    const workspace = {
      modules: [module("engine", false), module("engine::render", false)],
      edges: [edge("engine", "engine::render"), edge("engine::render", "engine")],
    };

    const elements = graphElements(workspace);
    const container = elements.find((element) => element.data.id === "__crate__engine");
    const nodes = elements
      .filter((element) => element.data.item)
      .map((element) => element.data.item);
    const edges = elements
      .filter((element) => element.data.source)
      .map((element) => [element.data.source, element.data.target]);

    expect(container.data.item).toBeUndefined();
    expect(nodes).toEqual(["engine", "engine::render"]);
    expect(edges).toEqual([
      ["engine", "engine::render"],
      ["engine::render", "engine"],
    ]);
  });

  it("keeps binary crate roots visible", () => {
    const elements = graphElements({ modules: [module("app", false)], edges: [] });
    expect(
      elements
        .filter((element) => element.data.item)
        .map((element) => element.data.item),
    ).toEqual(["app"]);
  });

  it("keeps a library crate root when folding leaves its crate empty", () => {
    const workspace = {
      modules: [
        module("renderer_wgpu", false),
        module("renderer_wgpu::interface", true),
        module("renderer_wgpu::internal", true),
      ],
      edges: [
        edge("renderer_wgpu", "renderer_wgpu::interface"),
        edge("renderer_wgpu::internal", "renderer_wgpu"),
      ],
    };

    const elements = graphElements(workspace);
    expect(
      elements
        .filter((element) => element.data.item)
        .map((element) => element.data.item),
    ).toEqual(["renderer_wgpu"]);
    expect(elements.filter((element) => element.data.source)).toHaveLength(0);
  });
});

describe("graphElements and crate roots", () => {
  const rust = (id) => ({ ...module(id, false), language: "rust" });

  it("leaves out a crate root that nothing links, unless it is all its crate shows or it changed", () => {
    const workspace = { modules: [rust("maths"), rust("maths::vector"), rust("maths::matrix"), rust("solo"), rust("app")], edges: [edge("app", "maths::vector"), edge("maths::matrix", "maths::vector")] };
    const ids = (elements) => elements.filter((element) => element.data.item).map((element) => element.data.item);
    expect(ids(graphElements(workspace))).toEqual(["maths::vector", "maths::matrix", "solo", "app"]);
    expect(ids(graphElements(workspace, { modules: { maths: "modified" } }))).toContain("maths");
    const used = { ...workspace, edges: [...workspace.edges, edge("app", "maths")] };
    expect(ids(graphElements(used))).toContain("maths");
  });
});

describe("graphElements with changes since the last commit", () => {
  it("marks added and modified modules, folds changes into their node, and draws removed ones", () => {
    const workspace = {
      modules: [module("app", false), module("app::fresh", false), module("app::engine", false), module("app::engine::inner", true)],
      edges: [edge("app", "app::engine")],
    };
    const changes = {
      staged: ["app::fresh"],
      modules: { "app::fresh": "added", "app::engine::inner": "modified" },
      removed: [module("app::old", false), module("app::engine::gone", true)],
      removed_edges: [edge("app::old", "app::engine"), edge("app::old", "app::elsewhere")],
    };
    const elements = graphElements(workspace, changes);
    const change = (id) => elements.find((element) => element.data.id === id)?.data.change;
    expect(change("app::fresh")).toBe("added");
    expect(change("app::engine")).toBe("modified");
    expect(change("app")).toBeUndefined();
    const staged = (id) => Boolean(elements.find((element) => element.data.id === id)?.data.staged);
    expect([staged("app::fresh"), staged("app::engine")]).toEqual([true, false]);
    expect(change("app::old")).toBe("removed");
    expect(elements.find((element) => element.data.id === "app::old").data.item).toBeUndefined();
    expect(elements.some((element) => element.data.id === "app::engine::gone")).toBe(false);
    const removedEdges = elements.filter((element) => element.data.source && element.data.change === "removed");
    expect(removedEdges.map((element) => [element.data.source, element.data.target])).toEqual([["app::old", "app::engine"]]);
  });
});

function module(id, folded) {
  return {
    id,
    name: id.split("::").at(-1),
    crate_name: id.split("::")[0],
    path: `${id}.rs`,
    folded,
  };
}

function edge(source, target) {
  return { source, target };
}

describe("behaviourElements", () => {
  const spec = (path, participants = []) => ({ path, summary: "", participants, messages: [] });
  const module = (id, specs = {}) => ({
    id,
    crate_name: id.split("::")[0],
    name: id.split("::").at(-1),
    language: "rust",
    path: `${id}.rs`,
    state_models: specs.state_models ?? [],
    oracles: specs.oracles ?? [],
  });
  const workspace = {
    modules: [
      module("app"),
      module("app::watch", { state_models: [spec("src/watch/quint/debounce.qnt")] }),
      module("app::server", { oracles: [spec("src/server/oracle/Paths.lean")], state_models: [
        spec("src/server/quint/saving.qnt", [
          { role: "page", modules: ["web::sync"], boundary: null },
          { role: "server", modules: ["app::server"], boundary: null },
          { role: "watcher", modules: ["app::watch"], boundary: null },
          { role: "disk", modules: [], boundary: "the file" },
          { role: "ghost", modules: ["app::gone"], boundary: null },
          { role: "reader", modules: ["web::sync"], boundary: null },
        ]),
      ] }),
      module("app::glue"),
      module("app::analysis", { oracles: [spec("src/analysis/oracle/Workspace.lean")] }),
      module("app::cfg", { oracles: [spec("src/analysis/cfg/oracle/Cfg.lean")] }),
      module("app::lonely", { oracles: [spec("src/lonely/oracle/Lonely.lean")] }),
      module("web::sync"),
      module("web::page"),
    ],
    edges: [
      edge("app", "app::server"),
      edge("app::server", "app::glue"),
      edge("app::glue", "app::analysis"),
      edge("app::glue", "app::watch"),
      edge("app::analysis", "app::cfg"),
      edge("app::analysis", "app::glue"),
      edge("web::page", "web::sync"),
    ],
  };
  const elements = behaviourElements(workspace);
  const byId = Object.fromEntries(elements.map((element) => [element.data.id, element.data]));
  const uses = elements.filter((element) => element.data.uses).map((element) => [element.data.source, element.data.target]);

  it("maps machines, protocols, computations, participants and the boundary, and no other modules", () => {
    expect(byId["machine:src/watch/quint/debounce.qnt"]).toMatchObject({ kind: "machine", label: "debounce" });
    expect(byId["protocol:src/server/quint/saving.qnt"]).toMatchObject({ kind: "protocol", label: "saving" });
    expect(byId["oracle:src/server/oracle/Paths.lean"]).toMatchObject({ kind: "computation", label: "Paths\nserver" });
    expect(byId["web::sync"]).toMatchObject({ kind: "participant" });
    expect(byId["boundary:the file"]).toMatchObject({ kind: "boundary" });
    expect(byId.app).toBeUndefined();
    expect(byId["app::glue"]).toBeUndefined();
    expect(byId["web::page"]).toBeUndefined();
  });

  it("links a protocol to each participant, through a machine modelled beside one", () => {
    const targets = elements
      .filter((element) => element.data.source === "protocol:src/server/quint/saving.qnt")
      .map((element) => [element.data.label, element.data.target]);
    expect(targets).toEqual([
      ["page, reader", "web::sync"],
      ["server", "app::server"],
      ["watcher", "machine:src/watch/quint/debounce.qnt"],
      ["disk", "boundary:the file"],
    ]);
  });

  it("links uses through modules with no node, stopping at the first module with one", () => {
    expect(uses).toEqual(expect.arrayContaining([
      ["app::server", "oracle:src/server/oracle/Paths.lean"],
      ["app::server", "machine:src/watch/quint/debounce.qnt"],
      ["app::server", "oracle:src/analysis/oracle/Workspace.lean"],
      ["oracle:src/analysis/oracle/Workspace.lean", "oracle:src/analysis/cfg/oracle/Cfg.lean"],
      ["oracle:src/analysis/oracle/Workspace.lean", "machine:src/watch/quint/debounce.qnt"],
    ]));
    expect(uses).toHaveLength(5);
  });

  it("sets apart what nothing links", () => {
    expect(byId["oracle:src/lonely/oracle/Lonely.lean"]).toMatchObject({ parent: "__unlinked__" });
    expect(byId.__unlinked__).toMatchObject({ box: true });
    expect(byId["app::server"].parent).toBeUndefined();
  });
});

describe("state machines", () => {
  // Children by path, or as `{ path, state }` for one that lives in a state.
  const machine = (states, initial, transitions, children = []) => ({
    states, initial, transitions, children: children.map((child) => (typeof child === "string" ? { path: child, state: null } : child)),
  });
  const spec = (path, machineSpec) => ({ path, summary: "", participants: [], messages: [], imports: [], machine: machineSpec });
  const workspace = {
    modules: [
      {
        id: "app", crate_name: "app", name: "app", language: "rust", path: "app.rs", oracles: [],
        state_models: [
          spec("app/quint/event_loop.qnt", machine(["Suspended", "Running"], "Suspended", [
            { from: "Suspended", to: "Running", event: "resumed" },
            { from: "Running", to: "Running", event: "resized" },
            { from: "Running", to: "Running", event: "redrawRequested" },
          ], ["app/quint/window.qnt"])),
          spec("app/quint/window.qnt", machine(["NotCreated", "Normal"], "NotCreated", [])),
        ],
      },
    ],
    edges: [],
  };

  it("draws a contained machine inside its container", () => {
    const elements = behaviourElements(workspace);
    const window = elements.find((element) => element.data.id === "machine:app/quint/window.qnt");
    expect(window.data.parent).toBe("machine:app/quint/event_loop.qnt");
    expect(elements.find((element) => element.data.id === "machine:app/quint/event_loop.qnt").data.parent).toBeUndefined();
  });

  it("draws no uses lines between machines nested together, and shows their changes", () => {
    const nested = {
      modules: [
        ...workspace.modules,
        {
          id: "engine", crate_name: "engine", name: "engine", language: "rust", path: "engine.rs", oracles: [],
          state_models: [spec("engine/quint/engine.qnt", machine(["Ready"], "Ready", []))],
        },
      ],
      edges: [{ source: "app", target: "engine" }],
    };
    nested.modules[0] = {
      ...nested.modules[0],
      state_models: nested.modules[0].state_models.map((model) => model.path.endsWith("event_loop.qnt")
        ? { ...model, machine: { ...model.machine, children: [{ path: "app/quint/window.qnt", state: null }, { path: "engine/quint/engine.qnt", state: null }] } }
        : model),
    };
    const changes = {
      specs: { "engine/quint/engine.qnt": "modified" },
      removed_specs: [{ module: "app", spec: spec("app/quint/old.qnt", machine(["A"], "A", [])) }],
    };
    const elements = behaviourElements(nested, changes);
    expect(elements.filter((element) => element.data.uses)).toEqual([]);
    expect(elements.find((element) => element.data.id === "machine:engine/quint/engine.qnt").data.change).toBe("modified");
    const ghost = elements.find((element) => element.data.id === "machine:app/quint/old.qnt");
    expect(ghost.data.change).toBe("removed");
    expect(ghost.data.item).toBeUndefined();
  });

  it("shows a codebase whose machines sit inside one as that machine alone", () => {
    expect(rootMachine(workspace)).toBe("app/quint/event_loop.qnt");
    expect(rootElements(workspace, "app/quint/event_loop.qnt").map((element) => element.data)).toMatchObject([
      { id: "machine:app/quint/event_loop.qnt", kind: "machine", label: "event_loop", module: "app" },
    ]);
  });

  it("draws a contained machine as a box in the state it lives in, or beside the states", () => {
    const living = {
      ...workspace,
      modules: [{
        ...workspace.modules[0],
        state_models: [
          spec("app/quint/event_loop.qnt", machine(["Suspended", "Running"], "Suspended", [], [{ path: "app/quint/window.qnt", state: "Running" }, "app/quint/clock.qnt"])),
          spec("app/quint/window.qnt", machine(["NotCreated"], "NotCreated", [])),
          spec("app/quint/clock.qnt", machine(["Ticking"], "Ticking", [])),
        ],
      }],
    };
    const elements = machineElements(living, "app/quint/event_loop.qnt");
    const box = (path) => elements.find((element) => element.data.id === `machine:${path}`)?.data;
    expect(box("app/quint/window.qnt")).toMatchObject({ kind: "machine", label: "window", parent: "state:Running", module: "app" });
    expect(box("app/quint/clock.qnt").parent).toBe("frame:app/quint/event_loop.qnt");
    // Asked to, a machine living in a state is shown open there instead.
    const window = living.modules[0].state_models[0].machine.children[0];
    window.triggers = {};
    const opened = machineElements(living, "app/quint/event_loop.qnt", { "app/quint/window.qnt": "open" });
    expect(opened.find((element) => element.data.id === "region:app/quint/window.qnt")?.data.parent).toBe("state:Running");
    expect(opened.some((element) => element.data.id === "machine:app/quint/window.qnt")).toBe(false);
  });

  it("starts each machine from the transition creating it, through a fork bar", () => {
    const living = {
      ...workspace,
      modules: [{
        ...workspace.modules[0],
        state_models: [
          spec("app/quint/event_loop.qnt", machine(["Suspended", "Running"], "Suspended", [
            { from: "Suspended", to: "Running", event: "resumed" },
          ], [
            { path: "app/quint/window.qnt", state: "Running", created_by: [{ from: "Suspended", to: "Running", event: "resumed" }] },
            { path: "app/quint/clock.qnt", state: null, created_by: [] },
          ])),
          spec("app/quint/window.qnt", machine(["NotCreated"], "NotCreated", [])),
          spec("app/quint/clock.qnt", machine(["Ticking"], "Ticking", [])),
        ],
      }],
    };
    const arrows = machineElements(living, "app/quint/event_loop.qnt")
      .filter((element) => element.data.source)
      .map((element) => [element.data.source, element.data.target, element.data.label ?? ""]);
    // The window lives in Running, so entering it enters Running: one arrow.
    expect(arrows).toHaveLength(4);
    expect(arrows).toEqual(expect.arrayContaining([
      ["__start__", "fork:start", ""],
      ["fork:start", "state:Suspended", ""],
      ["fork:start", "machine:app/quint/clock.qnt", ""],
      ["state:Suspended", "machine:app/quint/window.qnt", "resumed"],
    ]));
  });

  it("draws a machine that starts with its owner as a region, moved by the owner's events", () => {
    const frame = machine(["Idle", "Acquired"], "Idle", [{ from: "Idle", to: "Acquired", event: "acquire" }], [{
      path: "app/quint/binding.qnt", state: null, created_by: [],
      triggers: { bind: ["acquire"], create: ["create"], keep: ["render"] },
    }]);
    const binding = machine(["Unbound", "Bound"], "Unbound", [
      { from: "Unbound", to: "Bound", event: "bind" },
      { from: "Bound", to: "Unbound", event: "create" },
      { from: "Bound", to: "Bound", event: "unused" },
    ]);
    const living = { ...workspace, modules: [{ ...workspace.modules[0], state_models: [spec("app/quint/frame.qnt", frame), spec("app/quint/binding.qnt", binding)] }] };
    const elements = machineElements(living, "app/quint/frame.qnt");
    const data = (elementId) => elements.find((element) => element.data.id === elementId)?.data;
    expect(data("region:app/quint/frame.qnt")).toMatchObject({ kind: "region", label: "frame" });
    expect(data("state:Idle").parent).toBe("region:app/quint/frame.qnt");
    expect(data("region:app/quint/binding.qnt")).toMatchObject({ kind: "region", label: "binding", path: "app/quint/binding.qnt" });
    expect(data("machine:app/quint/binding.qnt")).toBeUndefined();
    expect(data("app/quint/binding.qnt#Bound").parent).toBe("region:app/quint/binding.qnt");
    // One start dot, forking into the machine's initial state and the region's.
    const starts = elements.filter((element) => element.data.source === "fork:start").map((element) => element.data.target);
    expect(starts).toEqual(["state:Idle", "app/quint/binding.qnt#Unbound"]);
    const arrows = elements.filter((element) => element.data.transition && !element.data.id.includes("fork:start")).map((element) => [element.data.source, element.data.target, element.data.label, element.data.events]);
    expect(arrows).toEqual([
      ["state:Idle", "state:Acquired", "acquire", ["acquire"]],
      ["app/quint/binding.qnt#Unbound", "app/quint/binding.qnt#Bound", "acquire", ["acquire"]],
      ["app/quint/binding.qnt#Bound", "app/quint/binding.qnt#Unbound", "create", ["create"]],
    ]);
  });

  it("frames a diagram as its machine, and opens what a machine with no states holds", () => {
    const binding = { path: "app/quint/binding.qnt", state: null, created_by: [], triggers: { bind: ["acquire"] } };
    const models = [
      spec("app/quint/engine.qnt", machine([], null, [], [{ path: "app/quint/renderer.qnt", state: null, created_by: [], triggers: { acquire: ["renderAcquired"] } }])),
      spec("app/quint/renderer.qnt", machine([], null, [], [{ path: "app/quint/graph.qnt", state: null, created_by: [], triggers: { acquire: ["acquire"] } }])),
      spec("app/quint/graph.qnt", machine(["Idle", "Acquired"], "Idle", [{ from: "Idle", to: "Acquired", event: "acquire" }], [binding])),
      spec("app/quint/binding.qnt", machine(["Unbound", "Bound"], "Unbound", [{ from: "Unbound", to: "Bound", event: "bind" }])),
    ];
    const living = { ...workspace, modules: [{ ...workspace.modules[0], state_models: models }] };
    const elements = machineElements(living, "app/quint/engine.qnt");
    const data = (elementId) => elements.find((element) => element.data.id === elementId)?.data;
    expect(data("frame:app/quint/engine.qnt")).toMatchObject({ kind: "frame", label: "stm engine" });
    // The container with no states is opened, and so is everything down to the binding.
    expect(data("region:app/quint/renderer.qnt").parent).toBe("frame:app/quint/engine.qnt");
    expect(data("region:app/quint/graph.qnt").parent).toBe("region:app/quint/renderer.qnt");
    expect(data("region:app/quint/binding.qnt").parent).toBe("region:app/quint/graph.qnt");
    // Arrows are labelled with the engine's own events, through every level.
    const label = (source) => elements.find((element) => element.data.source === source && element.data.transition)?.data.label;
    expect(label("app/quint/graph.qnt#Idle")).toBe("renderAcquired");
    const arrow = (source) => elements.find((element) => element.data.source === source && element.data.transition)?.data;
    expect(arrow("app/quint/binding.qnt#Unbound").chains).toEqual({ renderAcquired: [["renderer.acquire", "graph.acquire", "binding.bind"]] });
    expect(arrow("app/quint/binding.qnt#Unbound").steps).toEqual(["renderAcquired", "renderer.acquire", "graph.acquire", "binding.bind"]);
    // Shown as a box when asked, with how many states it has.
    const closed = machineElements(living, "app/quint/engine.qnt", { "app/quint/graph.qnt": "closed" });
    expect(closed.find((element) => element.data.id === "machine:app/quint/graph.qnt").data.label).toBe("graph");
    expect(closed.some((element) => element.data.id === "region:app/quint/binding.qnt")).toBe(false);
  });

  it("draws each set of a machine's states in a region of its own, all started together", () => {
    const window = {
      ...machine(["Normal", "Minimised", "Focused", "Unfocused"], "Normal", [
        { from: "Normal", to: "Minimised", event: "minimise" },
        { from: "Unfocused", to: "Focused", event: "click" },
      ]),
      regions: [
        { variable: "size", states: ["Normal", "Minimised"], initial: "Normal" },
        { variable: "focus", states: ["Focused", "Unfocused"], initial: "Unfocused" },
      ],
    };
    const living = { ...workspace, modules: [{ ...workspace.modules[0], state_models: [spec("app/quint/window.qnt", window)] }] };
    const elements = machineElements(living, "app/quint/window.qnt");
    const data = (elementId) => elements.find((element) => element.data.id === elementId)?.data;
    expect(data("sets:app/quint/window.qnt:size")).toMatchObject({ kind: "region", label: "size" });
    expect(data("state:Minimised").parent).toBe("sets:app/quint/window.qnt:size");
    expect(data("state:Focused").parent).toBe("sets:app/quint/window.qnt:focus");
    expect(data("state:Unfocused").initial).toBe(true);
    const starts = elements.filter((element) => element.data.source === "fork:start").map((element) => element.data.target);
    expect(starts).toEqual(["state:Normal", "state:Unfocused"]);
  });

  it("draws data flowing between machines as dashed arrows between what shows them", () => {
    const models = [
      spec("app/quint/engine.qnt", machine([], null, [], [
        { path: "app/quint/window.qnt", state: null, created_by: [], triggers: {} },
        { path: "app/quint/renderer.qnt", state: null, created_by: [], triggers: {} },
      ])),
      spec("app/quint/window.qnt", { ...machine([], null, []), data: [{ name: "windowId", kind: "int" }] }),
      spec("app/quint/renderer.qnt", {
        ...machine(["Idle"], "Idle", []),
        inputs: [{ from: "app/quint/window.qnt", member: "windowId", variable: "surfaceWindow" }],
      }),
    ];
    const living = { ...workspace, modules: [{ ...workspace.modules[0], state_models: models }] };
    const flow = machineElements(living, "app/quint/engine.qnt").find((element) => element.data.flow)?.data;
    expect(flow).toMatchObject({ source: "machine:app/quint/window.qnt", target: "region:app/quint/renderer.qnt", label: "windowId → surfaceWindow" });
  });

  it("labels an arrow with its first two events and how many more there are", () => {
    const busy = machine(["On"], "On", ["a", "b", "c", "d"].map((event) => ({ from: "On", to: "On", event })));
    const living = { ...workspace, modules: [{ ...workspace.modules[0], state_models: [spec("app/quint/busy.qnt", busy)] }] };
    const loop = machineElements(living, "app/quint/busy.qnt").find((element) => element.data.id === "On -> On").data;
    expect(loop.label).toBe("a\nb\n+2 more");
    expect(loop.events).toEqual(["a", "b", "c", "d"]);
  });

  it("draws a machine's states, its initial state, and one arrow per pair of states", () => {
    const elements = machineElements(workspace, "app/quint/event_loop.qnt");
    expect(elements.filter((element) => element.data.kind === "state").map((element) => [element.data.label, Boolean(element.data.initial)]))
      .toEqual([["Suspended", true], ["Running", false]]);
    const arrows = elements.filter((element) => element.data.transition).map((element) => [element.data.source, element.data.target, element.data.label]);
    expect(arrows).toEqual([
      ["state:Suspended", "state:Running", "resumed"],
      ["state:Running", "state:Running", "resized\nredrawRequested"],
    ]);
    expect(elements.some((element) => element.data.source === "__start__" && element.data.target === "state:Suspended")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";

import { behaviourElements, behaviourPositions, graphElements } from "./graph.js";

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

function module(id, folded) {
  return {
    id,
    name: id.split("::").at(-1),
    crate_name: id.split("::")[0],
    file_backed: true,
    folded,
  };
}

function edge(source, target) {
  return { source, target };
}

describe("behaviourElements", () => {
  const spec = (path, participants = []) => ({ path, summary: "", participants, messages: [] });
  const workspace = {
    modules: [
      { id: "app", crate_name: "app", name: "app", language: "rust", file_backed: true, state_models: [], oracles: [] },
      { id: "app::watch", crate_name: "app", name: "watch", language: "rust", file_backed: true, state_models: [spec("src/watch/quint/debounce.qnt")], oracles: [] },
      { id: "app::server", crate_name: "app", name: "server", language: "rust", file_backed: true, oracles: [spec("src/server/oracle/Paths.lean")], state_models: [
        spec("src/server/quint/saving.qnt", [
          { role: "page", modules: ["web::sync"], boundary: null },
          { role: "server", modules: ["app::server"], boundary: null },
          { role: "watcher", modules: ["app::watch"], boundary: null },
          { role: "disk", modules: [], boundary: "the file" },
          { role: "ghost", modules: ["app::gone"], boundary: null },
          { role: "reader", modules: ["web::sync"], boundary: null },
        ]),
      ] },
      { id: "web::sync", crate_name: "web", name: "sync", language: "javascript", file_backed: true, state_models: [], oracles: [] },
      { id: "web::page", crate_name: "web", name: "page", language: "javascript", file_backed: true, state_models: [], oracles: [] },
    ],
    edges: [],
  };
  const elements = behaviourElements(workspace);
  const byId = Object.fromEntries(elements.map((element) => [element.data.id, element.data]));

  it("maps machines, protocols, computations, participants and the boundary", () => {
    expect(byId["machine:src/watch/quint/debounce.qnt"]).toMatchObject({ kind: "machine", parent: "__crate__app" });
    expect(byId["protocol:src/server/quint/saving.qnt"]).toMatchObject({ kind: "protocol", label: "saving" });
    expect(byId["oracle:src/server/oracle/Paths.lean"]).toMatchObject({ kind: "computation", label: "Paths" });
    expect(byId["web::sync"]).toMatchObject({ kind: "participant", parent: "__crate__web" });
    expect(byId["web::page"]).toMatchObject({ kind: "unspecified" });
    expect(byId["boundary:the file"]).toMatchObject({ kind: "boundary", parent: "__boundary__" });
    expect(byId.__boundary__).toMatchObject({ box: true });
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

  it("lays boxes out side by side, the boundary last, and protocols above their participants", () => {
    const positions = behaviourPositions(elements);
    const x = (id) => positions[id].x;
    expect(Math.max(x("app"), x("app::server"))).toBeLessThan(Math.min(x("web::sync"), x("web::page")));
    expect(x("boundary:the file")).toBeGreaterThan(x("web::page"));
    const protocol = positions["protocol:src/server/quint/saving.qnt"];
    expect(protocol.y).toBeLessThan(Math.min(...Object.values(positions).filter((position) => position !== protocol).map((position) => position.y)));
    const ends = ["web::sync", "app::server", "machine:src/watch/quint/debounce.qnt", "boundary:the file"].map(x);
    expect(protocol.x).toBeCloseTo(ends.reduce((sum, end) => sum + end, 0) / ends.length);
  });
});

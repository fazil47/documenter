function parentModule(id) {
  const separator = id.lastIndexOf("::");
  return separator < 0 ? id : id.slice(0, separator);
}

function visibleNode(id, folded) {
  let current = id;
  while (folded.has(current)) current = parentModule(current);
  return current;
}

// The module whose node shows module `id` in the module graph: itself, or the
// nearest parent it is folded into.
export function shownModule(workspace, id) {
  return visibleNode(id, new Set(workspace.modules.filter((module) => module.folded).map((module) => module.id)));
}

export function graphElements(workspace) {
  const folded = new Set(
    workspace.modules.filter((module) => module.folded).map((module) => module.id),
  );
  const visibleModules = workspace.modules.filter(
    (module) => !folded.has(module.id),
  );
  // Each Rust crate or JavaScript package is a box, labelled with its language.
  const languages = new Map(workspace.modules.map((module) => [module.crate_name, module.language]));
  const parents = [...languages].map(([name, language]) => ({
    data: { id: `__crate__${name}`, label: name, box: true, language },
  }));
  const modules = visibleModules.map((module) => ({
    data: {
      id: module.id,
      item: module.id,
      label: module.id === module.crate_name
        ? (module.language === "javascript" ? "package root" : "crate root")
        : module.name,
      parent: `__crate__${module.crate_name}`,
      fileBacked: module.file_backed,
    },
  }));
  const pairs = new Set();
  for (const edge of workspace.edges) {
    const source = visibleNode(edge.source, folded);
    const target = visibleNode(edge.target, folded);
    if (source !== target) pairs.add(`${source}\0${target}`);
  }
  const edges = [...pairs].map((pair, index) => {
    const [source, target] = pair.split("\0");
    return { data: { id: `edge-${index}`, source, target } };
  });
  return [...parents, ...modules, ...edges];
}

const stem = (path) => path.split("/").pop().replace(/\.[^.]+$/u, "");

// The behaviour map, over the same crate and package boxes. Each box holds its
// state machines (state models without participants, named by their model and
// module), its computations (Lean oracles), the modules that take part in a
// protocol, and its other modules, which nothing specifies. A protocol (a
// state model with participants) is a node outside the boxes, linked to each
// participant: a module, the machine modelled beside it if it has one (its
// first, if several), or something outside the workspace, in a boundary box.
// Folded modules that nothing specifies are left out, as in the module graph.
export function behaviourElements(workspace) {
  const languages = new Map(workspace.modules.map((module) => [module.crate_name, module.language]));
  const boxes = [...languages].map(([name, language]) => ({
    data: { id: `__crate__${name}`, label: name, box: true, language },
  }));
  const parentOf = (module) => `__crate__${module.crate_name}`;
  const nodes = [];
  const machines = new Map();
  for (const module of workspace.modules) {
    for (const spec of module.state_models.filter((model) => model.participants.length === 0)) {
      const id = `machine:${spec.path}`;
      if (!machines.has(module.id)) machines.set(module.id, id);
      nodes.push({ data: { id, item: id, kind: "machine", label: `${stem(spec.path)}\n${module.name}`, module: module.id, path: spec.path, parent: parentOf(module), fileBacked: true } });
    }
    for (const oracle of module.oracles) {
      const id = `oracle:${oracle.path}`;
      nodes.push({ data: { id, item: id, kind: "computation", label: stem(oracle.path), module: module.id, path: oracle.path, parent: parentOf(module), fileBacked: true } });
    }
  }
  const participants = new Set();
  const boundary = new Map();
  // By id, so a participant in two roles gets one line naming both.
  const edges = new Map();
  for (const module of workspace.modules) {
    for (const spec of module.state_models.filter((model) => model.participants.length > 0)) {
      const id = `protocol:${spec.path}`;
      nodes.push({ data: { id, item: id, kind: "protocol", label: stem(spec.path).replaceAll("_", " "), module: module.id, path: spec.path, fileBacked: true } });
      for (const participant of spec.participants) {
        const targets = participant.boundary === null
          ? participant.modules.map((target) => machines.get(target) ?? target)
          : [`boundary:${participant.boundary}`];
        if (participant.boundary !== null) boundary.set(targets[0], participant.boundary);
        for (const target of participant.modules) if (!machines.has(target)) participants.add(target);
        for (const target of targets) {
          const edge = `${id} -> ${target}`;
          const roles = edges.get(edge)?.data.label;
          if (roles?.split(", ").includes(participant.role)) continue;
          edges.set(edge, { data: { id: edge, source: id, target, label: roles ? `${roles}, ${participant.role}` : participant.role, protocol: true } });
        }
      }
    }
  }
  for (const module of workspace.modules) {
    if (machines.has(module.id)) continue;
    const kind = participants.has(module.id) ? "participant" : "unspecified";
    const label = module.id === module.crate_name ? (module.language === "javascript" ? "package root" : "crate root") : module.name;
    // Modules with only computations show those; their own node would be empty.
    if (kind === "unspecified" && (module.oracles.length > 0 || module.folded)) continue;
    nodes.push({ data: { id: module.id, item: module.id, kind, label, parent: parentOf(module), fileBacked: module.file_backed } });
  }
  const boundaryBox = boundary.size > 0 ? [{ data: { id: "__boundary__", label: "boundary", box: true } }] : [];
  const actors = [...boundary].map(([id, label]) => ({ data: { id, item: id, kind: "boundary", label, parent: "__boundary__", fileBacked: true } }));
  // A participant that names no module would leave a dangling edge.
  const ids = new Set([...nodes, ...actors].map((node) => node.data.id));
  return [...boxes, ...boundaryBox, ...nodes, ...actors, ...[...edges.values()].filter((edge) => ids.has(edge.data.target))];
}

// Where the behaviour map's nodes go: each box a grid, side by side and the
// boundary last, its machines and protocol participants first, then its
// computations, then what nothing specifies; each protocol above the middle of
// its participants, higher where another protocol is already there. Positions
// are centres; boxes fit their children.
export function behaviourPositions(elements, { columns = 3, cellWidth = 210, cellHeight = 84, gap = 160 } = {}) {
  const rank = { machine: 0, participant: 0, boundary: 0, computation: 1, unspecified: 2 };
  const boxes = elements.filter((element) => element.data.box).map((element) => element.data.id);
  boxes.sort((a, b) => (a === "__boundary__") - (b === "__boundary__"));
  const positions = {};
  let left = 0;
  for (const box of boxes) {
    const children = elements
      .filter((element) => element.data.parent === box)
      .sort((a, b) => rank[a.data.kind] - rank[b.data.kind] || a.data.label.localeCompare(b.data.label));
    const width = box === "__boundary__" ? 1 : columns;
    children.forEach((child, index) => {
      positions[child.data.id] = {
        x: left + (index % width) * cellWidth + cellWidth / 2,
        y: Math.floor(index / width) * cellHeight + cellHeight / 2,
      };
    });
    left += Math.min(width, Math.max(children.length, 1)) * cellWidth + gap;
  }
  const placed = [];
  for (const protocol of elements.filter((element) => element.data.kind === "protocol")) {
    const ends = elements
      .filter((element) => element.data.source === protocol.data.id && positions[element.data.target])
      .map((element) => positions[element.data.target].x);
    const x = ends.length > 0 ? ends.reduce((sum, end) => sum + end, 0) / ends.length : 0;
    let y = -cellHeight * 1.5;
    while (placed.some((other) => Math.abs(other.x - x) < cellWidth && other.y === y)) y -= cellHeight;
    positions[protocol.data.id] = { x, y };
    placed.push({ x, y });
  }
  return positions;
}

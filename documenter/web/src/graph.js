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
// The id of the box a crate or package is drawn in.
export const boxId = (name) => `__crate__${name}`;

// The crate or package whose box `id` is, or null.
export const boxName = (id) => (id?.startsWith("__crate__") ? id.slice("__crate__".length) : null);

export function shownModule(workspace, id) {
  return visibleNode(id, new Set(workspace.modules.filter((module) => module.folded).map((module) => module.id)));
}

// Each module's change since the last commit, as its node shows it: `added`,
// `modified`, or for the last commit's modules that are gone, `removed`. A
// folded module's change shows on the node it is folded into, as modified.
function nodeChanges(changes, folded) {
  const shown = new Map();
  for (const [id, change] of Object.entries(changes?.modules ?? {})) {
    const node = visibleNode(id, folded);
    if (node === id) shown.set(id, change);
    else if (!shown.has(node)) shown.set(node, "modified");
  }
  return shown;
}

// The module graph, coloured by `changes` (see the server's `Changes`) when given.
export function graphElements(workspace, changes) {
  const folded = new Set(
    workspace.modules.filter((module) => module.folded).map((module) => module.id),
  );
  const visibleModules = workspace.modules.filter(
    (module) => !folded.has(module.id),
  );
  const changed = nodeChanges(changes, folded);
  // Removed modules that were folded into a module still here show as a change to it.
  const removed = [];
  for (const module of changes?.removed ?? []) {
    if (!module.folded) removed.push(module);
    else if (!changed.has(parentModule(module.id))) changed.set(parentModule(module.id), "modified");
  }
  // Each Rust crate or JavaScript package is a box, labelled with its language.
  const languages = new Map([...workspace.modules, ...removed].map((module) => [module.crate_name, module.language]));
  const parents = [...languages].map(([name, language]) => ({
    data: { id: boxId(name), label: name, box: true, language },
  }));
  const modules = visibleModules.map((module) => ({
    data: {
      id: module.id,
      item: module.id,
      label: module.id === module.crate_name
        ? (module.language === "javascript" ? "package root" : "crate root")
        : module.name,
      parent: boxId(module.crate_name),
      fileBacked: Boolean(module.path),
      ...(changed.has(module.id) && { change: changed.get(module.id) }),
    },
  }));
  // Not `item`s: a removed module has nothing to show in the sidebar.
  const ghosts = removed.map((module) => ({
    data: {
      id: module.id,
      label: module.id === module.crate_name ? "crate root" : module.name,
      parent: boxId(module.crate_name),
      fileBacked: Boolean(module.path),
      change: "removed",
    },
  }));
  const nodes = new Set([...modules, ...ghosts].map((node) => node.data.id));
  const pairs = new Map();
  const link = (edge, wasRemoved) => {
    const source = visibleNode(edge.source, folded);
    const target = visibleNode(edge.target, folded);
    const key = `${source}\0${target}`;
    if (source === target || !nodes.has(source) || !nodes.has(target) || pairs.has(key)) return;
    pairs.set(key, wasRemoved);
  };
  for (const edge of workspace.edges) link(edge, false);
  for (const edge of changes?.removed_edges ?? []) link(edge, true);
  const edges = [...pairs].map(([pair, wasRemoved], index) => {
    const [source, target] = pair.split("\0");
    return { data: { id: `edge-${index}`, source, target, ...(wasRemoved && { change: "removed" }) } };
  });
  return [...parents, ...modules, ...ghosts, ...edges];
}

const stem = (path) => path.split("/").pop().replace(/\.[^.]+$/u, "");

// The behaviour map: what does something, and what it works with. Its nodes are
// state machines (state models without participants, named by their model and
// module), protocols (state models with participants), computations (Lean
// oracles), the modules a protocol names that have no machine (shown through
// their machines if they have any), and what a protocol names outside the
// workspace. Protocols link to their participants, labelled by role. Uses link
// the rest, worked out from the module graph: a module's machines (or itself,
// as a participant) use another module's when its module reaches that one
// through modules with no node here, and its own module's computations; a module with only
// computations uses through each of them. Modules nothing specifies have no
// node, and nodes nothing links sit apart, in a box of their own.
export function behaviourElements(workspace) {
  const nodes = [];
  const machines = new Map();
  const computations = new Map();
  for (const module of workspace.modules) {
    for (const spec of module.state_models.filter((model) => model.participants.length === 0)) {
      const id = `machine:${spec.path}`;
      machines.set(module.id, [...(machines.get(module.id) ?? []), id]);
      // Named by its model, and by its module unless that has the same name.
      const label = stem(spec.path) === module.name ? module.name : `${stem(spec.path)}\n${module.name}`;
      nodes.push({ data: { id, item: id, kind: "machine", label, module: module.id, path: spec.path, fileBacked: true } });
    }
    for (const oracle of module.oracles) {
      const id = `oracle:${oracle.path}`;
      computations.set(module.id, [...(computations.get(module.id) ?? []), id]);
      nodes.push({ data: { id, item: id, kind: "computation", label: `${stem(oracle.path)}\n${module.name}`, module: module.id, path: oracle.path, fileBacked: true } });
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
          ? participant.modules.flatMap((target) => machines.get(target) ?? [target])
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
    if (!participants.has(module.id)) continue;
    const label = module.id === module.crate_name ? (module.language === "javascript" ? "package root" : "crate root") : module.name;
    nodes.push({ data: { id: module.id, item: module.id, kind: "participant", label, fileBacked: Boolean(module.path) } });
  }
  for (const [id, label] of boundary) nodes.push({ data: { id, item: id, kind: "boundary", label, fileBacked: true } });
  // A participant that names no module would leave a dangling edge.
  const ids = new Set(nodes.map((node) => node.data.id));
  for (const [id, edge] of edges) if (!ids.has(edge.data.target)) edges.delete(id);

  const actors = (module) => machines.get(module) ?? (participants.has(module) ? [module] : []);
  const ends = (module) => (actors(module).length > 0 ? actors(module) : computations.get(module) ?? []);
  const uses = (source, target) => {
    const id = `${source} uses ${target}`;
    if (source !== target) edges.set(id, { data: { id, source, target, uses: true } });
  };
  const next = new Map();
  for (const edge of workspace.edges) next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
  for (const home of workspace.modules.map((module) => module.id).filter((module) => ends(module).length > 0)) {
    for (const actor of actors(home)) for (const computation of computations.get(home) ?? []) uses(actor, computation);
    const seen = new Set([home]);
    const stack = [...(next.get(home) ?? [])];
    while (stack.length > 0) {
      const module = stack.pop();
      if (seen.has(module)) continue;
      seen.add(module);
      if (ends(module).length === 0) stack.push(...(next.get(module) ?? []));
      else for (const source of ends(home)) for (const target of ends(module)) uses(source, target);
    }
  }

  // A machine sits inside the machine that contains it, which needs no `uses`
  // line to either.
  const containers = machineContainers(workspace);
  const within = (id, ancestor) => {
    for (let current = containers.get(id); current; current = containers.get(current)) if (current === ancestor) return true;
    return false;
  };
  for (const node of nodes) {
    const container = node.data.kind === "machine" && containers.get(node.data.path);
    if (container) node.data.parent = `machine:${container}`;
  }
  for (const [id, edge] of edges) {
    if (!edge.data.uses) continue;
    const [source, target] = [edge.data.source, edge.data.target].map((end) => end.replace(/^machine:/u, ""));
    if (within(source, target) || within(target, source)) edges.delete(id);
  }

  const linked = new Set([...edges.values()].flatMap((edge) => [edge.data.source, edge.data.target]));
  for (const node of nodes) if (node.data.parent) linked.add(node.data.id).add(node.data.parent);
  const apart = nodes.filter((node) => !linked.has(node.data.id));
  for (const node of apart) node.data.parent = "__unlinked__";
  const box = apart.length > 0 ? [{ data: { id: "__unlinked__", label: "linked to nothing yet", box: true } }] : [];
  return [...box, ...nodes, ...edges.values()];
}

// Each machine's spec, by its path, with the module it is beside.
export function machineSpecs(workspace) {
  const specs = new Map();
  for (const module of workspace.modules) {
    for (const spec of module.state_models) if (spec.machine) specs.set(spec.path, { spec, module });
  }
  return specs;
}

// The machine containing each machine that is contained, by path.
export function machineContainers(workspace) {
  const containers = new Map();
  for (const [path, { spec }] of machineSpecs(workspace)) {
    for (const child of spec.machine.children) containers.set(child, path);
  }
  return containers;
}

// A machine's name: its model's file name.
export const machineName = (path) => stem(path);

// The state diagram of the machine at `path`: its states, a dot pointing at the
// initial one, and its transitions, each pair of states joined by one arrow
// labelled with every event that takes it.
export function machineElements(workspace, path) {
  const machine = machineSpecs(workspace).get(path)?.spec.machine;
  if (!machine) return [];
  const id = (state) => `state:${state}`;
  const nodes = machine.states.map((state) => ({
    data: { id: id(state), item: id(state), kind: "state", label: state, fileBacked: true, ...(state === machine.initial && { initial: true }) },
  }));
  const edges = new Map();
  for (const { from, to, event } of machine.transitions) {
    const key = `${from} -> ${to}`;
    const existing = edges.get(key);
    if (existing) existing.data.label += `\n${event}`;
    else edges.set(key, { data: { id: key, source: id(from), target: id(to), label: event, transition: true } });
  }
  const start = machine.initial
    ? [{ data: { id: "__start__", kind: "start" } }, { data: { id: "__start__ -> initial", source: "__start__", target: id(machine.initial) } }]
    : [];
  return [...start, ...nodes, ...edges.values()];
}

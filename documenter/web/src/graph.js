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
// Also the nodes whose changes are all staged.
function nodeChanges(changes, folded) {
  const shown = new Map();
  const staged = new Map();
  for (const [id, change] of Object.entries(changes?.modules ?? {})) {
    const node = visibleNode(id, folded);
    if (node === id) shown.set(id, change);
    else if (!shown.has(node)) shown.set(node, "modified");
    staged.set(node, (staged.get(node) ?? true) && (changes.staged ?? []).includes(id));
  }
  return [shown, new Set([...staged].filter(([, all]) => all).map(([node]) => node))];
}

// The module graph, coloured by `changes` (see the server's `Changes`) when given.
export function graphElements(workspace, changes) {
  const folded = new Set(
    workspace.modules.filter((module) => module.folded).map((module) => module.id),
  );
  const visibleModules = workspace.modules.filter(
    (module) => !folded.has(module.id),
  );
  const [changed, staged] = nodeChanges(changes, folded);
  // Removed modules that were folded into a module still here show as a change to it.
  const removed = [];
  for (const module of changes?.removed ?? []) {
    if (!module.folded) removed.push(module);
    else {
      if (!changed.has(parentModule(module.id))) changed.set(parentModule(module.id), "modified");
      staged.delete(parentModule(module.id));
    }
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
      ...(staged.has(module.id) && { staged: true }),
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
  // A Rust crate root that only declares its modules, with nothing depending on
  // it and it on nothing, says nothing the box does not: it is left out, unless
  // it is all its crate shows or it changed since the last commit.
  const linked = new Set(edges.flatMap((edge) => [edge.data.source, edge.data.target]));
  const shown = modules.filter((node) => {
    const module = visibleModules.find((candidate) => candidate.id === node.data.id);
    const bare = module.language === "rust" && module.id === module.crate_name && !linked.has(module.id) && !node.data.change;
    return !bare || !modules.some((other) => other !== node && other.data.parent === node.data.parent);
  });
  return [...parents, ...shown, ...ghosts, ...edges];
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
// node, and nodes nothing links sit apart, in a box of their own. With
// `changes` (see `graphElements`), each spec's node shows its change since the
// last commit, and specs the last commit has that are gone show as red ghosts.
export function behaviourElements(workspace, changes) {
  const nodes = [];
  const machines = new Map();
  const computations = new Map();
  for (const module of workspace.modules) {
    for (const spec of module.state_models.filter((model) => model.participants.length === 0)) {
      const id = `machine:${spec.path}`;
      machines.set(module.id, [...(machines.get(module.id) ?? []), id]);
      // Named by its model alone: its module is in the sidebar.
      const label = stem(spec.path);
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

  // A machine sits inside the machine that contains it. Machines nested
  // together get no `uses` lines between them: the nesting is how they relate,
  // and a line from the module graph would credit one machine with what its
  // module's other code uses.
  const containers = machineContainers(workspace);
  const root = (path) => {
    let current = path;
    while (containers.has(current)) current = containers.get(current);
    return current;
  };
  for (const node of nodes) {
    const container = node.data.kind === "machine" && containers.get(node.data.path);
    if (container) node.data.parent = `machine:${container}`;
  }
  const machinePath = (id) => (id.startsWith("machine:") ? id.slice("machine:".length) : null);
  for (const [id, edge] of edges) {
    const [source, target] = [machinePath(edge.data.source), machinePath(edge.data.target)];
    if (edge.data.uses && source && target && root(source) === root(target)) edges.delete(id);
  }

  const linked = new Set([...edges.values()].flatMap((edge) => [edge.data.source, edge.data.target]));
  for (const node of nodes) if (node.data.parent) linked.add(node.data.id).add(node.data.parent);
  const apart = nodes.filter((node) => !linked.has(node.data.id));
  for (const node of apart) node.data.parent = "__unlinked__";
  const box = apart.length > 0 ? [{ data: { id: "__unlinked__", label: "linked to nothing yet", box: true } }] : [];
  for (const node of nodes) {
    const change = node.data.path && changes?.specs?.[node.data.path];
    if (change) node.data.change = change;
    if (change && (changes.staged ?? []).includes(node.data.path)) node.data.staged = true;
  }
  return [...box, ...nodes, ...removedSpecs(changes), ...edges.values()];
}

// The last commit's specs that are gone, drawn as they were, in red, and a
// removed machine inside its removed container.
function removedSpecs(changes) {
  const removed = changes?.removed_specs ?? [];
  const kind = (spec) => (spec.path.endsWith(".lean") ? "computation" : spec.participants.length > 0 ? "protocol" : "machine");
  const prefix = { machine: "machine", protocol: "protocol", computation: "oracle" };
  const containers = new Map();
  for (const { spec } of removed) for (const child of spec.machine?.children ?? []) containers.set(child.path, spec.path);
  return removed.map(({ module, spec }) => {
    const name = module.split("::").at(-1);
    const label = kind(spec) === "protocol" ? stem(spec.path).replaceAll("_", " ")
      : kind(spec) === "machine" || stem(spec.path) === name ? stem(spec.path) : `${stem(spec.path)}\n${name}`;
    const container = containers.get(spec.path);
    return {
      data: {
        id: `${prefix[kind(spec)]}:${spec.path}`,
        kind: kind(spec),
        label,
        path: spec.path,
        change: "removed",
        fileBacked: true,
        ...(container && { parent: `machine:${container}` }),
      },
    };
  });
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
    for (const child of spec.machine.children) containers.set(child.path, path);
  }
  return containers;
}

// The machine every other machine is inside, if there is exactly one: the
// Behaviour view opens on its state diagram.
export function rootMachine(workspace) {
  const containers = machineContainers(workspace);
  const roots = [...machineSpecs(workspace).keys()].filter((path) => !containers.has(path));
  return roots.length === 1 ? roots[0] : null;
}

// The Behaviour view of a codebase whose machines all sit inside one: that
// machine alone, to open, in its changes' colours (see `behaviourElements`).
export function rootElements(workspace, path, changes) {
  const module = machineSpecs(workspace).get(path)?.module.id;
  const change = changes?.specs?.[path];
  return [{
    data: {
      id: `machine:${path}`,
      item: `machine:${path}`,
      kind: "machine",
      label: stem(path),
      module,
      path,
      fileBacked: true,
      ...(change && { change }),
      ...(change && (changes.staged ?? []).includes(path) && { staged: true }),
    },
  }];
}

// The machines from the outermost one down to `path`.
export function machineChain(workspace, path) {
  const containers = machineContainers(workspace);
  const chain = [path];
  while (containers.has(chain[0])) chain.unshift(containers.get(chain[0]));
  return chain;
}

// A machine's name: its model's file name.
export const machineName = (path) => stem(path);

// The state diagram of the machine at `path`: its states, a dot pointing at the
// initial one, and its transitions, each pair of states joined by one arrow
// labelled with every event that takes it. The machines it contains are boxes
// inside the state they live in, or beside its states when they belong to it as
// a whole, each opening its own diagram.
export function machineElements(workspace, path) {
  const specs = machineSpecs(workspace);
  const machine = specs.get(path)?.spec.machine;
  if (!machine) return [];
  const id = (state) => `state:${state}`;
  // Machines that start with this one and live through all its states run
  // beside it, as statecharts' parallel regions: drawn open, each in its
  // own region, with this machine's states in one more.
  const regions = machine.states.length === 0 ? [] : machine.children.filter((child) =>
    child.created_by?.length === 0 && child.triggers && specs.get(child.path)?.spec.machine?.states.length > 0);
  const own = regions.length > 0 ? { parent: `region:${path}` } : {};
  const nodes = machine.states.map((state) => ({
    data: { id: id(state), item: id(state), kind: "state", label: state, fileBacked: true, ...own, ...(state === machine.initial && { initial: true }) },
  }));
  if (regions.length > 0) nodes.unshift({ data: { id: `region:${path}`, item: `machine:${path}`, kind: "region", label: stem(path), fileBacked: true } });
  const order = [...new Set(machine.transitions.map((transition) => transition.event))];
  const regionArrows = regions.flatMap((child) => regionElements(child, specs.get(child.path).spec.machine, order));
  for (const child of machine.children.filter((child) => !regions.includes(child))) {
    const module = specs.get(child.path)?.module.id;
    nodes.push({
      data: {
        id: `machine:${child.path}`,
        item: `machine:${child.path}`,
        kind: "machine",
        label: stem(child.path),
        module,
        path: child.path,
        fileBacked: true,
        ...(child.state && { parent: id(child.state) }),
      },
    });
  }
  // Each child starts where its owner creates it: on the transitions that
  // do, or with the owner itself, an arrow into it from a fork bar when it
  // starts together with something else.
  const forks = new Map();
  const starting = [];
  for (const child of machine.children.filter((child) => !regions.includes(child))) {
    if (!child.created_by) continue;
    if (child.created_by.length === 0) starting.push(`machine:${child.path}`);
    for (const { from, to, event } of child.created_by) {
      const key = `${from} -> ${to} / ${event}`;
      if (!forks.has(key)) forks.set(key, { from, to, event, children: [] });
      forks.get(key).children.push(`machine:${child.path}`);
    }
  }
  const edges = new Map();
  for (const { from, to, event } of machine.transitions) {
    if (forks.has(`${from} -> ${to} / ${event}`)) continue;
    const key = `${from} -> ${to}`;
    if (!edges.has(key)) edges.set(key, { data: { id: key, source: id(from), target: id(to), events: [], transition: true } });
    // An event with several guards between the same two states is one line.
    const { events } = edges.get(key).data;
    if (!events.includes(event)) events.push(event);
  }
  const arrows = [...edges.values()].map(({ data }) => ({ data: { ...data, label: data.events.join("\n") } }));
  const fork = (forkId, source, label, targets) => [
    { data: { id: forkId, kind: "fork" } },
    { data: { id: `${source} -> ${forkId}`, source, target: forkId, transition: true, label } },
    ...targets.map((target) => ({ data: { id: `${forkId} -> ${target}`, source: forkId, target, transition: true, label: "" } })),
  ];
  for (const [key, { from, to, event, children }] of forks) {
    arrows.push(...fork(`fork:${key}`, id(from), event, [id(to), ...children]));
  }
  const firsts = [...(machine.initial ? [id(machine.initial)] : []), ...starting];
  const start = firsts.length === 0 ? [] : [{ data: { id: "__start__", kind: "start", ...(machine.initial && own) } }];
  if (firsts.length === 1) start.push({ data: { id: "__start__ -> initial", source: "__start__", target: firsts[0] } });
  if (firsts.length > 1) start.push(...fork("fork:start", "__start__", "", firsts));
  return [...start, ...nodes, ...arrows, ...regionArrows];
}

// A machine running beside its owner, as a region of the owner's diagram: its
// states, and each transition labelled with the owner's events that cause it,
// then, where its own action has another name, that action (`/ action`), as
// UML writes a transition's effect. `order` is the owner's events in order.
function regionElements(child, machine, order) {
  const region = `region:${child.path}`;
  const id = (state) => `${child.path}#${state}`;
  const elements = [
    { data: { id: region, item: `machine:${child.path}`, kind: "region", label: stem(child.path), path: child.path, fileBacked: true } },
    ...(machine.initial ? [{ data: { id: `${region} start`, kind: "start", parent: region } }] : []),
    // Its states select the machine: their own details are in its diagram.
    ...machine.states.map((state) => ({
      data: { id: id(state), item: `machine:${child.path}`, kind: "state", label: state, parent: region, fileBacked: true, ...(state === machine.initial && { initial: true }) },
    })),
  ];
  if (machine.initial) {
    elements.push({ data: { id: `${region} start -> initial`, source: `${region} start`, target: id(machine.initial) } });
  }
  const edges = new Map();
  for (const { from, to, event } of machine.transitions) {
    const causes = [...(child.triggers[event] ?? [])].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (causes.length === 0) continue;
    const key = `${region} ${from} -> ${to}`;
    if (!edges.has(key)) edges.set(key, { data: { id: key, source: id(from), target: id(to), events: [], lines: [], transition: true } });
    const { data } = edges.get(key);
    const line = causes.length === 1 && causes[0] === event ? event : `${causes.join("\n")}\n/ ${event}`;
    if (!data.lines.includes(line)) data.lines.push(line);
    for (const cause of causes) if (!data.events.includes(cause)) data.events.push(cause);
  }
  return [...elements, ...[...edges.values()].map(({ data: { lines, ...data } }) => ({ data: { ...data, label: lines.join("\n") } }))];
}

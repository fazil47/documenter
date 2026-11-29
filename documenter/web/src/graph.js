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

// The most states a state diagram opens before it draws its deepest machines
// as boxes again, and how deep, counting only machines with states, it opens.
const MOST_STATES = 12;
const DEEPEST = 2;

// The state diagram of the machine at `path`, in a frame standing for the
// machine, as UML draws one (`stm <name>`): its states, a dot pointing at the
// initial one, and its transitions, each pair of states joined by one arrow
// labelled with every event that takes it. A machine inside one of its states
// is a box there, to open. A machine running beside it, starting with it and
// living through all its states, is drawn open, as a statechart's parallel
// region, and so is everything a machine with no states holds, which only
// groups machines running side by side; their arrows are labelled with this
// machine's events that cause them. Past `DEEPEST` machines deep, or
// `MOST_STATES` states, the deepest are boxes again. `opened` overrides that
// per machine: `{ [path]: "open" | "closed" }`.
export function machineElements(workspace, path, opened = {}) {
  const specs = machineSpecs(workspace);
  const machine = specs.get(path)?.spec.machine;
  if (!machine) return [];
  let elements = [];
  for (let deepest = DEEPEST; deepest >= 0; deepest -= 1) {
    elements = diagram(specs, path, machine, opened, deepest);
    if (deepest === 0 || elements.filter((element) => element.data.kind === "state").length <= MOST_STATES) break;
  }
  return [...elements, ...flowArrows(elements, specs, machineContainers(workspace))];
}

// Dashed arrows for data flowing between machines (see `Input`): from the
// machine a value comes from to the one storing it, each drawn as the nearest
// box, region or frame of the diagram holding it, one arrow per pair
// labelled `member → variable` for each value.
function flowArrows(elements, specs, containers) {
  const shown = new Set(elements.map((element) => element.data.id));
  const present = (path) => {
    for (let at = path; at; at = containers.get(at)) {
      for (const id of [`machine:${at}`, `region:${at}`, `frame:${at}`]) if (shown.has(id)) return id;
    }
    return null;
  };
  const arrows = new Map();
  for (const [path, { spec }] of specs) {
    for (const input of spec.machine.inputs ?? []) {
      const source = present(input.from);
      const target = present(path);
      // A value within what one box shows flows inside it, out of sight.
      if (!source || !target || source === target || source.startsWith("frame:") || target.startsWith("frame:")) continue;
      const key = `flow:${source} -> ${target}`;
      if (!arrows.has(key)) arrows.set(key, { data: { id: key, item: key, source, target, flow: true, lines: [], values: [] } });
      const { data } = arrows.get(key);
      const line = `${input.member} → ${input.variable}`;
      if (!data.lines.includes(line)) {
        data.lines.push(line);
        data.values.push({ from: input.from, member: input.member, to: path, variable: input.variable });
      }
    }
  }
  return [...arrows.values()].map(({ data }) => ({ data: { ...data, label: shortLabel(data.lines) } }));
}

// Where a machine's states go: with several sets of them, one per enum
// variable, each set in a region of its own inside `parent`, named after its
// variable, as statecharts draw a machine's parallel regions. With the
// initial states, each set's.
function stateSets(machine, prefix, parent) {
  const sets = machine.regions ?? [];
  const initials = sets.length > 0 ? sets.map((set) => set.initial).filter(Boolean) : [machine.initial].filter(Boolean);
  if (sets.length < 2) return { regions: [], parentOf: () => parent, initials };
  const setOf = new Map(sets.flatMap((set) => set.states.map((state) => [state, `${prefix}:${set.variable}`])));
  return {
    regions: sets.map((set) => ({ data: { id: `${prefix}:${set.variable}`, item: `${prefix}:${set.variable}`, kind: "region", label: set.variable, parent, fileBacked: true } })),
    parentOf: (state) => setOf.get(state) ?? parent,
    initials,
  };
}

// An arrow's label: its first two lines, and how many more its sidebar lists.
const shortLabel = (lines) => (lines.length > 2 ? [...lines.slice(0, 2), `+${lines.length - 2} more`] : lines).join("\n");

// Whether a machine holds only data: no states, and no machines.
const dataOnly = (machine) => Boolean(machine) && machine.states.length === 0 && machine.children.length === 0;

// The diagram's own events cause themselves, with no actions between.
const itself = (action) => [{ event: action, chain: [] }];

// Whether `child` runs beside its owner: it starts with it, and lives in no
// one state of it.
const beside = (child) => !child.state && child.created_by?.length === 0 && Boolean(child.triggers);

function diagram(specs, path, machine, opened, deepest) {
  const frame = `frame:${path}`;
  const id = (state) => `state:${state}`;
  const order = [...new Set(machine.transitions.map((transition) => transition.event))];
  const elements = [{ data: { id: frame, item: frame, kind: "frame", label: `stm ${stem(path)}`, fileBacked: true } }];
  // A machine holding only data shows that, its whole state.
  if (dataOnly(machine)) {
    const lines = (machine.data ?? []).map((variable) => `${variable.name}: ${variable.kind}`);
    elements.push({ data: { id: `data:${path}`, item: frame, kind: "data", label: lines.join("\n") || "no data", parent: frame, fileBacked: true } });
  }
  const regions = machine.children.filter((child) => beside(child) && specs.get(child.path)?.spec.machine);
  const inside = [];
  // What starts with this machine beside its states: each region, or its box.
  const besides = [];
  for (const child of regions) {
    const shownChild = region(specs, child, frame, itself, order, opened, machine.states.length > 0 ? 1 : 0, deepest);
    besides.push(shownChild[0].data.id);
    inside.push(...shownChild);
  }
  // This machine's own states, in a region of their own beside the others.
  const opens = inside.some((element) => element.data.kind === "region");
  const ownParent = machine.states.length > 0 && opens ? `region:${path}` : frame;
  if (ownParent !== frame) elements.push({ data: { id: ownParent, item: ownParent, kind: "region", label: stem(path), parent: frame, fileBacked: true } });
  const sets = stateSets(machine, `sets:${path}`, ownParent);
  elements.push(...sets.regions);
  elements.push(...machine.states.map((state) => ({
    data: { id: id(state), item: id(state), kind: "state", label: state, fileBacked: true, parent: sets.parentOf(state), ...(sets.initials.includes(state) && { initial: true }) },
  })));
  const boxes = machine.children.filter((child) => !regions.includes(child));
  // Shown open only when asked: it lives in one state, a detail of it.
  const asked = (child) => opened[child.path] === "open" && child.triggers && specs.get(child.path)?.spec.machine;
  const shown = (child) => (asked(child) ? `region:${child.path}` : `machine:${child.path}`);
  for (const child of boxes) {
    const parent = child.state ? id(child.state) : ownParent;
    if (asked(child)) inside.push(...region(specs, child, parent, itself, order, opened, 1, deepest));
    else elements.push(box(specs, child.path, parent));
  }
  // Each child starts where its owner creates it: on the transitions that
  // do, or with the owner itself, an arrow into it from a fork bar when it
  // starts together with something else.
  const forks = new Map();
  const starting = [];
  for (const child of boxes) {
    if (!child.created_by) continue;
    if (child.created_by.length === 0) starting.push(shown(child));
    for (const { from, to, event } of child.created_by) {
      const key = `${from} -> ${to} / ${event}`;
      if (!forks.has(key)) forks.set(key, { from, to, event, children: [], inside: true });
      forks.get(key).children.push(shown(child));
      forks.get(key).inside &&= child.state === to;
    }
  }
  const edges = new Map();
  for (const { from, to, event } of machine.transitions) {
    if (forks.has(`${from} -> ${to} / ${event}`)) continue;
    const key = `${from} -> ${to}`;
    if (!edges.has(key)) edges.set(key, { data: { id: key, item: key, source: id(from), target: id(to), events: [], steps: [], transition: true, machine: path } });
    // An event with several guards between the same two states is one line.
    const { events, steps } = edges.get(key).data;
    if (!events.includes(event)) events.push(event);
    if (!steps.includes(event)) steps.push(event);
  }
  const arrows = [...edges.values()].map(({ data }) => ({ data: { ...data, label: shortLabel(data.events) } }));
  const fork = (forkId, source, label, targets) => [
    { data: { id: forkId, kind: "fork", parent: ownParent } },
    { data: { id: `${source} -> ${forkId}`, ...(label && { item: `${source} -> ${forkId}`, events: [label], steps: [label], machine: path }), source, target: forkId, transition: true, label } },
    ...targets.map((target) => ({ data: { id: `${forkId} -> ${target}`, source: forkId, target, transition: true, label: "" } })),
  ];
  // Entering a machine inside a state enters the state too, as in UML, so
  // the state needs no arrow of its own then.
  for (const [key, { from, to, event, children, inside: within }] of forks) {
    const targets = (within ? children : [id(to), ...children]).flatMap((target) => (target.startsWith("region:") ? initials([...elements, ...inside], target) : [target]));
    if (targets.length === 1) {
      const arrow = `${id(from)} -> ${targets[0]} / ${event}`;
      arrows.push({ data: { id: arrow, item: arrow, source: id(from), target: targets[0], transition: true, events: [event], steps: [event], label: event, machine: path } });
    }
    else arrows.push(...fork(`fork:${key}`, id(from), event, targets));
  }
  // One start dot for the diagram: into the initial state, and, through a
  // fork bar, into everything starting with it, each region at its own
  // initial state, as UML starts parallel regions together.
  const all = [...elements, ...arrows, ...inside];
  const entries = (target) => (target.startsWith("region:") ? initials(all, target) : [target]);
  const firsts = [...sets.initials.map(id), ...starting, ...besides].flatMap(entries);
  const startParent = firsts.length > 1 ? frame : ownParent;
  const start = firsts.length === 0 ? [] : [{ data: { id: "__start__", kind: "start", parent: startParent } }];
  if (firsts.length === 1) start.push({ data: { id: "__start__ -> initial", source: "__start__", target: firsts[0] } });
  if (firsts.length > 1) {
    start.push(
      { data: { id: "fork:start", kind: "fork", parent: frame } },
      { data: { id: "__start__ -> fork:start", source: "__start__", target: "fork:start", transition: true, label: "" } },
      ...firsts.map((target) => ({ data: { id: `fork:start -> ${target}`, source: "fork:start", target, transition: true, label: "" } })),
    );
  }
  return [...all, ...start];
}

// The states a region starts in: its machine's initial state and those of the
// regions inside it, not counting what lives inside one of its states.
function initials(elements, regionId) {
  const parents = new Map(elements.filter((element) => element.data.parent).map((element) => [element.data.id, element.data.parent]));
  const kinds = new Map(elements.map((element) => [element.data.id, element.data.kind]));
  const within = (nodeId) => {
    for (let parent = parents.get(nodeId); parent; parent = parents.get(parent)) {
      if (parent === regionId) return true;
      if (kinds.get(parent) === "state") return false;
    }
    return false;
  };
  return elements.filter((element) => element.data.initial && within(element.data.id)).map((element) => element.data.id);
}

// A machine to open, as a box with its name; its double border says it opens.
// One holding only data has nothing to open: a plain box, its data in its
// sidebar.
function box(specs, path, parent) {
  const { spec, module } = specs.get(path) ?? {};
  return {
    data: {
      id: `machine:${path}`,
      item: `machine:${path}`,
      kind: dataOnly(spec?.machine) ? "data" : "machine",
      label: stem(path),
      module: module?.id,
      path,
      fileBacked: true,
      ...(parent && { parent }),
    },
  };
}

// A machine running beside the others, as a region of the diagram, or as a box
// past `deepest` (`depth` counts the machines with states it is inside): its
// states, and each transition labelled with the diagram's events that cause
// it, `causes` mapping its owner's actions to them, then, where its own action
// has another name, that action (`/ action`), as UML writes a transition's
// effect. `order` is the diagram's events in order.
function region(specs, child, parent, causes, order, opened, depth, deepest) {
  const machine = specs.get(child.path).spec.machine;
  const stateful = machine.states.length > 0;
  const open = opened[child.path] ? opened[child.path] === "open" : beside(child) && (!stateful || depth < deepest);
  // A machine holding only data, no states or machines, has nothing to open.
  if (!open || (!stateful && machine.children.length === 0)) return [box(specs, child.path, parent)];
  // What causes an action of this machine: the diagram's events, each with
  // the chain of actions from it down to this one.
  const own = (action) => (child.triggers[action] ?? []).flatMap((caller) => causes(caller)
    .map(({ event, chain }) => ({ event, chain: [...chain, `${stem(child.path)}.${action}`] })));
  const regionId = `region:${child.path}`;
  const id = (state) => `${child.path}#${state}`;
  const elements = [
    { data: { id: regionId, item: regionId, kind: "region", label: stem(child.path), path: child.path, parent, fileBacked: true } },
  ];
  const sets = stateSets(machine, `sets:${child.path}`, regionId);
  elements.push(
    ...sets.regions,
    ...machine.states.map((state) => ({
      data: { id: id(state), item: id(state), kind: "state", label: state, machine: child.path, parent: sets.parentOf(state), fileBacked: true, ...(sets.initials.includes(state) && { initial: true }) },
    })),
  );
  // Each arrow is labelled with the diagram's events that cause it. Each
  // keeps, per event, the chains of actions it runs through down to this
  // machine's (`renderer.skipped`, `render_graph.acquireTimeout`), and all the
  // actions it involves as `steps`, to light when one is selected.
  const edges = new Map();
  for (const { from, to, event } of machine.transitions) {
    const reached = own(event);
    if (reached.length === 0) continue;
    const key = `${regionId} ${from} -> ${to}`;
    if (!edges.has(key)) edges.set(key, { data: { id: key, item: key, source: id(from), target: id(to), events: [], chains: {}, steps: [], transition: true, machine: child.path } });
    const { data } = edges.get(key);
    for (const { event: cause, chain } of reached) {
      if (!data.events.includes(cause)) data.events.push(cause);
      data.chains[cause] = [...(data.chains[cause] ?? []), chain];
      for (const step of [cause, ...chain]) if (!data.steps.includes(step)) data.steps.push(step);
    }
  }
  elements.push(...[...edges.values()].map(({ data }) => {
    data.events.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { data: { ...data, label: shortLabel(data.events) } };
  }));
  for (const inner of machine.children) {
    if (!specs.get(inner.path)?.spec.machine) continue;
    elements.push(...region(specs, inner, inner.state ? id(inner.state) : regionId, own, order, opened, depth + (stateful ? 1 : 0), deepest));
  }
  return elements;
}

import { useState } from "react";

import { api, routes, WORKSPACE } from "./api.js";
import { machineContainers, machineName, machineSpecs } from "./graph.js";
import Markdown from "./Markdown.jsx";
import { suggestedFilename } from "./names.js";

const PLACEHOLDER = "Alternative rendering model";

// A new note about `subject`: a module, or a crate or package as a whole.
function NewNoteDialog({ subject, onClose }) {
  const [title, setTitle] = useState("");
  const [filename, setFilename] = useState("");
  const [filenameEdited, setFilenameEdited] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function create(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const document = await api(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({ module: subject, title, filename }),
        },
      );
      window.location.assign(routes.note(subject, document.filename));
    } catch (reason) {
      setError(reason.message);
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-note-title"
        onMouseDown={(event) => event.stopPropagation()}
        // Escape closes the dialog only, not the sidebar it was opened from.
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onClose();
        }}
      >
        <h2 id="new-note-title">New note</h2>
        <form onSubmit={create}>
          <label>
            Title
            <input
              autoFocus
              value={title}
              onChange={(event) => {
                const next = event.target.value;
                setTitle(next);
                if (!filenameEdited) setFilename(suggestedFilename(next));
              }}
              placeholder={PLACEHOLDER}
            />
          </label>
          <label>
            Filename
            <span className="filename-field">
              <input
                value={filename}
                onChange={(event) => {
                  setFilenameEdited(true);
                  setFilename(event.target.value.replace(/\.md$/i, ""));
                }}
                placeholder={suggestedFilename(PLACEHOLDER)}
              />
              <span>.md</span>
            </span>
          </label>
          {error && <p className="form-error">{error}</p>}
          <footer className="modal-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button className="primary" type="submit" disabled={saving || !title.trim() || !filename.trim()}>
              {saving ? "Creating…" : "Create note"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

// A module of the workspace, linked: selecting it shows its properties.
function ModuleLink({ id, onSelect }) {
  return (
    <a
      href={routes.graph({ focus: id })}
      onClick={(event) => {
        event.preventDefault();
        onSelect(id);
      }}
    >
      <code>{id}</code>
    </a>
  );
}

// The files of `modules`: each one's own file and its test files, as an
// explorer's tree of folders, each file opening in the source view.
function fileTree(modules) {
  const root = { folders: new Map(), files: new Map() };
  for (const module of modules) {
    const files = module.tests.map((test) => test.file).filter(Boolean)
      .map((file) => [file, routes.code(module.id, { file })]);
    if (module.path) files.unshift([module.path, routes.code(module.id)]);
    for (const [path, href] of files) {
      const parts = path.split("/");
      let folder = root;
      for (const name of parts.slice(0, -1)) {
        if (!folder.folders.has(name)) folder.folders.set(name, { folders: new Map(), files: new Map() });
        folder = folder.folders.get(name);
      }
      folder.files.set(parts.at(-1), href);
    }
  }
  return root;
}

const byName = ([left], [right]) => left.localeCompare(right);

// A folder's folders, then its files, each by name. A folder holding nothing
// but one folder shows as one row with it, like `documenter/src/`.
function FileTree({ folder }) {
  return (
    <ul className="file-tree">
      {[...folder.folders].sort(byName).map(([name, inner]) => {
        while (inner.files.size === 0 && inner.folders.size === 1) {
          const [[only, next]] = inner.folders;
          name = `${name}/${only}`;
          inner = next;
        }
        return (
          <li key={name}>
            <details open>
              <summary>{name}/</summary>
              <FileTree folder={inner} />
            </details>
          </li>
        );
      })}
      {[...folder.files].sort(byName).map(([name, href]) => (
        <li key={name}><a className="file-link" href={href}>{name}</a></li>
      ))}
    </ul>
  );
}

function Files({ modules }) {
  const tree = fileTree(modules);
  return (
    <Section title="Files">
      {tree.folders.size + tree.files.size > 0
        ? <FileTree folder={tree} />
        : <p className="empty-copy">No files of its own.</p>}
    </Section>
  );
}

// A protocol's sides: modules of the workspace, linked, or something outside it.
function Participants({ spec, onSelect }) {
  return (
    <div className="spec-participants">
      <ul>
        {spec.participants.map((participant, index) => (
          <li key={index}>
            <b>{participant.role}</b>{" "}
            {participant.boundary === null
              ? participant.modules.map((id, index) => (
                <span key={id}>{index > 0 && ", "}<ModuleLink id={id} onSelect={onSelect} /></span>
              ))
              : <span className="boundary">{participant.boundary === participant.role ? "" : `${participant.boundary} · `}boundary</span>}
          </li>
        ))}
      </ul>
      {spec.messages.length > 0 && (
        <p>Messages: {spec.messages.map((message, index) => <code key={index}>{message}</code>)}</p>
      )}
    </div>
  );
}

// A file that specifies `module`, opening in the source view, as its other
// files do. A state model is a machine of the module, or a protocol between
// its participants.
function Spec({ spec, module, model, onSelect }) {
  // Where the source view leads back to: this view, with what is selected
  // in it, or else the spec's own element in the Behaviour view.
  const element = `${model ? (spec.participants.length > 0 ? "protocol" : "machine") : "oracle"}:${spec.path}`;
  const here = new URLSearchParams(window.location.search);
  return (
    <div className="spec-card">
      <a className="spec-open" href={routes.code(module, { file: spec.path, from: here.get("focus") ?? element, view: here.get("view") })}>
        <code>{spec.path.split("/").pop()}</code>
        {model && <span className="badge">{spec.participants.length > 0 ? "protocol" : machineKind(spec.machine).toLowerCase()}</span>}
        {spec.summary && <span className="spec-summary">{spec.summary}</span>}
      </a>
      {spec.participants.length > 0 && <Participants spec={spec} onSelect={onSelect} />}
      {spec.imports.length > 0 && (
        <p className="spec-path">Imports {spec.imports.map((path) => path.split("/").pop()).join(", ")}</p>
      )}
    </div>
  );
}

function Section({ title, action, children }) {
  return (
    <section className="properties-section">
      <div className="section-heading-row">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

// Rough notes about `subject`, kept outside the repository (see the README).
function Notes({ subject, notes }) {
  const [creating, setCreating] = useState(false);
  const list = notes[subject] ?? [];
  return (
    <Section title="Notes" action={<button className="primary" type="button" onClick={() => setCreating(true)}>New note</button>}>
      {list.length > 0 ? (
        <ul className="document-list">
          {list.map((note) => (
            <li key={note.filename}>
              <a href={routes.note(subject, note.filename)}>
                <span>{note.title}</span>
                <code>{note.filename}</code>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-copy">No notes yet.</p>
      )}
      {creating && <NewNoteDialog subject={subject} onClose={() => setCreating(false)} />}
    </Section>
  );
}

// The workspace as a whole: its own notes, about no one module.
function WorkspaceProperties({ folder, notes }) {
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">Workspace</div>
        <h2>{folder}</h2>
      </header>
      <Notes subject={WORKSPACE} notes={notes} />
    </>
  );
}

// A crate or package as a whole: its modules' files and its own notes.
function GroupProperties({ name, workspace, notes }) {
  const members = workspace.modules.filter((module) => module.crate_name === name);
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">{members[0]?.language === "rust" ? "Crate" : "Package"}</div>
        <h2>{name}</h2>
      </header>
      <Files modules={members} />
      <Notes subject={name} notes={notes} />
    </>
  );
}

// A module: its documentation, its and its submodules' files, and its notes.
function ModuleProperties({ module, workspace, notes }) {
  const members = workspace.modules.filter((other) => other.id === module.id || other.id.startsWith(`${module.id}::`));
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">{module.path ? "Module" : "Inline module"}</div>
        <h2>{module.id}</h2>
      </header>
      <Section title="Documentation">
        {module.docs
          ? <Markdown module={module.id}>{module.docs}</Markdown>
          : <p className="empty-copy">No module documentation.</p>}
      </Section>
      <Files modules={members} />
      <Notes subject={module.id} notes={notes} />
    </>
  );
}

const KINDS = { machine: "State machine", protocol: "Protocol", computation: "Computation (Lean oracle)" };

// What a machine's model is, as its sidebar heads it: one with states is a
// state machine; one owning machines but with no states of its own, a
// container; one holding only variables, data.
function machineKind(machine) {
  if (!machine || machine.states.length > 0) return "State machine";
  return machine.children.length > 0 ? "Container" : "Data";
}

// A machine's states, the machine it is inside, and the machines it contains,
// each opening its state diagram.
function MachineStructure({ path, workspace, onOpenMachine }) {
  const specs = machineSpecs(workspace);
  const machine = specs.get(path)?.spec.machine;
  if (!machine) return null;
  const container = machineContainers(workspace).get(path);
  const open = (target) => (
    <a href={routes.graph({ view: `machine:${target}` })} onClick={(event) => { event.preventDefault(); onOpenMachine(target); }}>
      {machineName(target)}
    </a>
  );
  return (
    <>
      {machine.states.length > 0 && (
        <Section title="States">
          <ul className="plain-list">
            {machine.states.map((state) => <li key={state}>{state}{state === machine.initial && " (initial)"}</li>)}
          </ul>
        </Section>
      )}
      {container && <Section title="Inside"><p>{open(container)}</p></Section>}
      {machine.children.length > 0 && (
        <Section title="Owns">
          <ul className="plain-list">
            {machine.children.map((child) => <li key={child.path}>{open(child.path)}{child.state && <span className="empty-copy"> in {child.state}</span>}</li>)}
          </ul>
        </Section>
      )}
    </>
  );
}

// A machine's state diagram is open: what it is, and how it fits with the others.
function MachineProperties({ path, workspace, onSelect, onOpenMachine, onShow }) {
  const { spec, module } = machineSpecs(workspace).get(path) ?? {};
  if (!spec) return null;
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">{machineKind(spec.machine)}</div>
        <h2>{machineName(path)}</h2>
      </header>
      {onShow && <button type="button" onClick={() => onShow(path, "closed")}>Show as a box</button>}
      {spec.summary && <Section title="Summary"><p>{spec.summary}</p></Section>}
      <MachineData path={path} machine={spec.machine} workspace={workspace} />
      <MachineStructure path={path} workspace={workspace} onOpenMachine={onOpenMachine} />
      <Section title="Beside">
        <p><ModuleLink id={module.id} onSelect={onSelect} /></p>
      </Section>
      <Section title="Specification">
        <ul className="spec-list"><li><Spec spec={spec} module={module.id} model onSelect={onSelect} /></li></ul>
      </Section>
    </>
  );
}

// A machine's extended state: each variable besides its states, with its type
// and the actions setting it; and the invariants about the machine.
function MachineData({ path, machine, workspace }) {
  if (!machine) return null;
  // Where its values go: the machines storing them.
  const gives = [...machineSpecs(workspace)].flatMap(([target, { spec }]) => (spec.machine.inputs ?? [])
    .filter((input) => input.from === path)
    .map((input) => ({ ...input, target })));
  const data = machine.data ?? [];
  const checks = machine.checks ?? [];
  return (
    <>
      {data.length > 0 && (
        <Section title="Data">
          <ul className="plain-list transition-list">
            {data.map((variable) => {
              const updates = (machine.updates ?? []).filter((update) => update.variable === variable.name);
              return (
                <li key={variable.name}>
                  <code>{variable.name}: {variable.kind}</code>
                  {updates.map((update) => (
                    <div key={update.action} className="chain"><code>{update.action}</code>: <code>{update.variable}' = {update.value}</code></div>
                  ))}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {(machine.inputs ?? []).length > 0 && (
        <Section title="Takes">
          <ul className="plain-list transition-list">
            {machine.inputs.map((input) => (
              <li key={`${input.from} ${input.member} ${input.variable}`}>
                <code>{input.variable}</code> ← <code>{machineName(input.from)}.{input.member}</code>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {gives.length > 0 && (
        <Section title="Gives">
          <ul className="plain-list transition-list">
            {gives.map((give) => (
              <li key={`${give.target} ${give.member} ${give.variable}`}>
                <code>{give.member}</code> → <code>{machineName(give.target)}.{give.variable}</code>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {checks.length > 0 && (
        <Section title="Checks">
          <ul className="plain-list transition-list">
            {checks.map((check) => <li key={check}><code className="guard">{check}</code></li>)}
          </ul>
        </Section>
      )}
    </>
  );
}

// A state of the machine whose diagram is open: the events that keep the
// machine in it, those that take it elsewhere, and those that bring it here,
// each with its guard, the model's own condition for that way, and each other
// state focusing it.
// `idOf` names a state of the machine as the diagram does, to select it.
function StateProperties({ path, state, workspace, onSelectElement, idOf = (target) => `state:${target}` }) {
  const machine = machineSpecs(workspace).get(path)?.spec.machine;
  if (!machine) return null;
  const stays = machine.transitions.filter((transition) => transition.from === state && transition.to === state);
  const leaves = machine.transitions.filter((transition) => transition.from === state && transition.to !== state);
  const enters = machine.transitions.filter((transition) => transition.to === state && transition.from !== state);
  const go = (target) => (
    <a href={routes.graph({ view: `machine:${path}`, focus: idOf(target) })} onClick={(event) => { event.preventDefault(); onSelectElement(idOf(target)); }}>
      {target}
    </a>
  );
  const list = (transitions, render) => (transitions.length > 0
    ? (
      <ul className="plain-list transition-list">
        {transitions.map((transition) => (
          <li key={`${transition.event} ${transition.from} ${transition.to} ${transition.guard ?? ""}`}>
            {render(transition)}
            {transition.guard && <code className="guard">[{transition.guard}]</code>}
          </li>
        ))}
      </ul>
    )
    : <p className="empty-copy">None.</p>);
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">State of {machineName(path)}{state === machine.initial && " (initial)"}</div>
        <h2>{state}</h2>
      </header>
      <Section title="Stays on">{list(stays, (transition) => <code>{transition.event}</code>)}</Section>
      <Section title="Leaves on">{list(leaves, (transition) => <><code>{transition.event}</code> → {go(transition.to)}</>)}</Section>
      <Section title="Entered by">{list(enters, (transition) => <>{go(transition.from)} → <code>{transition.event}</code></>)}</Section>
    </>
  );
}

// An action, to select: the diagram's own (`renderSkipped`) or another
// machine's (`render_graph.acquireTimeout`).
function ActionLink({ name, onSelectElement }) {
  return (
    <a href={`#${name}`} onClick={(event) => { event.preventDefault(); onSelectElement(`action:${name}`); }}><code>{name}</code></a>
  );
}

// How an event reaches the machine an arrow moves: its chains of actions,
// those differing only in the last as one of several, the model picking one.
function Chains({ event, chains, onSelectElement }) {
  const groups = new Map();
  for (const chain of chains ?? [[]]) {
    const head = [event, ...chain.slice(0, -1)].join(" ");
    if (!groups.has(head)) groups.set(head, { steps: [event, ...chain.slice(0, -1)], last: [] });
    if (chain.length > 0) groups.get(head).last.push(chain[chain.length - 1]);
  }
  return [...groups.values()].map(({ steps, last }) => (
    <div key={steps.join(" ")} className="chain">
      {steps.map((step, index) => <span key={step}>{index > 0 && " → "}<ActionLink name={step} onSelectElement={onSelectElement} /></span>)}
      {last.length > 0 && " → "}
      {last.length > 1 && "one of "}
      {last.map((step, index) => <span key={step}>{index > 0 && ", "}<ActionLink name={step} onSelectElement={onSelectElement} /></span>)}
    </div>
  ));
}

// A dashed arrow of data flowing between machines: each value, where it comes
// from and the variable storing it.
function FlowProperties({ element, elements }) {
  const label = (nodeId) => elements.find((other) => other.data.id === nodeId)?.data.label?.split("\n")[0] ?? nodeId;
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">Data flow</div>
        <h2>{label(element.source)} → {label(element.target)}</h2>
      </header>
      <Section title="Values">
        <ul className="plain-list transition-list">
          {element.values.map((value) => (
            <li key={`${value.from} ${value.member} ${value.to} ${value.variable}`}>
              <code>{machineName(value.from)}.{value.member}</code> → <code>{machineName(value.to)}.{value.variable}</code>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

// An arrow of a state diagram taken by several events: each, with how it
// reaches the arrow's machine, to select.
function TransitionProperties({ element, elements, onSelectElement }) {
  const label = (nodeId) => elements.find((other) => other.data.id === nodeId)?.data.label ?? nodeId;
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">Transition of {machineName(element.machine)}</div>
        <h2>{label(element.source)} → {label(element.target)}</h2>
      </header>
      <Section title="Taken on">
        <ul className="plain-list transition-list">
          {element.events.map((name) => (
            <li key={name}><Chains event={name} chains={element.chains?.[name]} onSelectElement={onSelectElement} /></li>
          ))}
        </ul>
      </Section>
    </>
  );
}

// An action: the diagram's own, or another machine's it runs through. The
// arrows it takes part in, in every machine it moves in one step, each with
// how it gets there and its guards; and for another machine's, the chains
// of actions calling it.
function ActionProperties({ name, machine, elements, workspace, onSelectElement }) {
  const specs = machineSpecs(workspace);
  const [owner, action] = name.includes(".") ? name.split(".") : [machineName(machine), name];
  const node = (nodeId) => elements.find((other) => other.data.id === nodeId)?.data;
  const arrows = elements.filter((element) => element.data.steps?.includes(name)).map((element) => element.data);
  const machines = [...new Set(arrows.map((arrow) => arrow.machine))];
  const state = (nodeId) => {
    const target = node(nodeId);
    if (!target) return null;
    // A fork bar leads into all it starts together.
    if (target.kind === "fork") {
      const into = elements.filter((other) => other.data.source === nodeId).map((other) => other.data.target);
      return into.map((inner, index) => <span key={inner}>{index > 0 && ", "}{state(inner)}</span>);
    }
    return target.kind === "state"
      ? <a href={`#${target.label}`} onClick={(event) => { event.preventDefault(); onSelectElement(target.id); }}>{target.label}</a>
      : <span>{target.label?.split("\n")[0]}</span>;
  };
  // The chains through this action, per event, on an arrow.
  const through = (arrow) => arrow.events.map((event) => ({
    event,
    chains: (arrow.chains?.[event] ?? [[]]).filter((chain) => event === name || chain.includes(name)),
  })).filter(({ event, chains }) => event === name || chains.length > 0);
  // What the action sets, in every machine of the diagram: an action of the
  // diagram's own machine, through every action it runs; another machine's,
  // itself only.
  const involved = new Set(arrows.flatMap((arrow) => (arrow.chains?.[name] ?? []).flat()));
  const diagramMachines = [machine, ...new Set(elements.map((element) => element.data.path).filter(Boolean))];
  const updates = diagramMachines.flatMap((path) => (specs.get(path)?.spec.machine?.updates ?? []).map((update) => {
    const qualified = path === machine ? update.action : `${machineName(path)}.${update.action}`;
    return { ...update, path, qualified };
  })).filter(({ qualified, path, action: setter }) => (name.includes(".")
    ? qualified === name
    : involved.has(qualified) || (path === machine && setter === name)));
  const callers = name.includes(".")
    ? [...new Set(arrows.flatMap((arrow) => through(arrow).flatMap(({ event, chains }) => chains
      .map((chain) => [event, ...chain.slice(0, chain.indexOf(name) + 1)].join(" ")))))]
    : [];
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">Action of {owner}</div>
        <h2>{action}</h2>
      </header>
      {machines.map((path) => {
        const transitions = specs.get(path)?.spec.machine?.transitions ?? [];
        return (
          <Section key={path} title={`Moves ${machineName(path)}`}>
            <ul className="plain-list transition-list">
              {arrows.filter((arrow) => arrow.machine === path).map((arrow) => {
                const from = node(arrow.source)?.label;
                const to = node(arrow.target)?.label;
                const ways = through(arrow);
                const leaves = ways.flatMap(({ event, chains }) => chains.map((chain) => (chain.length ? chain[chain.length - 1].split(".")[1] : event)));
                const guards = transitions
                  .filter((transition) => leaves.includes(transition.event) && transition.from === from && transition.to === to && transition.guard)
                  .map((transition) => transition.guard);
                return (
                  <li key={arrow.id}>
                    {state(arrow.source)} → {state(arrow.target)}
                    {guards.map((guard) => <code key={guard} className="guard">[{guard}]</code>)}
                    {/* Another machine's action has its chains under Called by. */}
                    {!name.includes(".") && ways.some(({ chains }) => chains.some((chain) => chain.length > 0)) && ways.map(({ event, chains }) => (
                      <Chains key={event} event={event} chains={chains} onSelectElement={onSelectElement} />
                    ))}
                  </li>
                );
              })}
            </ul>
          </Section>
        );
      })}
      {updates.length > 0 && (
        <Section title="Updates">
          <ul className="plain-list transition-list">
            {updates.map((update) => (
              <li key={`${update.qualified} ${update.variable}`}>
                {machineName(update.path)}: <code>{update.variable}' = {update.value}</code>
                {update.qualified !== name && <div className="chain">by <ActionLink name={update.qualified} onSelectElement={onSelectElement} /></div>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {callers.length > 0 && (
        <Section title="Called by">
          <ul className="plain-list transition-list">
            {callers.map((line) => (
              <li key={line}>
                {line.split(" ").map((step, index) => <span key={step}>{index > 0 && " → "}<ActionLink name={step} onSelectElement={onSelectElement} /></span>)}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

// A machine, protocol or computation of the behaviour map, with its spec and the
// module it is beside; or something outside the workspace, with the protocols it is in.
function BehaviourProperties({ element, workspace, elements, onSelect, onSelectElement, onOpenMachine, onShow }) {
  if (element.kind === "boundary") {
    const protocols = elements.filter((other) => other.data.target === element.id).map((other) => other.data.source);
    return (
      <>
        <header className="properties-heading">
          <div className="eyebrow">Outside the workspace</div>
          <h2>{element.label}</h2>
        </header>
        <Section title="In">
          <p className="empty-copy">The code does not control it, so the protocols it takes part in depend on it.</p>
          <ul className="plain-list">
            {protocols.map((id) => (
              <li key={id}>
                <a href={routes.graph({ view: "behaviour", focus: id })} onClick={(event) => { event.preventDefault(); onSelectElement(id); }}>
                  {elements.find((other) => other.data.id === id)?.data.label ?? id}
                </a>
              </li>
            ))}
          </ul>
        </Section>
      </>
    );
  }
  const owner = workspace.modules.find((module) => module.id === element.module);
  const spec = owner && [...owner.state_models, ...owner.oracles].find((candidate) => candidate.path === element.path);
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">{element.kind === "machine" ? machineKind(spec?.machine) : KINDS[element.kind]}</div>
        <h2>{element.label.split("\n")[0]}</h2>
      </header>
      <Section title="Beside">
        <p><ModuleLink id={element.module} onSelect={onSelect} /></p>
      </Section>
      {element.kind === "machine" && spec?.machine && (
        <>
          <div className="button-row">
            <button className="primary" type="button" onClick={() => onOpenMachine(element.path)}>Open state diagram</button>
            {onShow && <button type="button" onClick={() => onShow(element.path, "open")}>Show open here</button>}
          </div>
          <MachineStructure path={element.path} workspace={workspace} onOpenMachine={onOpenMachine} />
        </>
      )}
      {spec && (
        <Section title="Specification">
          <ul className="spec-list"><li><Spec spec={spec} module={element.module} model={element.kind !== "computation"} onSelect={onSelect} /></li></ul>
        </Section>
      )}
    </>
  );
}

// The sidebar showing what is focused: the workspace as a whole (`whole`, named
// by its `folder`), a module of the workspace (`moduleId`), a crate or package
// (`group`, by name), or an element of the behaviour map (`element`).
// `onSelect(id)` shows a module, `onSelectElement(id)` an element of the
// behaviour map.
export default function Properties({ machine, action, onOpenMachine, onShow, whole, folder, moduleId, group, element, workspace, notes, elements, onSelect, onSelectElement, onClose }) {
  // A participant of the behaviour map is a module, shown as one.
  const id = element ? (element.kind === "participant" ? element.id : null) : moduleId;
  const module = workspace.modules.find((candidate) => candidate.id === id);
  // In a state diagram, its machine, whichever state is focused.
  const diagram = machine && !whole;
  if (!diagram && !whole && !module && !group && !element && !action) return null;
  return (
    <aside className="properties" aria-label="Properties">
      <button className="properties-close" type="button" aria-label="Close" onClick={onClose}>×</button>
      {diagram && element?.flow
        ? <FlowProperties element={element} elements={elements} />
        : diagram && action
        ? <ActionProperties key={action} name={action} machine={machine} elements={elements} workspace={workspace} onSelectElement={onSelectElement} />
        : diagram && element?.transition
        ? <TransitionProperties element={element} elements={elements} onSelectElement={onSelectElement} />
        : diagram && element?.kind === "state" && element.machine
        ? <StateProperties path={element.machine} state={element.label} workspace={workspace} onSelectElement={onSelectElement} idOf={(target) => `${element.machine}#${target}`} />
        : diagram && element?.kind === "state"
        ? <StateProperties path={machine} state={element.label} workspace={workspace} onSelectElement={onSelectElement} />
        : diagram && element?.kind === "region" && element.path
        ? <MachineProperties key={element.path} path={element.path} workspace={workspace} onSelect={onSelect} onOpenMachine={onOpenMachine} onShow={onShow} />
        : diagram && element?.kind === "data" && element.path
        ? <MachineProperties key={element.path} path={element.path} workspace={workspace} onSelect={onSelect} onOpenMachine={onOpenMachine} />
        : diagram && element?.kind === "machine"
        ? <BehaviourProperties element={element} workspace={workspace} elements={elements} onSelect={onSelect} onSelectElement={onSelectElement} onOpenMachine={onOpenMachine} onShow={onShow} />
        : diagram
        ? <MachineProperties path={machine} workspace={workspace} onSelect={onSelect} onOpenMachine={onOpenMachine} />
        : whole
        ? <WorkspaceProperties folder={folder} notes={notes} />
        : group
        ? <GroupProperties key={group} name={group} workspace={workspace} notes={notes} />
        : module
          ? <ModuleProperties key={module.id} module={module} workspace={workspace} notes={notes} />
          : <BehaviourProperties element={element} workspace={workspace} elements={elements} onSelect={onSelect} onSelectElement={onSelectElement} onOpenMachine={onOpenMachine} />}
    </aside>
  );
}

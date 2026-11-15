import { useState } from "react";

import { api, routes } from "./api.js";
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

// The module that most nearly contains `id`: its parent, or, where a folder has
// no module of its own, the nearest ancestor that has one. Null for a top-level module.
function containerOf(id, ids) {
  const parts = id.split("::");
  for (let length = parts.length - 1; length > 0; length -= 1) {
    const ancestor = parts.slice(0, length).join("::");
    if (ids.has(ancestor)) return ancestor;
  }
  return null;
}

// The module's source file, its test files, and its submodules' in turn, each
// opening in the source view. A submodule's name selects it.
function ModuleFiles({ module, modules, onSelect, open = false }) {
  const ids = new Set(modules.map((other) => other.id));
  const children = modules.filter((other) => containerOf(other.id, ids) === module.id);
  const testFiles = [...new Set(module.tests.map((test) => test.file).filter(Boolean))];
  return (
    <details className="file-tree" open={open}>
      <summary>
        <button type="button" className="link-button" onClick={(event) => { event.preventDefault(); onSelect(module.id); }}>
          {module.name}
        </button>
      </summary>
      <ul>
        {module.file_backed && <li><a className="file-link" href={routes.code(module.id)}>source</a></li>}
        {testFiles.map((file) => (
          <li key={file}><a className="file-link" href={routes.code(module.id, { file })} title={file}>{file.split("/").pop()}</a></li>
        ))}
        {children.map((child) => (
          <li key={child.id}><ModuleFiles module={child} modules={modules} onSelect={onSelect} /></li>
        ))}
      </ul>
    </details>
  );
}

// The module's tests, linking to each where it is: in its own test file, or in the module's source.
function Tests({ module }) {
  if (module.tests.length === 0) return <p className="empty-copy">No tests.</p>;
  return (
    <ul className="test-list">
      {module.tests.map((test) => {
        const label = (
          <>
            <span className="test-name">{test.name}</span>
            {test.property && <span className="badge">property</span>}
            {test.summary && <span className="test-summary">{test.summary}</span>}
          </>
        );
        return (
          <li key={`${test.name}:${test.file ?? ""}:${test.line}`}>
            {/* Tests in a file of their own (JavaScript) open that file, and say where it is. */}
            {test.file
              ? (
                <a href={routes.code(module.id, { file: test.file, line: test.line - 1, character: 0 })}>
                  {label}<span className="test-summary">{test.file}:{test.line}</span>
                </a>
              )
              : module.file_backed
                ? <a href={routes.code(module.id, { line: test.line - 1, character: 0 })}>{label}</a>
                : <div>{label}</div>}
          </li>
        );
      })}
    </ul>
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

// A file that specifies a module, with its source a click away. A state model
// is a machine of the module, or a protocol between its participants.
function Spec({ spec, model, onSelect, open = false }) {
  return (
    <details open={open}>
      <summary>
        <code>{spec.path.split("/").pop()}</code>
        {model && <span className="badge">{spec.participants.length > 0 ? "protocol" : "machine"}</span>}
        {spec.summary && <span className="spec-summary">{spec.summary}</span>}
      </summary>
      <p className="spec-path">{spec.path}</p>
      {spec.participants.length > 0 && <Participants spec={spec} onSelect={onSelect} />}
      {spec.imports.length > 0 && (
        <p className="spec-path">Imports {spec.imports.map((path) => path.split("/").pop()).join(", ")}</p>
      )}
      <pre><code>{spec.source}</code></pre>
    </details>
  );
}

function Specs({ specs, empty, model = false, onSelect }) {
  if (specs.length === 0) return <p className="empty-copy">{empty}</p>;
  return (
    <ul className="spec-list">
      {specs.map((spec) => <li key={spec.path}><Spec spec={spec} model={model} onSelect={onSelect} /></li>)}
    </ul>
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

// A crate or package as a whole: its modules' files and its own notes.
function GroupProperties({ name, workspace, notes, onSelect }) {
  const members = workspace.modules.filter((module) => module.crate_name === name);
  // The modules no other module contains: a crate's root, or a package's top-level modules.
  const ids = new Set(workspace.modules.map((module) => module.id));
  const tops = members.filter((module) => containerOf(module.id, ids) === null);
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">{members[0]?.language === "rust" ? "Crate" : "Package"}</div>
        <h2>{name}</h2>
      </header>
      <Section title="Files">
        {tops.map((module) => <ModuleFiles key={module.id} module={module} modules={workspace.modules} onSelect={onSelect} open={tops.length === 1} />)}
      </Section>
      <Notes subject={name} notes={notes} />
    </>
  );
}

function ModuleProperties({ module, workspace, notes, onSelect }) {
  // Protocols modelled elsewhere that name this module as a participant.
  const protocols = workspace.modules
    .filter((other) => other.id !== module.id)
    .flatMap((other) => other.state_models)
    .filter((spec) => spec.participants.some((participant) => participant.modules.includes(module.id)));
  return (
    <>
      <header className="properties-heading">
        <div className="eyebrow">{module.file_backed ? "Module" : "Inline module"}</div>
        <h2>{module.id}</h2>
      </header>
      <Section title="Documentation">
        {module.docs
          ? <Markdown module={module.id}>{module.docs}</Markdown>
          : <p className="empty-copy">No module documentation.</p>}
      </Section>
      <Section title="Files">
        <ModuleFiles module={module} modules={workspace.modules} onSelect={onSelect} open />
      </Section>
      <Notes subject={module.id} notes={notes} />
      <Section title="Tests">
        <Tests module={module} />
      </Section>
      <Section title="State models">
        <Specs specs={module.state_models} empty="No Quint or TLA+ state model." model onSelect={onSelect} />
      </Section>
      {protocols.length > 0 && (
        <Section title="Takes part in">
          <Specs specs={protocols} empty="" model onSelect={onSelect} />
        </Section>
      )}
      <Section title="Oracles">
        <Specs specs={module.oracles} empty="No Lean oracle." onSelect={onSelect} />
      </Section>
    </>
  );
}

const KINDS = { machine: "State machine", protocol: "Protocol", computation: "Computation (Lean oracle)" };

// A machine, protocol or computation of the behaviour map, with its spec and the
// module it is beside; or something outside the workspace, with the protocols it is in.
function BehaviourProperties({ element, workspace, elements, onSelect, onSelectElement }) {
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
        <div className="eyebrow">{KINDS[element.kind]}</div>
        <h2>{element.label.split("\n")[0]}</h2>
      </header>
      <Section title="Beside">
        <p><ModuleLink id={element.module} onSelect={onSelect} /></p>
      </Section>
      {spec && (
        <Section title="Specification">
          <ul className="spec-list"><li><Spec spec={spec} model={element.kind !== "computation"} onSelect={onSelect} open /></li></ul>
        </Section>
      )}
    </>
  );
}

// The sidebar showing what is focused: a module of the workspace (`moduleId`),
// a crate or package (`group`, by name), or an element of the behaviour map
// (`element`). `onSelect(id)` shows a module, `onSelectElement(id)` an element
// of the behaviour map.
export default function Properties({ moduleId, group, element, workspace, notes, elements, onSelect, onSelectElement, onClose }) {
  // A participant of the behaviour map is a module, shown as one.
  const id = element ? (element.kind === "participant" ? element.id : null) : moduleId;
  const module = workspace.modules.find((candidate) => candidate.id === id);
  if (!module && !group && !element) return null;
  return (
    <aside className="properties" aria-label="Properties">
      <button className="properties-close" type="button" aria-label="Close" onClick={onClose}>×</button>
      {group
        ? <GroupProperties key={group} name={group} workspace={workspace} notes={notes} onSelect={onSelect} />
        : module
          ? <ModuleProperties key={module.id} module={module} workspace={workspace} notes={notes} onSelect={onSelect} />
          : <BehaviourProperties element={element} workspace={workspace} elements={elements} onSelect={onSelect} onSelectElement={onSelectElement} />}
    </aside>
  );
}

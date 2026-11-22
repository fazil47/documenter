import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { api, routes, WORKSPACE } from "./api.js";
import Markdown from "./Markdown.jsx";
import { NoteSync } from "./noteSync.js";
import useHelixSetting from "./helixSetting.js";
import PierreEditor from "./PierreEditor.jsx";

// Where the editor's caret is in `text`, as an offset: the head of its primary selection.
function caretOffset(editor, text) {
  const selections = editor?.getViewState().selections ?? [];
  const primary = selections[selections.length - 1];
  if (!primary) return text.length;
  const { line, character } = primary.direction === -1 ? primary.start : primary.end;
  const lines = text.split("\n");
  return lines.slice(0, line).reduce((offset, each) => offset + each.length + 1, 0) + Math.min(character, lines[line]?.length ?? 0);
}

// The drawings `text` embeds, by name: `![Title](name.svg)` gives `name`.
function embeddedDrawings(text) {
  return [...new Set([...text.matchAll(/!\[[^\]]*\]\(([\w-]+)\.svg\)/gu)].map((match) => match[1]))];
}

// The note's own commands on Helix's `:` line: `:insert-drawing <name>` makes a
// drawing at the caret and opens it, as Insert drawing does, and
// `:edit-drawing <name>` opens one the note embeds, completing its name.
const NOTE_COMMANDS = [
  { name: "insert-drawing" },
  { name: "edit-drawing", complete: embeddedDrawings },
];

function DrawingDialog({ onClose, onCreate, busy, error }) {
  const [name, setName] = useState("");
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="drawing-title" onMouseDown={(event) => event.stopPropagation()}>
        <h2 id="drawing-title">Insert drawing</h2>
        <form onSubmit={(event) => { event.preventDefault(); onCreate(name); }}>
          <label>
            Drawing name
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Request flow" />
          </label>
          {error && <p className="form-error">{error}</p>}
          <footer className="modal-actions">
            <button type="button" onClick={onClose}>Cancel</button>
            <button className="primary" type="submit" disabled={busy || !name.trim()}>
              {busy ? "Creating…" : "Create drawing"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
// A note: Markdown with embedded drawings, edited in Source mode with the
// source pages' editor (Helix included), or read in Preview mode. `NoteSync`
// holds the note and saves and reloads it.
export default function NotePage({ moduleId, filename, folder, workspaceRevision }) {
  const [mode, setMode] = useState("preview");
  const [drawingDialog, setDrawingDialog] = useState(false);
  const [drawingBusy, setDrawingBusy] = useState(false);
  const [drawingError, setDrawingError] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [helixEnabled, toggleHelixSetting] = useHelixSetting(setSettingsError);
  const [editor, setEditor] = useState(undefined);
  const helixActions = useRef(undefined);
  // Set when the page leaves on purpose, so it does not ask whether to.
  const leaving = useRef(false);
  const seenWorkspaceRevision = useRef(workspaceRevision);
  const [, rerender] = useReducer((count) => count + 1, 0);
  // One per page: App gives each note its own NotePage.
  const [sync] = useState(() => {
    const values = { module: moduleId, file: filename };
    const server = {
      fetch: () => api("/api/note", {}, values),
      save: (content, revision) => api("/api/note", { method: "PUT", body: JSON.stringify({ content, revision }) }, values),
    };
    return new NoteSync(server, rerender);
  });
  const { document, content, dirty, status, error, warning: externalChange } = sync;

  useEffect(() => {
    sync.load();
  }, [sync]);

  useEffect(() => {
    if (seenWorkspaceRevision.current === workspaceRevision) return;
    seenWorkspaceRevision.current = workspaceRevision;
    sync.refresh();
  }, [workspaceRevision, sync]);

  const saveContent = useCallback((...values) => sync.save(...values), [sync]);

  // The editor keeps its own text while typing; it is given the note again only
  // when the text changed other than by typing in it (a load, a reload, discarded
  // edits), or when Source mode opens.
  const typed = useRef(null);
  const [editorFile, setEditorFile] = useState(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (mode !== "source") {
      typed.current = null;
      setEditorFile(null);
      return;
    }
    if (!document || content === typed.current) return;
    typed.current = content;
    setEditorFile({ name: filename, contents: content });
    setGeneration((current) => current + 1);
  }, [mode, document, content, filename]);

  // Opening Source mode puts the caret in the editor, as a code page does.
  useEffect(() => { editor?.focus(); }, [editor]);

  const onEditChange = useCallback((event) => {
    typed.current = event.file.contents;
    sync.edit(event.file.contents);
  }, [sync]);

  const leave = useCallback(() => {
    leaving.current = true;
    window.location.assign(routes.graph({ focus: moduleId }));
  }, [moduleId]);

  // Saves the note if it needs it, then opens one of its drawings.
  const openDrawing = useCallback(async (drawing) => {
    if (sync.dirty && !(await saveContent())) return;
    leaving.current = true;
    window.location.assign(routes.drawing(moduleId, drawing, { from: filename }));
  }, [sync, saveContent, moduleId, filename]);

  // The latest `createDrawing`, which reads this render's state.
  const createDrawingRef = useRef(undefined);

  // Returns an error for the Helix status line when the command cannot run.
  const onHelixCommand = useCallback((command) => {
    if (command.type === "page") {
      const name = command.args.join(" ").replace(/\.svg$/iu, "");
      if (!name) return `usage: :${command.name} <name>`;
      if (command.name === "insert-drawing") {
        createDrawingRef.current(name, (message) => helixActions.current?.notify(message, true));
        return undefined;
      }
      if (!embeddedDrawings(sync.content).includes(name)) return `this note has no drawing named ${name}`;
      openDrawing(`${name}.svg`);
      return undefined;
    }
    if (command.type === "write") {
      if (!command.quit) saveContent();
      else if (!sync.dirty) leave();
      else saveContent().then((saved) => saved && leave());
    } else if (command.type === "quit") {
      if (sync.dirty && !command.force) return "unsaved changes; use :q! to discard them or :wq to save first";
      leave();
    } else if (command.type === "reload") {
      sync.discard();
    } else if (command.type === "navigate") {
      return "notes have no language server";
    }
    return undefined;
  }, [sync, saveContent, leave, openDrawing]);

  useEffect(() => {
    const keydown = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      // Cmd+E as in Obsidian, or Cmd+Enter.
      if (event.key === "Enter" || event.key.toLowerCase() === "e") {
        event.preventDefault();
        event.stopPropagation();
        setMode((current) => (current === "source" ? "preview" : "source"));
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        saveContent();
      }
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [saveContent]);

  useEffect(() => {
    // Reads the note now, not as of the last render: `:wq` leaves right after its save.
    const beforeUnload = (event) => {
      if (!sync.dirty || leaving.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [sync]);

  // Errors go to the dialog, or to `fail` when it is a Helix command's.
  async function createDrawing(name, fail = setDrawingError) {
    setDrawingBusy(true);
    setDrawingError("");
    const saved = dirty ? await saveContent() : document;
    if (!saved) {
      setDrawingBusy(false);
      return;
    }
    try {
      const drawing = await api("/api/drawings", {
        method: "POST",
        body: JSON.stringify({ module: moduleId, document: filename, name }),
      });
      // The editor's text now, not when the dialog opened, so typing meanwhile is kept.
      const current = sync.content;
      const position = caretOffset(editor, current);
      const before = current.slice(0, position);
      const after = current.slice(position);
      const prefix = before && !before.endsWith("\n") ? "\n\n" : before.endsWith("\n\n") ? "" : "\n";
      const suffix = after && !after.startsWith("\n") ? "\n\n" : "\n";
      const next = `${before}${prefix}${drawing.markdown}${suffix}${after}`;
      const withDrawing = await saveContent(next, saved.revision);
      if (!withDrawing) throw new Error("Drawing was created, but its Markdown link could not be saved.");
      window.location.assign(routes.drawing(moduleId, drawing.filename, { from: filename }));
    } catch (reason) {
      fail(reason.message);
      setDrawingBusy(false);
    }
  }
  createDrawingRef.current = createDrawing;

  if (!document && error) {
    return <main className="centered-state"><h1>Note unavailable</h1><p>{error}</p></main>;
  }
  if (!document) return <main className="centered-state"><p>Loading note…</p></main>;

  return (
    <main className="editor-page">
      <header className="topbar editor-toolbar">
        <a className="brand" href={routes.graph()}>{folder}</a>
        <a className="back-link" href={routes.graph({ focus: moduleId })}>← {moduleId === WORKSPACE ? folder : moduleId}</a>
        <div className="mode-toggle" aria-label="note mode">
          <button className={mode === "source" ? "active" : ""} type="button" onClick={() => setMode("source")}>Source</button>
          <button className={mode === "preview" ? "active" : ""} type="button" onClick={() => setMode("preview")}>Preview</button>
        </div>
        {mode === "source" && helixEnabled !== undefined && (
          <>
            <button className={helixEnabled ? "toggle active" : "toggle"} type="button" aria-pressed={helixEnabled} onClick={() => { toggleHelixSetting(); editor?.focus(); }}>Helix</button>
            <button type="button" onClick={() => setDrawingDialog(true)}>Insert drawing</button>
          </>
        )}
        <button className="primary" type="button" onClick={() => saveContent()} disabled={!dirty}>Save</button>
        <span className={`save-status ${error || settingsError ? "error" : ""}`}>{error || settingsError || status}</span>
      </header>
      {externalChange && (
        <div className="conflict-banner">
          This note changed outside this editor.
          <button type="button" onClick={() => sync.discard()}>Discard local edits and reload</button>
        </div>
      )}
      {mode === "source" ? (
        // The editor waits for the Helix setting, so no keys type as plain text.
        editorFile && helixEnabled !== undefined && (
          <PierreEditor
            file={editorFile}
            editing
            editStateKey={`note:${moduleId}:${filename}:${generation}`}
            onEditChange={onEditChange}
            onEditor={setEditor}
            helixEnabled={helixEnabled}
            onCommand={onHelixCommand}
            commands={NOTE_COMMANDS}
            actionsRef={helixActions}
          />
        )
      ) : (
        <div className="preview-shell">
          <Markdown module={moduleId} document={filename}>{content}</Markdown>
        </div>
      )}
      {drawingDialog && (
        <DrawingDialog
          busy={drawingBusy}
          error={drawingError}
          onClose={() => { if (!drawingBusy) setDrawingDialog(false); }}
          onCreate={createDrawing}
        />
      )}
    </main>
  );
}

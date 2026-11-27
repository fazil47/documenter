import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtualizer } from "@pierre/diffs";
import { EditProvider, File, VirtualizerContext } from "@pierre/diffs/react";
import { Editor } from "@pierre/diffs/edit";

import { changeStyles, removedAnnotations } from "./gitChanges.js";
import useHelix from "./useHelix.js";

const createEditor = (type, options, key) => new Editor(type, options, key);

const fileOptions = {
  theme: { dark: "pierre-dark", light: "pierre-light" },
  // Follows the system appearance, like the rest of the workspace UI.
  themeType: "system",
  preferredHighlighter: "shiki-js",
  // Lets Helix mode turn Pierre's caret into a block cursor through inherited
  // variables, and a shift that useHelix sets on the carets themselves.
  // Pierre's own rules are unlayered, so these layered overrides need !important.
  unsafeCSS: `[data-caret] {
    width: var(--helix-caret-width, 2px) !important;
    translate: var(--helix-caret-shift, 0 0);
    z-index: var(--helix-caret-layer, 2) !important;
    animation-name: var(--helix-caret-animation, blinking) !important;
  }`,
};

// Lines a change removed, shown inline where they were (see `removedAnnotations`).
function renderRemoved(annotation) {
  return <pre className={`git-removed-lines ${annotation.metadata.staged ? "staged" : ""}`}>{annotation.metadata.removed.join("\n")}</pre>;
}

const MODE_LABELS = { normal: "NOR", insert: "INS", select: "SEL" };

function HelixStatus({ status, children }) {
  const { mode, pending, prompt, message, recording } = status;
  return (
    <footer className={`helix-status helix-${mode}`}>
      <span className="helix-mode">{MODE_LABELS[mode]}</span>
      {prompt?.completions && (
        <ul className="helix-completions" aria-label="Completions">
          {prompt.completions.map((item, index) => (
            <li key={item} className={index === prompt.choice ? "chosen" : ""}>{item}</li>
          ))}
        </ul>
      )}
      {prompt ? (
        <span className="helix-prompt">{prompt.label}{prompt.text}<span className="helix-prompt-cursor" /></span>
      ) : (
        <span className={`helix-message ${message?.error ? "error" : ""}`}>{message?.text}</span>
      )}
      {recording && <span className="helix-recording">[recording {recording}]</span>}
      {children}
      <span className="helix-pending">{pending}</span>
    </footer>
  );
}

// Pierre's editor over `file` ({ name, contents }), driven by Helix keys and
// with Helix's status line while `helixEnabled`. Pierre edits while `editing`;
// ending the edit session hands the final file to `onEditComplete`. The page
// gets the editor through `onEditor` (undefined while detached) and Helix's
// actions through `actionsRef`; `onCommand` runs Helix's commands, including
// the page's own `commands` on the `:` line (see `HelixState.handleKey`), and
// `statusExtra` shows in the status line. `changes` since the last commit (see
// `lineChanges`) mark the gutter, and with `showChanges` also show inline.
export default function PierreEditor({
  file,
  editing,
  editStateKey,
  onEditChange,
  onEditComplete,
  onEditor,
  helixEnabled,
  onCommand,
  actionsRef,
  statusExtra,
  commands,
  changes,
  showChanges = false,
}) {
  const [editor, setEditor] = useState(undefined);
  const [frame, setFrame] = useState(null);
  // Renders only the lines in and near view, so the cost of a key or a scroll
  // does not grow with the file. The editor frame is the scroller it watches;
  // set up from its ref, as Pierre's own Virtualizer does, the File's ref has
  // already queued its connection.
  const [virtualizer] = useState(() => new Virtualizer());
  const frameRef = useCallback((node) => {
    setFrame(node);
    if (node) virtualizer.setup(node);
    else virtualizer.cleanUp();
  }, [virtualizer]);

  useEffect(() => { onEditor?.(editor); }, [editor, onEditor]);
  // A page keeps no editor once this one is gone.
  useEffect(() => () => onEditor?.(undefined), [onEditor]);

  // Saving ends the edit session and starts another with a new editor, which
  // takes over the old one's scroll position and, if it had it, the focus.
  const frameNode = useRef(null);
  frameNode.current = frame;
  const resume = useRef(null);
  const editorOptions = useMemo(() => ({
    onAttach: (attached) => {
      setEditor(attached);
      const saved = resume.current;
      resume.current = null;
      if (!saved) return;
      requestAnimationFrame(() => {
        if (frameNode.current) frameNode.current.scrollTop = saved.scrollTop;
        if (saved.focused) attached.focus({ preventScroll: true });
      });
    },
  }), []);
  // Read as editing turns off, before Pierre ends the session and drops the focus.
  const wasEditing = useRef(editing);
  if (wasEditing.current && !editing && frame) {
    resume.current = { scrollTop: frame.scrollTop, focused: frame.contains(document.activeElement) };
  }
  wasEditing.current = editing;
  const complete = useCallback((event) => {
    setEditor(undefined);
    return onEditComplete?.(event) ?? "reject";
  }, [onEditComplete]);

  const [helixStatus, actions] = useHelix({ editor, container: frame, enabled: helixEnabled, fileName: file?.name, onCommand, commands, changes });

  // What changed since the last commit, in the gutter, and inline when `showChanges`.
  const [changeSheet] = useState(() => new CSSStyleSheet());
  useEffect(() => {
    const root = frame?.querySelector("diffs-container")?.shadowRoot;
    if (!root || !editor) return;
    if (!root.adoptedStyleSheets.includes(changeSheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, changeSheet];
    changeSheet.replaceSync(changeStyles(changes ?? [], showChanges));
  }, [frame, editor, changes, showChanges, changeSheet]);
  const annotations = useMemo(() => (showChanges && changes ? removedAnnotations(changes) : []), [showChanges, changes]);
  if (actionsRef) actionsRef.current = actions;

  return (
    <>
      <div ref={frameRef} className={`code-editor ${helixEnabled ? `helix-${helixStatus.mode}` : ""}`}>
        <div className="code-content">
          <VirtualizerContext.Provider value={virtualizer}>
            <EditProvider createEditor={createEditor}>
              <File
                key={editStateKey}
                file={file}
                options={fileOptions}
                edit={editing}
                editStateKey={editStateKey}
                editorOptions={editorOptions}
                lineAnnotations={annotations}
                renderAnnotation={renderRemoved}
                onEditChange={onEditChange}
                onEditComplete={complete}
              />
            </EditProvider>
          </VirtualizerContext.Provider>
        </div>
        {helixEnabled && helixStatus.labels?.length > 0 && (
          <div className="helix-labels" aria-hidden="true">
            {helixStatus.labels.map(({ text, left, top, width, height, font }) => (
              <span key={`${left}:${top}`} style={{ left, top, width, height, font, fontWeight: 700, lineHeight: `${height}px` }}>{text}</span>
            ))}
          </div>
        )}
      </div>
      {helixEnabled && <HelixStatus status={helixStatus}>{statusExtra}</HelixStatus>}
    </>
  );
}

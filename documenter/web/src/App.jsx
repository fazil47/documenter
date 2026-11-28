import { lazy, Suspense, useCallback, useEffect, useState } from "react";

import { api, apiUrl, routes, token } from "./api.js";
import GraphPage from "./GraphPage.jsx";

const CodePage = lazy(() => import("./CodePage.jsx"));
const NotePage = lazy(() => import("./NotePage.jsx"));
const DrawingPage = lazy(() => import("./DrawingPage.jsx"));

function route() {
  const segments = window.location.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));
  if (segments.length === 0) return { name: "graph" };
  // Modules used to have pages of their own; links to them open the graph on the module.
  if (segments[0] === "modules" && segments.length === 2) {
    window.history.replaceState(null, "", routes.graph({ focus: segments[1] }));
    return { name: "graph" };
  }
  if (segments[0] === "code" && segments.length === 2) {
    // `file` opens one of the module's test files or specs instead of its
    // source; `from` is the Behaviour view element a spec was opened from.
    const params = new URLSearchParams(window.location.search);
    return { name: "code", module: segments[1], file: params.get("file") || undefined, from: params.get("from") || undefined, view: params.get("view") || undefined };
  }
  if (segments[0] === "notes" && segments.length === 3) {
    return { name: "note", module: segments[1], file: segments[2] };
  }
  if (segments[0] === "drawings" && segments.length === 3) {
    return { name: "drawing", module: segments[1], file: segments[2] };
  }
  return { name: "not-found" };
}

export default function App() {
  const [workspace, setWorkspace] = useState(null);
  const [notes, setNotes] = useState({});
  // What changed since the last commit (see the server's `Changes`).
  const [changes, setChanges] = useState(null);
  // The workspace's folder name, shown where editors show a project's.
  const [folder, setFolder] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");

  const loadWorkspace = useCallback(async () => {
    try {
      const response = await api("/api/workspace");
      setWorkspace(response.workspace);
      setNotes(response.notes);
      setChanges(response.changes);
      setFolder(response.folder);
      setRevision(response.revision);
      setError("");
    } catch (reason) {
      setError(reason.message);
    }
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    loadWorkspace();
    const events = new EventSource(apiUrl("/api/events"));
    events.onmessage = loadWorkspace;
    return () => events.close();
  }, [loadWorkspace]);

  if (!token) {
    return <main className="centered-state"><h1>Missing session token</h1><p>Open this page from the Documenter code action.</p></main>;
  }
  if (!workspace && error) {
    return <main className="centered-state"><h1>Unable to load workspace</h1><p>{error}</p><button type="button" onClick={loadWorkspace}>Try again</button></main>;
  }
  if (!workspace) {
    return <main className="centered-state"><div className="loading-mark" /><p>Analyzing Rust modules…</p></main>;
  }

  const current = route();
  if (current.name === "graph") return <GraphPage workspace={workspace} changes={changes} notes={notes} folder={folder} />;
  if (current.name === "note") {
    return (
      <Suspense fallback={<main className="centered-state"><p>Loading note…</p></main>}>
        <NotePage
          key={`${current.module}/${current.file}`}
          moduleId={current.module}
          filename={current.file}
          folder={folder}
          workspaceRevision={revision}
        />
      </Suspense>
    );
  }
  if (current.name === "code") {
    return (
      <Suspense fallback={<main className="centered-state"><p>Loading code editor…</p></main>}>
        <CodePage moduleId={current.module} testFile={current.file} from={current.from} fromView={current.view} folder={folder} workspaceRevision={revision} />
      </Suspense>
    );
  }
  if (current.name === "drawing") {
    return (
      <Suspense fallback={<main className="centered-state"><p>Loading drawing editor…</p></main>}>
        <DrawingPage moduleId={current.module} filename={current.file} folder={folder} workspaceRevision={revision} />
      </Suspense>
    );
  }
  return <NotFound label="Page not found" />;
}

function NotFound({ label }) {
  return (
    <main className="centered-state">
      <h1>{label}</h1>
      <a href={routes.graph()}>Return to module graph</a>
    </main>
  );
}

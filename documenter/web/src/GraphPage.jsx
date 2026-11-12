import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import cytoscape from "cytoscape";
import elk from "cytoscape-elk";

import { routes } from "./api.js";
import LanguageIcon from "./LanguageIcon.jsx";
import { behaviourElements, graphElements, shownModule } from "./graph.js";

cytoscape.use(elk);

const layoutOptions = {
  name: "elk",
  nodeDimensionsIncludeLabels: true,
  fit: true,
  padding: 48,
  animate: false,
  elk: {
    algorithm: "layered",
    "elk.direction": "RIGHT",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.layered.spacing.nodeNodeBetweenLayers": "72",
    // Crates and packages are far apart, so separate graphs read as separate.
    "elk.spacing.nodeNode": "120",
    "elk.edgeRouting": "ORTHOGONAL",
  },
  // Cytoscape pads each group's box and draws its label above it, which ELK
  // does not know about; the same room in ELK keeps groups and labels apart.
  nodeLayoutOptions: (node) => (node.isParent()
    ? { "elk.padding": "[top=60,left=32,bottom=32,right=32]", "elk.spacing.nodeNode": "38" }
    : {}),
};

// The behaviour map is laid out by its links, top down: protocols above their
// participants, and what uses something above it. What nothing links is packed
// into its own box.
const behaviourLayout = {
  ...layoutOptions,
  elk: {
    ...layoutOptions.elk,
    "elk.direction": "DOWN",
    "elk.spacing.nodeNode": "56",
    "elk.layered.spacing.nodeNodeBetweenLayers": "88",
    "elk.edgeRouting": "POLYLINE",
  },
  nodeLayoutOptions: (node) => (node.isParent()
    ? { "elk.padding": "[top=60,left=32,bottom=32,right=32]", "elk.hierarchyHandling": "SEPARATE_CHILDREN", "elk.algorithm": "rectpacking" }
    : {}),
};

const layoutFor = (view) => (view === "behaviour" ? behaviourLayout : layoutOptions);

// Camera moves, and Reset layout's node moves.
const animation = { animate: true, animationDuration: 450, animationEasing: "ease-in-out-cubic" };
const cameraMove = { duration: animation.animationDuration, easing: animation.animationEasing };

const PADDING = 48;


// Undoes what focusing changed on the graph's elements.
function clearFocus(graph) {
  graph.elements().removeClass("faded focus");
}

function focusFromUrl() {
  return new URLSearchParams(window.location.search).get("focus");
}

// Which map the page shows: the modules, or their behaviour (`?view=behaviour`).
function viewFromUrl() {
  return new URLSearchParams(window.location.search).get("view") === "behaviour" ? "behaviour" : "modules";
}

// The first paragraph of a module's docs.
function summary(docs) {
  return (docs || "").trim().split(/\n\s*\n/)[0].replace(/\s+/g, " ").replaceAll("`", "");
}

// The focus card's width and margins: in focus mode the camera keeps clear of it
// when the canvas is wide enough.
const CARD_INSET = 332;

// The viewport that centers `box` right of a `left` inset, zoomed to fit but never
// past full size, so a small graph is not blown up.
function centeredView(graph, box, left = 0) {
  const width = graph.width() - left;
  const fit = Math.min(1, (width - 2 * PADDING) / (box.x2 - box.x1), (graph.height() - 2 * PADDING) / (box.y2 - box.y1));
  const zoom = Math.max(graph.minZoom(), fit);
  return {
    zoom,
    pan: { x: left + (width - (box.x1 + box.x2) * zoom) / 2, y: (graph.height() - (box.y1 + box.y2) * zoom) / 2 },
  };
}

const fullView = (graph) => centeredView(graph, graph.elements().boundingBox());

// What the focus card shows for an element of the behaviour map: a machine, a
// protocol, a computation or something outside the workspace, each with links
// to the modules it concerns; a module's card is `moduleCard`'s.
function behaviourCard(element, workspace, elements, oracles) {
  if (!element) return null;
  const owner = workspace.modules.find((module) => module.id === element.module);
  const spec = owner && [...owner.state_models, ...owner.oracles].find((candidate) => candidate.path === element.path);
  const moduleLink = (id) => ({ key: id, text: id, href: routes.module(id) });
  if (element.kind === "machine") {
    return {
      title: element.label.split("\n")[0],
      summary: spec?.summary || "No summary.",
      label: "State machine of",
      links: [moduleLink(element.module)],
      inspect: `${routes.module(element.module)}#state-model`,
    };
  }
  if (element.kind === "protocol") {
    const outside = spec.participants.filter((participant) => participant.boundary !== null);
    return {
      title: element.label,
      summary: spec.summary || "No summary.",
      detail: outside.length > 0
        ? `Outside the workspace: ${outside.map((participant) => participant.boundary).join(", ")}.`
        : "",
      label: "Between",
      links: [...new Set(spec.participants.flatMap((participant) => participant.modules))].map(moduleLink),
      inspect: `${routes.module(element.module)}#state-model`,
    };
  }
  if (element.kind === "computation") {
    return {
      title: element.label,
      summary: spec?.summary || "No summary.",
      label: "Lean oracle of",
      links: [moduleLink(element.module)],
      inspect: `${routes.module(element.module)}#oracles`,
    };
  }
  if (element.kind === "boundary") {
    const protocols = elements.filter((other) => other.data.target === element.id).map((other) => other.data.source);
    return {
      title: element.label,
      summary: "Outside the workspace: the code does not control it, so the protocols it takes part in depend on it.",
      label: "In",
      links: protocols.map((id) => ({
        key: id,
        text: elements.find((other) => other.data.id === id)?.data.label ?? id,
        href: routes.graph({ view: "behaviour", focus: id }),
      })),
    };
  }
  return moduleCard(workspace.modules.find((module) => module.id === element.id), oracles);
}

// What the focus card shows for a module: its docs and links to its oracles,
// and those of modules folded into it, on their modules' pages.
function moduleCard(module, oracles) {
  if (!module) return null;
  return {
    title: module.id === module.crate_name ? module.id : module.name,
    summary: summary(module.docs) || "No module documentation.",
    label: "Oracles:",
    links: oracles.filter((oracle) => oracle.shown === module.id).map((oracle) => ({
      key: oracle.path,
      text: oracle.path.split("/").pop(),
      href: `${routes.module(oracle.owner)}#oracles`,
    })),
    inspect: routes.module(module.id),
  };
}

// A node's label width, from its longest line in the labels' monospace font.
// Not Cytoscape's "label" width: that is 0 until the label is measured, and
// Cytoscape caches a node found that way as taking no space, so layouts would
// pack it as a dot.
const labelWidth = (node) => 7.3 * Math.max(...node.data("label").split("\n").map((line) => line.length));

// Cytoscape draws on a canvas, so it takes the stylesheet's theme colors as values.
function graphStyle() {
  const styles = getComputedStyle(document.documentElement);
  const color = (name) => styles.getPropertyValue(name).trim();
  return [
    // No grey circle where the background is pressed.
    {
      selector: "core",
      style: { "active-bg-opacity": 0 },
    },
    {
      selector: "node[item]",
      style: {
        shape: "round-rectangle",
        width: labelWidth,
        height: 34,
        padding: "14px",
        label: "data(label)",
        "font-family": "IBM Plex Mono, ui-monospace, monospace",
        "font-size": 12,
        "font-weight": 600,
        color: color("--text"),
        "background-color": color("--button"),
        "border-color": color("--border-hover"),
        "border-width": 1,
        "text-valign": "center",
        "text-halign": "center",
      },
    },
    {
      // A module without a file of its own, such as a package with no index.
      selector: "node[item][!fileBacked]",
      style: {
        "border-style": "dashed",
        "background-color": color("--surface-hover"),
      },
    },
    {
      // Labelled by an HTML overlay with the language's icon (see GraphPage).
      selector: "node[box]",
      style: {
        shape: "round-rectangle",
        padding: "28px",
        "background-color": color("--surface"),
        "background-opacity": 0.72,
        "border-color": color("--border-strong"),
        "border-width": 1,
        // Not grabbable: pressing inside a box pans, as on the background.
        events: "no",
      },
    },
    {
      selector: "edge",
      style: {
        width: 1.5,
        "line-color": color("--border-hover"),
        "target-arrow-color": color("--text-faint"),
        "target-arrow-shape": "triangle",
        "curve-style": "taxi",
        "taxi-direction": "rightward",
        "taxi-turn": 24,
        opacity: 0.72,
      },
    },
    // The behaviour map's kinds of element (see `behaviourElements`).
    {
      selector: "node[kind]",
      style: { "text-wrap": "wrap" },
    },
    {
      selector: "node[kind = 'machine']",
      style: { height: 48, "border-width": 2, "border-color": "#0f766e", shape: "round-rectangle" },
    },
    {
      selector: "node[kind = 'protocol']",
      style: { "background-color": "#c2410c", "border-width": 0, color: "#ffffff", shape: "round-rectangle" },
    },
    {
      selector: "node[kind = 'computation']",
      // With room for the slanted sides instead of padding.
      style: { shape: "round-hexagon", height: 52, padding: 0, width: (node) => labelWidth(node) + 48, "background-color": "#ede9fe", "border-width": 0, color: "#3b0f8a" },
    },
    {
      selector: "node[kind = 'boundary']",
      style: { "border-style": "dashed", "border-color": color("--text-faint") },
    },
    {
      selector: "edge[?uses]",
      style: { "curve-style": "bezier", "target-arrow-shape": "triangle", "arrow-scale": 0.8 },
    },
    {
      selector: "edge[?protocol]",
      style: {
        width: 2,
        "line-color": "#c2410c",
        "target-arrow-shape": "none",
        "curve-style": "bezier",
        // The role by the participant it names, so lines from one protocol do not
        // pile their labels up midway.
        "target-label": "data(label)",
        "target-text-offset": 40,
        "font-size": 10,
        "font-family": "Inter, system-ui, sans-serif",
        color: color("--text-muted"),
        "text-background-color": color("--surface"),
        "text-background-opacity": 1,
        "text-background-padding": "2px",
        opacity: 0.9,
      },
    },
    // Focus mode: what the focused node does not depend on fades.
    {
      selector: ".faded",
      style: { opacity: 0.15 },
    },
    // A box's opacity multiplies into its children's, so a faded box fades only itself.
    {
      selector: "node[box].faded",
      style: { opacity: 1, "background-opacity": 0.2, "border-opacity": 0.2 },
    },
    {
      selector: "node.focus",
      style: {
        "border-color": color("--accent"),
        "border-width": 2,
        "border-style": "solid",
      },
    },
  ];
}

// The module graph, or the behaviour map. Clicking a node focuses it: the camera
// moves to it and what it depends on (in the behaviour map, what it is
// connected to), everything else fades, and a card shows what it is.
export default function GraphPage({ workspace }) {
  const containerRef = useRef(null);
  const graphRef = useRef(null);
  // Each box's label overlay (a crate's, a package's, or the behaviour map's
  // box of what nothing links), by box id.
  const labelsRef = useRef(new Map());
  const [query, setQuery] = useState("");
  // The graph whose initial layout has finished, so focus can be applied to it.
  const [readyGraph, setReadyGraph] = useState(null);
  const [focus, setFocus] = useState(focusFromUrl);
  const [view, setView] = useState(viewFromUrl);
  const elements = useMemo(
    () => (view === "behaviour" ? behaviourElements(workspace) : graphElements(workspace)),
    [workspace, view],
  );
  const boxes = useMemo(() => elements.filter((element) => element.data.box).map((element) => element.data), [elements]);
  // Every oracle, with the module it sits beside and the module node showing that one.
  const oracles = useMemo(() => workspace.modules.flatMap((module) => module.oracles.map((oracle) => ({
    ...oracle,
    owner: module.id,
    shown: shownModule(workspace, module.id),
  }))), [workspace]);
  // A folded module has no node of its own, so its focus goes to the node showing it.
  const focused = focus && (view === "behaviour" ? focus : shownModule(workspace, focus));
  const card = view === "behaviour"
    ? behaviourCard(elements.find((element) => element.data.id === focused)?.data, workspace, elements, oracles)
    : moduleCard(workspace.modules.find((module) => module.id === focused), oracles);

  // Focus changes are browser history entries, so back steps out of them.
  const focusOn = useCallback((id) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("focus", id);
    else url.searchParams.delete("focus");
    if (url.href !== window.location.href) window.history.pushState(null, "", url);
    setFocus(id);
  }, []);

  // A view change is a browser history entry too.
  function showView(next) {
    if (next === view) return;
    window.history.pushState(null, "", routes.graph({ view: next === "behaviour" ? next : "" }));
    setFocus(null);
    setView(next);
  }

  useEffect(() => {
    // Links from before the Oracles view was removed name it; forget it.
    const url = new URL(window.location.href);
    if (url.searchParams.get("view") === "oracles") {
      url.searchParams.delete("view");
      window.history.replaceState(window.history.state, "", url);
    }
    const restore = () => {
      setFocus(focusFromUrl());
      setView(viewFromUrl());
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  useEffect(() => {
    if (!focus) return undefined;
    const leave = (event) => {
      if (event.key === "Escape") focusOn(null);
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [focus, focusOn]);

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const graph = cytoscape({
      container: containerRef.current,
      elements,
      minZoom: 0.15,
      maxZoom: 3,
      wheelSensitivity: 0.18,
      style: graphStyle(),
      layout: { name: "preset" },
    });
    graph.on("tap", "node[item]", (event) => focusOn(event.target.data("item")));
    graph.on("tap", (event) => {
      if (event.target === graph) focusOn(null);
    });
    // Keeps the box labels above their boxes while panning, zooming, and animating.
    graph.on("render", () => {
      // Hidden while the graph is hidden for its first layout, and faded with their boxes.
      const laidOut = containerRef.current?.style.visibility !== "hidden";
      for (const [id, label] of labelsRef.current) {
        const box = graph.getElementById(id);
        if (!laidOut || box.empty()) {
          label.style.display = "none";
          continue;
        }
        const bounds = box.renderedBoundingBox({ includeLabels: false });
        label.style.display = "";
        label.style.opacity = box.hasClass("faded") ? 0.15 : 1;
        label.style.transform = `translate(${bounds.x1}px, ${bounds.y1}px) scale(${graph.zoom()}) translateY(calc(-100% - 8px))`;
      }
    });
    graphRef.current = graph;
    // Hidden until laid out and focused, so the unarranged graph never shows.
    containerRef.current.style.visibility = "hidden";
    const initial = graph.layout({ ...layoutFor(view), fit: false });
    initial.one("layoutstop", () => {
      if (graphRef.current !== graph) return;
      setReadyGraph(graph);
    });
    initial.run();
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const restyle = () => graph.style(graphStyle());
    scheme.addEventListener("change", restyle);
    return () => {
      scheme.removeEventListener("change", restyle);
      graphRef.current = null;
      graph.destroy();
    };
  }, [elements, view, focusOn]);

  // Before paint, so a page opened already focused never shows the full graph.
  useLayoutEffect(() => {
    const graph = graphRef.current;
    // Until a new graph's first layout finishes, focus waits for it.
    if (!graph || readyGraph !== graph) return;
    // The first focus on a new graph is where the page opens, so it is not animated.
    const animate = graph.scratch("shown") === true;
    graph.scratch("shown", true);
    containerRef.current.style.visibility = "";
    // Shows the box labels, which stay hidden until now (see the render handler).
    graph.emit("render");
    const node = focused ? graph.getElementById(focused) : graph.collection();
    const kept = view === "behaviour" ? node.closedNeighborhood() : node.union(node.successors());
    graph.stop(true);
    graph.batch(() => {
      clearFocus(graph);
      if (node.empty()) return;
      graph.elements().not(kept.union(kept.nodes().ancestors())).addClass("faded");
      node.addClass("focus");
    });
    const inset = graph.width() >= 2 * CARD_INSET ? CARD_INSET : 0;
    const camera = node.empty() ? fullView(graph) : centeredView(graph, kept.nodes().boundingBox(), inset);
    if (animate) graph.animate(camera, cameraMove);
    else graph.viewport(camera);
  }, [focused, readyGraph, view]);

  function search(event) {
    event.preventDefault();
    const normalized = query.trim().toLowerCase();
    if (!normalized || !graphRef.current) return;
    // Folded modules have no node of their own, so search the graph's nodes, by
    // id, by what they show, and (in the behaviour map) by the module they model.
    const match = graphRef.current
      .nodes("[item]")
      .filter((node) => ["item", "label", "module"].some((field) => node.data(field)?.toLowerCase().includes(normalized)))[0];
    if (match) focusOn(match.data("item"));
  }

  function resetLayout() {
    const graph = graphRef.current;
    focusOn(null);
    if (!graph) return;
    graph.stop(true);
    graph.nodes().stop(true);
    clearFocus(graph);
    // The camera follows once the nodes have moved, so it never races the layout's own.
    const layout = graph.layout({ ...layoutFor(view), ...animation, fit: false });
    layout.one("layoutstop", () => graph.animate(fullView(graph), cameraMove));
    layout.run();
  }

  return (
    <main className="graph-page">
      <header className="topbar graph-toolbar">
        <a className="brand" href={routes.graph()}>documenter</a>
        <div className="mode-toggle" role="group" aria-label="Map">
          <button className={view === "modules" ? "active" : ""} type="button" onClick={() => showView("modules")}>Modules</button>
          <button className={view === "behaviour" ? "active" : ""} type="button" onClick={() => showView("behaviour")}>Behaviour</button>
        </div>
        <form className="graph-search" onSubmit={search}>
          <label className="sr-only" htmlFor="module-search">Find module</label>
          <input
            id="module-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={view === "behaviour" ? "Find a machine, protocol, module…" : "Find a module…"}
          />
        </form>
        <button type="button" onClick={() => (focus ? focusOn(null) : graphRef.current?.animate(fullView(graphRef.current), cameraMove))}>Fit</button>
        <button type="button" onClick={resetLayout}>Reset layout</button>
      </header>
      {workspace.warnings.length > 0 && (
        <div className="warning-strip">{workspace.warnings.length} analysis warning(s)</div>
      )}
      <div className="graph-stage">
        <div className="graph-canvas" ref={containerRef} aria-label={view === "behaviour" ? "Behaviour map" : "Module dependency graph"} />
        {boxes.map((box) => (
          <div
            key={box.id}
            className="box-label"
            style={{ display: "none" }}
            ref={(label) => {
              if (label) labelsRef.current.set(box.id, label);
              else labelsRef.current.delete(box.id);
            }}
          >
            <LanguageIcon language={box.language} />
            {box.label}
          </div>
        ))}
        {card && (
          <section className="focus-card">
            <h2>{card.title}</h2>
            <p>{card.summary}</p>
            {card.detail && <p className="focus-detail">{card.detail}</p>}
            {card.links.length > 0 && (
              <div className="focus-links">
                {card.label}{" "}
                {card.links.map((link, index) => (
                  <span key={link.key}>
                    {index > 0 && ", "}
                    <a href={link.href}>{link.text}</a>
                  </span>
                ))}
              </div>
            )}
            {card.inspect && <a className="button" href={card.inspect}>Inspect</a>}
          </section>
        )}
      </div>
    </main>
  );
}

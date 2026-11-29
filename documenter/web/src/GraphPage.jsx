import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import cytoscape from "cytoscape";
import elk from "cytoscape-elk";

import { routes, WORKSPACE } from "./api.js";
import LanguageIcon from "./LanguageIcon.jsx";
import Properties from "./Properties.jsx";
import { behaviourElements, boxId, boxName, graphElements, machineChain, machineElements, machineName, rootMachine, shownModule } from "./graph.js";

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

// A state diagram reads left to right, from its initial state.
const machineLayout = {
  ...layoutOptions,
  elk: {
    ...layoutOptions.elk,
    "elk.spacing.nodeNode": "64",
    "elk.layered.spacing.nodeNodeBetweenLayers": "140",
    "elk.edgeRouting": "POLYLINE",
    // States flow from the start dot: arrows leading back to where a run
    // has been are the ones turned around.
    "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
  },
  // The frame, regions and states holding machines lay out what they hold as
  // roomily as a diagram without them.
  nodeLayoutOptions: (node) => (node.isParent()
    ? { "elk.padding": "[top=64,left=48,bottom=48,right=48]", "elk.spacing.nodeNode": "72", "elk.layered.spacing.nodeNodeBetweenLayers": "150", "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST" }
    : {}),
};

// Where the machines shown open or as boxes against a diagram's choice are kept.
const OPENED_KEY = "documenter.opened";

function storedOpened() {
  try {
    return JSON.parse(window.localStorage.getItem(OPENED_KEY) ?? "{}");
  } catch {
    return {};
  }
}

// The machine a view shows its state diagram of (`machine:<path>`), or null.
const viewedMachine = (view) => (view.startsWith("machine:") ? view.slice("machine:".length) : null);

// `machine` is the machine whose diagram the view shows, if any.
const layoutFor = (view, machine) => (machine ? machineLayout : view === "behaviour" ? behaviourLayout : layoutOptions);

// Camera moves, and Reset layout's node moves.
const animation = { animate: true, animationDuration: 450, animationEasing: "ease-in-out-cubic" };
const cameraMove = { duration: animation.animationDuration, easing: animation.animationEasing };

const PADDING = 48;


// Undoes what focusing changed on the graph's elements.
function clearFocus(graph) {
  graph.elements().removeClass("faded focus");
}

// The crate or package `focus` names as a whole: by its box's id, or by a name
// that is no module's (a package's, coming back from one of its notes).
function focusedGroup(workspace, focus) {
  if (!focus) return null;
  const name = boxName(focus) ?? (workspace.modules.some((module) => module.id === focus) ? null : focus);
  return workspace.modules.some((module) => module.crate_name === name) ? name : null;
}

function focusFromUrl() {
  return new URLSearchParams(window.location.search).get("focus");
}

// Which map the page shows: the modules, their behaviour (`?view=behaviour`), or
// one machine's state diagram (`?view=machine:<path>`).
function viewFromUrl() {
  const view = new URLSearchParams(window.location.search).get("view") ?? "";
  return view === "behaviour" || viewedMachine(view) ? view : "modules";
}

// The viewport that centers the whole graph, zoomed to fit but never past full
// size, so a small graph is not blown up.
function fullView(graph) {
  const box = graph.elements().boundingBox();
  const fit = Math.min(1, (graph.width() - 2 * PADDING) / (box.x2 - box.x1), (graph.height() - 2 * PADDING) / (box.y2 - box.y1));
  const zoom = Math.max(graph.minZoom(), fit);
  return {
    zoom,
    pan: { x: (graph.width() - (box.x1 + box.x2) * zoom) / 2, y: (graph.height() - (box.y1 + box.y2) * zoom) / 2 },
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
    // Changes since the last commit, in diff colours (see `graphElements`).
    {
      selector: "node[change = 'added']",
      style: { "border-color": color("--git-added"), "border-width": 2, "background-color": color("--git-added-bg") },
    },
    {
      selector: "node[change = 'modified']",
      style: { "border-color": color("--git-modified"), "border-width": 2, "background-color": color("--git-modified-bg") },
    },
    {
      // A module the last commit has that is gone: drawn as a module, in red.
      selector: "node[change = 'removed']",
      style: {
        shape: "round-rectangle",
        width: labelWidth,
        height: 34,
        padding: "14px",
        label: "data(label)",
        "font-family": "IBM Plex Mono, ui-monospace, monospace",
        "font-size": 12,
        "font-weight": 600,
        "text-valign": "center",
        "text-halign": "center",
        "text-decoration": "line-through",
        color: color("--git-removed"),
        "background-color": color("--git-removed-bg"),
        "border-color": color("--git-removed"),
        "border-width": 2,
        "border-style": "dashed",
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
      },
    },
    {
      selector: "edge",
      style: {
        width: 1.5,
        "line-color": color("--border-hover"),
        "target-arrow-color": color("--text-faint"),
        "target-arrow-shape": "triangle",
        // Each edge its own curve, so edges from or to one node stay apart.
        "curve-style": "bezier",
        opacity: 0.72,
      },
    },
    {
      selector: "edge[change = 'removed']",
      style: { "line-color": color("--git-removed"), "target-arrow-color": color("--git-removed"), "line-style": "dashed", opacity: 0.45 },
    },
    // The behaviour map's kinds of element (see `behaviourElements`).
    {
      selector: "node[kind]",
      style: { "text-wrap": "wrap" },
    },
    {
      // A double border tells a machine, which opens, from a state beside it.
      selector: "node[kind = 'machine']",
      style: { height: 48, "border-width": 5, "border-style": "double", "border-color": "#0f766e", shape: "round-rectangle" },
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
      // A machine containing others: its name above them.
      selector: "node[kind = 'machine']:parent",
      style: { "text-valign": "top", "text-halign": "center", "text-margin-y": -6, padding: "24px", "background-color": color("--surface"), "background-opacity": 0.6 },
    },
    // A machine's state diagram (see `machineElements`).
    {
      selector: "node[kind = 'state']",
      style: { shape: "round-rectangle", height: 40, "border-width": 2, "border-color": "#0f766e" },
    },
    {
      // A state holding the machines that live in it: its name above them.
      selector: "node[kind = 'state']:parent",
      style: { "text-valign": "top", "text-halign": "center", "text-margin-y": -6, padding: "24px", "background-color": color("--surface"), "background-opacity": 0.6 },
    },
    {
      selector: "node[?initial]",
      style: { "border-width": 3 },
    },
    {
      // A machine holding only data: a plain box, nothing to open.
      selector: "node[kind = 'data']",
      style: { shape: "round-rectangle", "border-width": 1.5, "border-color": "#0f766e", "text-wrap": "wrap", "text-justification": "left", height: (node) => 22 + 16 * String(node.data("label")).split("\n").length },
    },
    {
      // The frame of a state diagram, standing for its machine, as UML's
      // “stm <name>”: its name on a tab above it.
      selector: "node[kind = 'frame']",
      style: {
        shape: "rectangle", "border-width": 1.5, "border-color": color("--text-faint"), "background-opacity": 0,
        "text-valign": "top", "text-halign": "center", "text-margin-y": -4,
        "text-background-color": color("--surface"), "text-background-opacity": 1, "text-background-padding": "4px",
        "text-border-width": 1, "text-border-color": color("--text-faint"), "text-border-opacity": 1,
        padding: "40px", "font-family": "IBM Plex Mono, ui-monospace, monospace", "font-weight": 700,
      },
    },
    {
      // A parallel region of a state diagram: a machine running beside the others.
      selector: "node[kind = 'region']",
      style: { shape: "round-rectangle", "border-width": 1.5, "border-style": "dashed", "border-color": color("--text-faint"), "background-opacity": 0, "text-valign": "top", "text-halign": "center", "text-margin-y": -6, padding: "28px", "font-family": "IBM Plex Mono, ui-monospace, monospace" },
    },
    {
      // Where a transition starts several machines together, as UML's fork.
      selector: "node[kind = 'fork']",
      style: { shape: "rectangle", width: 5, height: 28, "background-color": color("--text"), "border-width": 0, label: "" },
    },
    {
      selector: "node[kind = 'start']",
      style: { shape: "ellipse", width: 14, height: 14, "background-color": color("--text"), "border-width": 0 },
    },
    {
      selector: "edge[?transition]",
      style: {
        label: "data(label)",
        // A click on the label selects the arrow too.
        "text-events": "yes",
        "text-wrap": "wrap",
        "font-family": "IBM Plex Mono, ui-monospace, monospace",
        "font-size": 10,
        color: color("--text-soft"),
        "text-background-color": color("--bg"),
        "text-background-opacity": 0.85,
        "text-background-padding": "2px",
        "loop-direction": "-45deg",
        "loop-sweep": "-60deg",
        "control-point-step-size": 60,
      },
    },
    // Changes since the last commit, over each kind's own colours.
    {
      selector: "node[kind][change = 'added']",
      style: { "border-color": color("--git-added"), "border-width": 3, "background-color": color("--git-added-bg") },
    },
    {
      selector: "node[kind][change = 'modified']",
      style: { "border-color": color("--git-modified"), "border-width": 3, "background-color": color("--git-modified-bg") },
    },
    {
      selector: "node[kind][change = 'removed']",
      style: { "border-color": color("--git-removed"), "border-width": 2, "border-style": "dashed", color: color("--git-removed"), "background-color": color("--git-removed-bg"), "text-decoration": "line-through" },
    },
    {
      // Changes already staged in full: a little fainter, as editors show them.
      selector: "node[change][?staged]",
      style: { "border-opacity": 0.45, "background-opacity": 0.5 },
    },
    {
      selector: "edge[?uses]",
      style: { "target-arrow-shape": "triangle", "arrow-scale": 0.8 },
    },
    {
      selector: "edge[?protocol]",
      style: {
        width: 2,
        "line-color": "#c2410c",
        "target-arrow-shape": "none",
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
    // Data flowing between machines: dashed, apart from the transitions.
    {
      selector: "edge[?flow]",
      style: {
        label: "data(label)", "text-events": "yes", "text-wrap": "wrap", "line-style": "dashed", "line-dash-pattern": [6, 4],
        "line-color": "#3b82f6", "target-arrow-color": "#3b82f6", "target-arrow-shape": "triangle", color: "#3b82f6",
        "font-family": "IBM Plex Mono, ui-monospace, monospace", "font-size": 10, "curve-style": "bezier",
        "text-background-color": color("--bg"), "text-background-opacity": 0.85, "text-background-padding": "2px",
      },
    },
    // Hovering a transition lights every transition its events take, in every region.
    {
      selector: "edge.lit",
      style: { "line-color": "#d9480f", "target-arrow-color": "#d9480f", width: 2.6, color: "#d9480f", "font-weight": 700, opacity: 1 },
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
      selector: "edge.focus",
      style: { "line-color": "#d9480f", "target-arrow-color": "#d9480f", width: 2.6, color: "#d9480f", "font-weight": 700 },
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

// The module graph, or the behaviour map. Clicking a node focuses it: everything
// but it and what it depends on (in the behaviour map, what it is connected to)
// fades, and the properties sidebar shows what it is. The camera stays put.
export default function GraphPage({ workspace, changes, notes, folder }) {
  const containerRef = useRef(null);
  const graphRef = useRef(null);
  // Each box's label overlay (a crate's, a package's, or the behaviour map's
  // box of what nothing links), by box id.
  const labelsRef = useRef(new Map());
  const [query, setQuery] = useState("");
  // Search floats below the top bar while open: Cmd/Ctrl+F opens it, Escape closes it.
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const open = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      setSearching(true);
    };
    window.addEventListener("keydown", open, true);
    return () => window.removeEventListener("keydown", open, true);
  }, []);
  // The graph whose initial layout has finished, so focus can be applied to it.
  const [readyGraph, setReadyGraph] = useState(null);
  const [focus, setFocus] = useState(focusFromUrl);
  const [view, setView] = useState(viewFromUrl);
  // Kept by content: the workspace reloads on every change (a note saved, a
  // file edited), and a new graph is laid out afresh, losing what was moved.
  // The machine whose state diagram the view shows, if any. With one outermost
  // machine, the Behaviour view is just that machine, to open.
  const root = useMemo(() => rootMachine(workspace), [workspace]);
  const machine = viewedMachine(view) ?? (view === "behaviour" ? root : null);
  // The view showing a machine's diagram: the Behaviour view for the outermost.
  const viewOf = useCallback((path) => (path === root ? "behaviour" : `machine:${path}`), [root]);
  // Machines shown open or as boxes against the diagram's own choice, by path.
  const [opened, setOpened] = useState(storedOpened);
  const showMachine = useCallback((path, how) => setOpened((current) => {
    const next = { ...current, [path]: how };
    try {
      window.localStorage.setItem(OPENED_KEY, JSON.stringify(next));
    } catch {
      // Without storage, the choice lasts until the page reloads.
    }
    return next;
  }), []);
  const elementsJson = useMemo(
    () => JSON.stringify(
      machine ? machineElements(workspace, machine, opened)
        : view === "behaviour" ? behaviourElements(workspace, changes)
          : graphElements(workspace, changes),
    ),
    [workspace, changes, view, machine, opened],
  );
  const elements = useMemo(() => JSON.parse(elementsJson), [elementsJson]);
  const boxes = useMemo(() => elements.filter((element) => element.data.box).map((element) => element.data), [elements]);
  // A crate or package focused as a whole, in the module graph.
  const group = view === "modules" ? focusedGroup(workspace, focus) : null;
  // A folded module has no node of its own, so the node showing it is
  // highlighted; the sidebar still shows the folded module.
  const focused = focus && (view !== "modules" ? focus : group ? boxId(group) : shownModule(workspace, focus));

  // Focus changes are browser history entries, so back steps out of them.
  const focusOn = useCallback((id) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("focus", id);
    else url.searchParams.delete("focus");
    if (url.href !== window.location.href) window.history.pushState(null, "", url);
    setFocus(id);
  }, []);

  // A view change is a browser history entry too. `focusing` is what the new
  // view opens focused on.
  const showView = useCallback((next, focusing = null) => {
    if (next === view && !focusing) return;
    window.history.pushState(null, "", routes.graph({ view: next === "modules" ? "" : next, focus: focusing ?? "" }));
    setFocus(focusing);
    setView(next);
  }, [view]);

  // Shows a module's properties, in the module graph.
  const selectModule = useCallback((id) => {
    if (view === "modules") focusOn(id);
    else showView("modules", id);
  }, [view, focusOn, showView]);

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
      // A left drag on the background neither pans (below) nor selects.
      boxSelectionEnabled: false,
      style: graphStyle(),
      layout: { name: "preset" },
    });
    // A click selects what is under it, not the boxes around it as well.
    graph.on("tap", "node[item]", (event) => {
      event.stopPropagation();
      focusOn(event.target.data("item"));
    });
    graph.on("tap", "edge[item]", (event) => {
      event.stopPropagation();
      const events = event.target.data("events") ?? [];
      // An arrow taken by one event shows that event; by several, the arrow.
      focusOn(events.length === 1 ? `action:${events[0]}` : event.target.data("item"));
    });
    // Double-clicking a machine drills into its state diagram.
    graph.on("dbltap", "node[kind = 'machine'], node[kind = 'region'][path]", (event) => showView(viewOf(event.target.data("path"))));
    // A crate's or package's box focuses it as a whole.
    graph.on("tap", "node[box][language]", (event) => focusOn(event.target.id()));
    graph.on("tap", (event) => {
      if (event.target === graph) focusOn(null);
    });
    // Dragging with shift held pans, wherever it starts; without it, the left
    // button only moves nodes and boxes, so a box that fills the view can
    // still be dragged. Cytoscape's own panning is off only while the left
    // button is down, since its wheel and trackpad zoom need it on.
    const container = containerRef.current;
    let panFrom = null;
    const pressed = (event) => {
      if (event.button !== 0) return;
      graph.userPanningEnabled(false);
      if (!event.shiftKey) return;
      // Nothing under the pointer moves with the view.
      graph.autoungrabify(true);
      panFrom = { x: event.clientX, y: event.clientY };
    };
    const ended = () => {
      panFrom = null;
      graph.userPanningEnabled(true);
      graph.autoungrabify(false);
    };
    const moved = (event) => {
      if (!panFrom) return;
      // The button was let go where no release reached the page.
      if ((event.buttons & 1) === 0) {
        ended();
        return;
      }
      graph.panBy({ x: event.clientX - panFrom.x, y: event.clientY - panFrom.y });
      panFrom = { x: event.clientX, y: event.clientY };
    };
    const released = (event) => {
      if (event.button === 0) ended();
    };
    // The wheel zooms with shift held too, so zooming between pans needs no
    // letting go. Browsers turn a shifted wheel sideways, and Cytoscape zooms
    // only on vertical movement, so the event reaches it reading as vertical:
    // swapped on the way down, at the stage, since Cytoscape's own listener
    // captures on the container itself and was added first.
    const stage = container.parentElement;
    const wheeled = (event) => {
      if (!event.shiftKey || event.deltaY !== 0 || event.deltaX === 0 || !container.contains(event.target)) return;
      Object.defineProperty(event, "deltaY", { value: event.deltaX });
      Object.defineProperty(event, "deltaX", { value: 0 });
    };
    // Before Cytoscape's own handlers, so a shift press never grabs a node.
    container.addEventListener("mousedown", pressed, true);
    stage.addEventListener("wheel", wheeled, true);
    window.addEventListener("mousemove", moved);
    window.addEventListener("mouseup", released);
    // A release outside the window never arrives; leaving it ends the press.
    window.addEventListener("blur", ended);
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
    // Data flowing between machines is drawn over the layout, not part of it.
    const initial = graph.elements().not("edge[?flow]").layout({ ...layoutFor(view, machine), fit: false });
    initial.one("layoutstop", () => {
      if (graphRef.current !== graph) return;
      setReadyGraph(graph);
    });
    initial.run();
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const restyle = () => graph.style(graphStyle());
    scheme.addEventListener("change", restyle);
    return () => {
      container.removeEventListener("mousedown", pressed, true);
      stage.removeEventListener("wheel", wheeled, true);
      window.removeEventListener("mousemove", moved);
      window.removeEventListener("mouseup", released);
      window.removeEventListener("blur", ended);
      scheme.removeEventListener("change", restyle);
      graphRef.current = null;
      graph.destroy();
    };
  }, [elements, view, machine, focusOn, showView, viewOf]);

  // Before paint, so a page opened already focused never shows the full graph.
  useLayoutEffect(() => {
    const graph = graphRef.current;
    // Until a new graph's first layout finishes, focus waits for it.
    if (!graph || readyGraph !== graph) return;
    // A new graph opens showing all of it; focusing later leaves the camera alone.
    if (graph.scratch("shown") !== true) graph.viewport(fullView(graph));
    graph.scratch("shown", true);
    containerRef.current.style.visibility = "";
    // Shows the box labels, which stay hidden until now (see the render handler).
    graph.emit("render");
    // A selected action lights every arrow it takes part in, in every region:
    // they all move in one step.
    graph.edges().removeClass("lit");
    if (focused?.startsWith("action:")) {
      const name = focused.slice("action:".length);
      graph.edges("[steps]").filter((edge) => edge.data("steps").includes(name)).addClass("lit");
    }
    const node = focused ? graph.getElementById(focused) : graph.collection();
    // A box keeps its modules, and what they depend on.
    const own = node.union(node.descendants());
    // In the Behaviour view, also what is inside it, such as the machines a
    // state holds, or a region's states, with the arrows between them.
    const kept = view === "modules" ? own.union(own.successors())
      // A selected arrow keeps the states at its ends.
      : node.isEdge?.() ? node.union(node.connectedNodes())
        : node.closedNeighborhood().union(node.descendants()).union(node.descendants().connectedEdges());
    graph.batch(() => {
      clearFocus(graph);
      if (node.empty()) return;
      graph.elements().not(kept.union(kept.nodes().ancestors())).addClass("faded");
      node.addClass("focus");
    });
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
    if (!match) return;
    focusOn(match.data("item"));
    // Brought into view without zooming, as focusing does not move the camera.
    graphRef.current.animate({ center: { eles: match } }, cameraMove);
  }

  function resetLayout() {
    const graph = graphRef.current;
    focusOn(null);
    if (!graph) return;
    graph.stop(true);
    graph.nodes().stop(true);
    clearFocus(graph);
    // The camera follows once the nodes have moved, so it never races the layout's own.
    const layout = graph.elements().not("edge[?flow]").layout({ ...layoutFor(view, machine), ...animation, fit: false });
    layout.one("layoutstop", () => graph.animate(fullView(graph), cameraMove));
    layout.run();
  }

  return (
    <main className="graph-page">
      <header className="topbar graph-toolbar">
        <a className="brand" href={routes.graph()}>{folder}</a>
        <div className="mode-toggle" role="group" aria-label="Map">
          <button className={view === "modules" ? "active" : ""} type="button" onClick={() => showView("modules")}>Modules</button>
          <button className={view !== "modules" ? "active" : ""} type="button" onClick={() => showView("behaviour")}>Behaviour</button>
        </div>
        {machine && (
          <nav className="map-crumb" aria-label="Machines">
            {machineChain(workspace, machine).map((path, index, chain) => (
              <span key={path}>
                {" › "}
                {index === chain.length - 1
                  ? <button type="button" className="crumb-current" onClick={() => focusOn(`frame:${path}`)}>{machineName(path)}</button>
                  : <button type="button" className="crumb-link" onClick={() => showView(viewOf(path))}>{machineName(path)}</button>}
              </span>
            ))}
          </nav>
        )}
        <button className="toolbar-end" type="button" onClick={() => graphRef.current?.animate(fullView(graphRef.current), cameraMove)}>Fit</button>
        <button type="button" onClick={resetLayout}>Reset layout</button>
        <button className={focus === WORKSPACE ? "toggle active" : "toggle"} type="button" aria-pressed={focus === WORKSPACE} onClick={() => focusOn(focus === WORKSPACE ? null : WORKSPACE)}>Notes</button>
      </header>
      {workspace.warnings.length > 0 && (
        <div className="warning-strip">{workspace.warnings.length} analysis warning(s)</div>
      )}
      <div className="graph-stage">
        {searching && (
          <form className="graph-search" role="search" onSubmit={search}>
            <label className="sr-only" htmlFor="module-search">Find</label>
            <input
              id="module-search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              // Escape closes the search only, not the focus behind it.
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                setSearching(false);
              }}
              placeholder={machine ? "Find a state…" : view === "behaviour" ? "Find a machine, protocol, module…" : "Find a module…"}
            />
          </form>
        )}
        <div className="graph-canvas" ref={containerRef} aria-label={machine ? "State diagram" : view === "behaviour" ? "Behaviour map" : "Module dependency graph"} />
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
        {focus && (
          <Properties
            machine={machine}
            onOpenMachine={(path) => showView(viewOf(path))}
            onShow={showMachine}
            whole={focus === WORKSPACE}
            folder={folder}
            moduleId={view === "modules" && !group ? focus : null}
            group={group}
            element={view !== "modules" ? elements.find((element) => element.data.id === focus)?.data : null}
            action={focus?.startsWith("action:") ? focus.slice("action:".length) : null}
            workspace={workspace}
            notes={notes}
            elements={elements}
            onSelect={selectModule}
            onSelectElement={focusOn}
            onClose={() => focusOn(null)}
          />
        )}
      </div>
    </main>
  );
}

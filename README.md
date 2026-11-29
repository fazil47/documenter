# documenter

`documenter` is an editor-agnostic Rust language server that opens a local,
documentation-centric view of a codebase: its Rust crates and the JavaScript
packages alongside them. Its web workspace combines an interactive module
dependency graph, native module documentation, the module source in an editor
with optional Helix keybindings, and personal notes with editable Excalidraw
drawings.

## Build

The generated web application is embedded in the Rust binary. Rebuild it after
changing anything under `documenter/web/src`:

```sh
npm --prefix documenter/web ci
npm --prefix documenter/web run build
cargo build
```

Run the checks with:

```sh
cargo test --workspace --all-targets
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p documenter_zed --target wasm32-wasip2
npm --prefix documenter/web test
npm --prefix documenter/web run models
npm --prefix documenter/web audit --omit=dev
```

The Rust and web tests compare parts of documenter with Lean oracles (the
analysis, path safety, notes folder names, and Helix's change sets), which need
[Lean](https://lean-lang.org) (`brew install elan-init`); `lake build` checks
the oracles' proofs. Without Lake, those comparisons are skipped. The Quint
tools come with `npm ci`.

## Editor setup

Configure an LSP client to start this command for Rust workspaces:

```sh
documenter lsp
```

The editor supplies the workspace root through LSP. `documenter lsp --root
/path/to/workspace` is available for clients that cannot do that. Invoke the
**Open documentation workspace** code action from a Rust file; the server starts
on a random `127.0.0.1` port and opens the authenticated URL in the default
browser.

### Without an editor

Serve the documentation workspace directly from a terminal:

```sh
documenter serve
```

The server analyzes the Cargo workspace at or above the current directory, or
at `--root /path/to/workspace`, and fails if none is found. It prints the
authenticated URL as `documenter: serving <url>`, opens it in the default
browser unless `--no-open` is given, and runs until `Ctrl-C`. File changes are
picked up by the server's own watcher.

### From a terminal or a coding agent

The same analysis answers questions as plain text, without a server or a
browser. Module names are full ids or unique suffixes such as `server::watch`:

```sh
documenter modules              # every module as a tree, with its file and summary
documenter module server        # docs, items, tests, specs, dependencies, notes
documenter graph                # each module and the modules it uses
documenter graph --json         # every module with its docs and items, and every edge
documenter path lsp watch       # the shortest chain of dependencies between two modules
```

A module can also be named by its file, such as `documenter/src/server.rs`.
Each command takes `--root` like `documenter serve`. A module's notes folder is
listed by `documenter module`, and the workspace's own by `documenter modules`,
so an agent can read or add notes there.

### Zed

Install the native language server, then install the adapter in
`documenter_zed` as a Zed dev extension:

```sh
cargo install --path documenter --locked --force
```

In Zed, run **zed: install dev extension** and select the `documenter_zed`
directory. Open a Rust file and invoke **Open documentation workspace** from the
code actions menu (`Cmd+.` on macOS or `Ctrl+.` on Windows/Linux).

## Documentation layout

Every module, every crate or package as a whole, and the workspace itself can
have notes: rough Markdown for sketching out thoughts while reading the code.
They are personal, so they live outside the repository, in a folder per
workspace and module:

```text
~/.documenter/notes/<workspace>/<crate>/<module_path>/<note>.md
~/.documenter/notes/<workspace>/<note>.md        # about the whole workspace
```

`<workspace>` is the workspace's absolute path with each `/` replaced by `-`
and any `%`, `-`, `\`, `:` or `?` in it percent-encoded, so every workspace gets its
own folder: `/work/my-app` becomes `-work-my%2Dapp`. The first Markdown H1 is
the displayed title; the filename is separate and does not change when the
title is edited. The explanations and explorations that older versions kept in
the repository (`src/**/explanations/`, `src/**/explorations/`, and drawings
under `.documenter/`) are no longer read; move any you want to keep into the
folder above.

The module graph's dependency edges come from `use` declarations and from module
paths used in code, such as `child::run()`.

In a git repository, the graph shows what changed since the last commit, as
`git status` does, in diff colours: modules whose file is new are green,
modules whose file, test files or specs changed are amber, and modules the last
commit has that are gone are drawn as red ghosts, crossed out, with their old
edges dashed. A folded module's change shows on the module it is folded into.
A module whose changes are all staged is drawn a little fainter, as editors
draw staged changes.
The Behaviour view colours its state machines, protocols and computations the
same way, by their spec files, with the last commit's specs that are gone as
red ghosts. Committing, checking out or staging updates the colours.

Source pages mark the same changes, line by line, in the editor's gutter:
green bars for added lines, amber for changed ones, and a red tick where lines
were removed; a change already staged in full is a little fainter, as in Zed,
and one only partly staged counts as unstaged. **Changes** in the top bar, or `g o` in Helix mode as in Zed,
shows them inline: new lines on a green background, with the lines they
replaced or removed shown in red where they were. In Helix mode `]g` and `[g`
select the next and previous change.

A Rust crate root that only declares its modules, with no lines to or from it,
is left out of the graph, unless it is all its crate shows or it changed since
the last commit; its crate's box still focuses the crate as a whole.

JavaScript and TypeScript packages in the workspace are analysed too: each
folder with a `package.json` (outside `node_modules`, `target`, `dist` and the
like) is a package whose source files, under `src/` if it has one, are its
modules, named after their paths (`index` files stand for their folder). Their
edges are relative `import`s, `export … from`s and dynamic `import()`s, resolved
as TypeScript resolves them; a file's leading comment is its documentation and
its exports are its items. Tests in `*.test.*` and `*.spec.*` files belong to
the module they are named after, or to their folder's. Each crate and package is
its own box in the graph, labelled with its language; a dependency between them
would be drawn module to module, across the boxes. Source pages edit JavaScript
and TypeScript too, with the same Helix navigation and syntax-aware commands as
Rust.

Every page's top bar starts with the workspace folder's name, as editors show a
project's, linking back to the graph. Clicking a module in the graph focuses it:
everything but the module and what it depends on fades, and a sidebar on the
right shows its documentation, its files (its own and its submodules' source and
test files, in a folder tree like an editor's explorer, each opening in the
source view), and its notes; an element
of the Behaviour view shows its specification, which opens in the source view
like a module's own files, Git changes and Helix included. Clicking a crate's or package's
box focuses it as a whole, with all its modules' files and its own notes.
**Notes** in the top bar shows the notes about the workspace as a whole, about
no one module; the API names their subject `*`.
The camera stays where it is; **Fit** shows the whole graph, and search, opened
with `Cmd+F`/`Ctrl+F` below the top bar and closed with Escape, brings the
module it finds into view. Escape, the sidebar's close button, clicking the
background, or the browser's back button leave focus. Dragging with the right
button pans anywhere; the left button never pans, and drags a module, or a box
with its modules. The wheel or trackpad zooms. The **Behaviour** view maps
what works together: state machines, protocols, computations (Lean oracles),
the modules a protocol names, and what is outside the workspace (the user, a
file, another process), and nothing else. Each protocol links to its participants, labelled by role. The
other lines are worked out from the module graph: one element uses another when
its module reaches the other's through modules with no element of their own. The
map is laid out by these links, top down, and what nothing links yet sits apart
in a box of its own. Focusing an element keeps what it is connected to.

Projects can contract structural modules into their parents in the graph by
matching exact final module names:

```toml
# .documenter/config.toml
[module_graph]
fold = ["interface", "internal"]
```

This matches `crate::interface` and `crate::render_api::interface`, but not
`crate::interfaces`. Folding affects only the graph; every module remains in the
analyzed workspace, and a folded module's properties are a click away in its
parent's file tree.

Every crate retains a visible, clickable `crate root` node, including libraries
with visible child modules. Configured folding applies only to child modules;
root documentation remains accessible from the graph.

Drawings are editable SVG files with their Excalidraw scene embedded in the same
file. They sit beside the notes that embed them, linked as `![Name](name.svg)`.

Project-owned directory, module, and crate names use underscores. The Zed
extension directory and Cargo package are named `documenter_zed`; reinstall a
previous dev extension from this directory after updating an older checkout.

Notes have **Source** and **Preview** modes; Source edits the Markdown in the
source pages' editor, Helix mode included. `Cmd+E` (as in Obsidian) or
`Cmd+Enter` on macOS, and `Ctrl+E` or `Ctrl+Enter` on Windows/Linux, toggle
them. In Helix mode a note's `:` command line also has `:insert-drawing <name>`,
which makes a drawing at the caret and opens it, and `:edit-drawing <name>`,
which opens one the note embeds. The visible **Save** button and
`Cmd+S`/`Ctrl+S` save note or drawing changes. External changes refresh live;
dirty editors keep their local text and report a conflict instead of overwriting
disk content.

File-backed modules also have a source page, opened from their file tree, that
shows the module's Rust file with syntax highlighting and edits it in place. Saving uses the same
`Cmd+S`/`Ctrl+S` shortcut and conflict detection as notes. The workspace
follows the system's light or dark appearance.

The source page's **Helix** toggle turns on Helix-style modal editing. The
setting is saved in `~/.config/documenter/settings.json` (or under
`$XDG_CONFIG_HOME`), so it survives restarts. It supports normal, insert, and select
modes, counts, registers, macros, `.` repeat, search, multiple selections, match
mode (`m`), `gw` jump labels, and a `:` command line (`:w`, `:q`, `:wq`,
`:reload`, `:sort`, and more) whose completions show as you type; `Tab` fills
in the next one, completing command names and, for `:edit-drawing`, the
note's drawings.

Helix's language-server goto keys use rust-analyzer in Rust files and
TypeScript 7's built-in server (`tsc --lsp`) in JavaScript and TypeScript
files, when they are on `PATH` (`rustup component add rust-analyzer`,
`npm install --global typescript@7`). Like Helix, documenter starts a file's
server when its source page opens in Helix mode, and the status line shows its
progress while it indexes. A server that crashes or fails to start waits for
the next goto key to start again:
- `gd` goes to the definition, `gD` to the declaration, `gy` to the type
  definition, and `gi` to the implementation.
- `gr` lists references.

A single result jumps directly, opening another module's source page if needed.
Several results open a picker: type to filter, use the arrow keys or
`C-n`/`C-p` to move, and press `Enter` to open a result. `C-o` jumps back and
`C-i` (or `Tab`) jumps forward, across files too, restoring the selection in
each. The browser's back button also returns to the position you jumped from.

Syntax-tree commands use tree-sitter's Rust, JavaScript, TypeScript, and TSX
grammars in the browser, with Helix's text-object queries: `A-o`/`A-i` expand
and shrink the selection, `A-n`/`A-p` select sibling nodes, `A-a` and `A-I`
select all siblings or children, `A-e`/`A-b` move to the end or start of the
parent node, `mi`/`ma` select the `f`unction, `t`ype, `a`rgument, `c`omment,
`T`est, or `e`ntry around the cursor, and `]`/`[` with the same letters go to
the next or previous one.

Features that need a terminal or other editor services are left out: file
pickers, splits, the other language-server commands, and shell pipes. Pressing
one of those keys explains why it is unavailable.

The current analyzer intentionally follows `module-viz`: it supports Rust
packages and explicit Cargo workspace members, but does not expand globbed
workspace members yet.

## Tests and specs

`documenter module` lists a module's tests, including those in its inline
`#[cfg(test)]` submodules (a test module in a file of its own is not read) and
in `proptest!` blocks, which are marked as property tests; a JavaScript module's
test files appear in its sidebar's file tree. Files in folders beside a module's submodules specify it, and appear in
the Behaviour view rather than the sidebar:

```text
src/server.rs
src/server/quint/note_saving.qnt      # a Quint state model (or tla/*.tla for TLA+)
src/analysis/cfg.rs
src/analysis/cfg/oracle/Cfg.lean      # a Lean oracle
```

A state model whose leading comment names participants is a protocol between
them rather than one module's state machine. After its summary paragraph:

```text
// participants:
//   page: documenter_web::noteSync
//   server: documenter::server, documenter::server::storage
//   disk: the note's file (boundary)
// messages:
//   save → saved | refused (PUT /api/note)
```

Each participant names modules (warned about if they do not exist) or, marked
`(boundary)`, something outside the workspace. The Behaviour view links a
protocol to every module that takes part in it.

A Quint state machine that follows the statechart conventions also gets a state
diagram. Its states are the variants of a sum type (an enum, whose variants may
carry data, as in `Locked(int)`), held in a variable of that type that its
actions both guard on and change (an enum only read, such as a setting, or
only written, such as the last answer received, is data), best named
for its machine (`<machine>State`), since Quint shares variable names across
imports; each action is an event that guards on `state == From`, directly or
through the module's `val`s, and sets `state' = To`, leaves it unchanged
(`state' = state`, or `keep`), or picks a state with an `if` or a definition.
A machine can have several such variables, each a set of states of its own,
drawn as parallel regions inside the machine, each named after its variable;
an action neither checking nor changing one of them is left out of its region.
Its other variables are its extended state. A machine holding only data, with no
states or machines, is a plain box with a single border, which opens nothing;
its own diagram shows its variables. A sidebar heads each by what it is: a state machine,
which has states; a container, which only owns machines; or data. Its Data
section lists each variable with what each action sets it to. A machine
another creates starts in what its `create` sets, and its `init`, which only
gives Quint values before then, is left out. Values flowing between machines
are followed through the actions passing them, by their parameters, to the
variable storing them (`window::nextWindowId`, passed to `engine::create` and
on to `renderer::create`, stored as `surfaceWindow`): a dashed arrow joins
what shows the two machines, labelled with the value and the variable, drawn
over the layout without moving it, and clicking it lists each value it
carries; a machine's sidebar lists what it takes and what it gives. An
arrow's label shows at most two lines and how many more there are, its
sidebar listing them all.

Machines nest by ownership, as the code creates things. Each machine has a
`create` action, its constructor, and the machine whose action calls
`child::create` owns the child, which lives in the state that creating
transition enters: an application whose `resumed` goes from Suspended to
Running and creates the window owns the window, in Running. A child created by
its owner's own `create`, or by an event possible in any state, belongs to the
owner as a whole. A machine imports only what it creates and drives; siblings
get each other's data as action parameters, passed by their owner; and
invariants across machines go in a checks module that composes them for
`quint run`, which, owning nothing and having no states, is not drawn. A
machine may have no states of its own: a container of what it owns. Each
model's leading comment says what it is, its states (or what it owns), what it
takes and from whom, what it gives, and what it checks, so the tree reads top
down. When one machine owns all the others, the Behaviour view is that
machine's state diagram; with several outermost machines, it maps them as
boxes, each machine inside the one containing it, and double-clicking one, or
**Open state diagram** in its sidebar, opens its diagram.

A state diagram is drawn in a frame standing for its machine, tabbed
`stm <name>` as in UML; clicking the frame, or the last crumb of the
breadcrumb, shows the machine's sidebar. Inside are its states and
transitions, each arrow labelled with the events that take it. A machine it
owns that lives in one of its states is a detail of that state: a
double-bordered box there, opening its own
diagram on a double-click. Each such machine has an arrow into it from where
it starts: the transition creating it, or the start dot when the owner's own
`create` does, through a fork bar, as in UML, when it starts together with a
state or other machines; an arrow into a machine inside a state enters the
state too, so the state gets no arrow of its own then. A machine that starts with its owner and lives
through all the owner's states runs beside it, so it is drawn open, as a
statechart's parallel region: the owner's states in one dashed region and
each such machine's in another, side by side. A machine with no states only
groups machines running side by side, so what it holds is drawn open the same
way, and its own diagram is just those regions. Quint has no events, only
actions, and an action calling a machine's action in its `all { … }` moves
both in one step, the way statecharts broadcast an event; so a region's
transitions are labelled with the diagram's own actions that cause them,
followed through every level between. The
diagram has one start dot: an arrow from it into the initial state, or, when
regions start with the machine, a fork bar into the initial state of each.
Clicking an arrow taken by one action shows that action: every arrow it
takes part in, in every region it moves in the same step, lit in the diagram
and listed with its guards and the chain of actions it runs through down to
that machine (`renderSkipped → renderer.skipped → one of
render_graph.acquireTimeout, …`); an arrow taken by several lists them. Every
action in a chain opens the same way, another machine's with the chains
calling it. Clicking a state, also one in a region,
shows that state. A machine's sidebar also lists its extended state, as
statecharts call the data a machine keeps beside its finite states: each
variable besides the one holding its states, with its type and the actions
setting it; and its checks, the clauses of any `val invariant` naming it,
its own or a checks module's. An action's sidebar lists what it updates on
the way, in every machine of the diagram (`renderCameras' =
renderCameras.union(cameras)`, by `renderer.acquired`).
Regions open at most two machines with states deep, and the deepest close
back into boxes while the diagram would show more than twelve states; a
box's sidebar can **Show open here**, and a region's **Show as a box**,
remembered per machine in the browser. Double-clicking a region or box opens
that machine's own diagram, and the breadcrumb leads back up. A machine's
sidebar links the machine it is inside and the machines it owns. Clicking a state lists the events that keep
the machine in it, those it leaves on and where they lead, and those that bring
it there. Each comes with its guard, the model's own condition for that
way where an event can go more than one: the `if` conditions choosing its
target, with a definition's parameters filled in with what the event passes,
and, where branches of an event start in the same state, the actions of
imported machines each calls. Only these patterns are read: an event
written otherwise is left out of the diagram, never guessed.

A state model is a state machine whose invariants `npm run models` checks on
random runs; it names an invariant `invariant`. Tests also replay random runs of
a model against the code it describes (`quint run --mbt` writes them as JSON
traces), checking after every step that the code is in the state the run is in:
the watcher's debounce, the server's saves and reloads, the note page's
`NoteSync`, Helix's macros, and where Helix sends keys while a source page
saves (no key types into the code while the save swaps Pierre's editor). `npm run models` checks the models beside the
web package's modules too. Saving notes is also simulated deterministically,
checking the same invariants on real code: `cargo test` runs note pages and an
outside editor against the real server on a simulated disk, one seed deciding
every delay and failure (`SIMULATION_SEEDS=2000` runs more), and `npm test` runs
the page's `NoteSync` with fast-check's scheduler deciding the order of every request and
reply. An oracle defines in Lean what a module's results mean, with proofs about
them; `lakefile.toml` at the root builds them, and property tests compare the
code, Rust and JavaScript, with them. Each oracle shows in the Behaviour view
as a computation, with the oracles it imports. Each
file's leading comment is its summary.

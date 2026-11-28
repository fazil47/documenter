//! The analysis's data: modules, the dependency edges between them, and what
//! each module exposes, tests, and is specified by. The walk in `rust` and the
//! search in `specs` build them; `Workspace` answers questions about them.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Serialize;

/// What one language's analysis finds: its modules, the dependencies between
/// them, and problems such as files that failed to parse.
pub(super) struct Analysis {
    pub(super) modules: Vec<Module>,
    pub(super) edges: Vec<Edge>,
    pub(super) warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Language {
    Rust,
    JavaScript,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct Module {
    pub(super) id: String,
    /// The Rust crate, or the JavaScript package.
    pub(super) crate_name: String,
    pub(super) name: String,
    pub(super) language: Language,
    pub(super) docs: String,
    pub(super) folded: bool,
    pub(super) items: Vec<ApiItem>,
    pub(super) tests: Vec<Test>,
    pub(super) state_models: Vec<Spec>,
    pub(super) oracles: Vec<Spec>,
    /// Its own file, absent for an inline module.
    #[serde(skip)]
    pub(super) source_path: Option<PathBuf>,
    /// Its own file relative to the workspace root, with `/` separators, for
    /// the page. Set once the root is known.
    pub(super) path: Option<String>,
}

/// An item a module makes visible outside itself, such as `pub(crate) fn load`.
/// It displays as its declaration, like `pub(crate) fn Workspace::load`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ApiItem {
    pub(super) visibility: String,
    pub(super) kind: &'static str,
    /// A method is named `Type::method`; a re-export by its path.
    pub(super) name: String,
    /// Where its name is, in the module's file.
    pub(super) line: usize,
    pub(super) summary: String,
}

impl ApiItem {
    pub(crate) fn line(&self) -> usize {
        self.line
    }

    /// The first paragraph of its docs.
    pub(crate) fn summary(&self) -> &str {
        &self.summary
    }
}

impl std::fmt::Display for ApiItem {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{} {} {}", self.visibility, self.kind, self.name)
    }
}

/// A test of a module: in Rust a test function in the module or its test-only
/// submodules, such as `#[cfg(test)] mod tests`, including those a `proptest!`
/// block declares; in JavaScript an `it` or `test` call in a test file.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Test {
    pub(super) name: String,
    /// The test's own file, relative to the workspace root, when it is not
    /// the module's (JavaScript test files).
    pub(super) file: Option<String>,
    /// Where it starts, in its own file or else the module's.
    pub(super) line: usize,
    /// Whether it checks a property on generated inputs.
    pub(super) property: bool,
    pub(super) summary: String,
}

impl Test {
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn line(&self) -> usize {
        self.line
    }

    pub(crate) fn file(&self) -> Option<&str> {
        self.file.as_deref()
    }

    pub(crate) fn is_property(&self) -> bool {
        self.property
    }

    /// The first paragraph of its docs.
    pub(crate) fn summary(&self) -> &str {
        &self.summary
    }
}

/// A file beside a module that specifies it: a Quint or TLA+ state model, or a
/// Lean oracle.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Spec {
    /// Relative to the workspace root.
    pub(super) path: String,
    /// The first paragraph of its leading comment.
    pub(super) summary: String,
    pub(super) source: String,
    /// The paths of the workspace's specs it imports.
    pub(super) imports: Vec<String>,
    /// A state model's participants, which make it a protocol between them;
    /// without any it is a state machine of the module it is beside.
    pub(super) participants: Vec<Participant>,
    /// The messages a protocol's participants exchange, as written.
    pub(super) messages: Vec<String>,
    /// A state machine's states and transitions, for a Quint model that
    /// follows the statechart conventions (see `specs::machine`).
    pub(super) machine: Option<Machine>,
}

/// A state machine as its diagram shows it.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Machine {
    pub(super) states: Vec<String>,
    pub(super) initial: Option<String>,
    pub(super) transitions: Vec<Transition>,
    /// The machines it owns: those it creates, by calling their `create`.
    /// A machine with no states of its own is a container of these.
    pub(super) children: Vec<Child>,
    /// Its extended state: the variables besides its states, as statecharts
    /// keep data next to a machine's finite states.
    pub(super) data: Vec<Variable>,
    /// What its actions set those variables to.
    pub(super) updates: Vec<Update>,
    /// The invariants about it, from its own model or a model checking it,
    /// with other models' names written `name.member`.
    pub(super) checks: Vec<String>,
    /// Its sets of states, one per variable of an enum type, running side by
    /// side as statecharts' parallel regions; `states` holds them all.
    pub(super) regions: Vec<Region>,
    /// The values of other models it stores: data flowing into it.
    pub(super) inputs: Vec<Input>,
}

/// A value flowing into a machine: `member` of the model at `from`, passed
/// down through actions until the machine stores it in `variable`.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Input {
    pub(super) from: String,
    pub(super) member: String,
    pub(super) variable: String,
}

/// One set of a machine's states: the variable holding them, the states, and
/// the one it starts in.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Region {
    pub(super) variable: String,
    pub(super) states: Vec<String>,
    pub(super) initial: Option<String>,
}

/// A variable of a machine's extended state, and its Quint type.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Variable {
    pub(super) name: String,
    pub(super) kind: String,
}

/// `action` sets `variable` to `value`, the model's own expression.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Update {
    pub(super) action: String,
    pub(super) variable: String,
    pub(super) value: String,
}

/// A machine another owns, and the state of its owner it lives in: the one
/// the owner's creating transition enters. None when the owner's own `create`
/// creates it, or the creating events can happen in any state, so it belongs
/// to the owner as a whole.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Child {
    pub(super) path: String,
    pub(super) state: Option<String>,
    /// The owner's transitions that create it; empty when the owner's own
    /// `create` does, so it starts with the owner.
    pub(super) created_by: Vec<Creation>,
    /// For each of its own actions, the owner's actions that call it, in the
    /// same step: the events that move it, as statecharts broadcast them.
    pub(super) triggers: BTreeMap<String, Vec<String>>,
}

/// `event` takes the owner from state `from` to state `to`, creating a child.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub(crate) struct Creation {
    pub(super) from: String,
    pub(super) to: String,
    pub(super) event: String,
}

/// `event` takes a machine from state `from` to state `to`, when its `guard`,
/// the model's own condition for this way, holds.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct Transition {
    pub(super) from: String,
    pub(super) to: String,
    pub(super) event: String,
    pub(super) guard: Option<String>,
}

/// One side of a protocol: modules of the workspace, or something outside it
/// (the boundary), such as the user, a file, or another process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Participant {
    pub(super) role: String,
    /// The modules that play the role; none for the boundary.
    pub(super) modules: Vec<String>,
    /// What the role is, outside the workspace; none for modules.
    pub(super) boundary: Option<String>,
}

impl Participant {
    pub(crate) fn role(&self) -> &str {
        &self.role
    }

    pub(crate) fn modules(&self) -> &[String] {
        &self.modules
    }

    pub(crate) fn boundary(&self) -> Option<&str> {
        self.boundary.as_deref()
    }
}

impl Spec {
    pub(crate) fn path(&self) -> &str {
        &self.path
    }

    pub(crate) fn summary(&self) -> &str {
        &self.summary
    }

    pub(crate) fn imports(&self) -> &[String] {
        &self.imports
    }

    pub(crate) fn participants(&self) -> &[Participant] {
        &self.participants
    }

    pub(crate) fn messages(&self) -> &[String] {
        &self.messages
    }
}

/// `source` depends on `target`: it uses it in a `use` or a path in its code.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub(super) struct Edge {
    pub(super) source: String,
    pub(super) target: String,
}

/// The first paragraph of `docs` as one line.
pub(super) fn summary(docs: &str) -> String {
    docs.lines()
        .map(str::trim)
        .skip_while(|line| line.is_empty())
        .take_while(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

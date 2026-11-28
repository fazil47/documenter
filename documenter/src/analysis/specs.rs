//! The files beside a module that specify it, found in folders next to its
//! submodules: state models in `quint/` (`*.qnt`) and `tla/` (`*.tla`), and Lean
//! oracles in `oracle/` (`*.lean`), whose imports link them to each other.
//!
//! A state model whose leading comment declares participants is a protocol
//! between them; without any it is a state machine of its module:
//!
//! ```text
//! participants:
//!   page: documenter_web::noteSync
//!   server: documenter::server, documenter::server::storage
//!   disk: the note's file (boundary)
//! messages:
//!   save → saved | refused (PUT /api/note)
//! ```

use std::collections::BTreeSet;
use std::path::Path;

mod machine;

use super::model::{
    Child, Creation, Input, Language, Machine, Module, Participant, Region, Spec, Transition,
    Update, Variable, summary,
};
use super::{javascript, rust};

/// Fills in the state models and oracles of `modules`, whose files are under
/// `root`. A module's specs are in the directory its submodules are in. Returns
/// a warning for each participant that names no module, or names neither
/// modules nor something outside the workspace.
pub(super) fn attach(root: &Path, modules: &mut [Module]) -> Vec<String> {
    for module in modules.iter_mut() {
        let Some(source) = &module.source_path else {
            continue;
        };
        let directory = match module.language {
            Language::Rust => rust::module_directory(source),
            Language::JavaScript => javascript::module_directory(source),
        };
        module.state_models = [("quint", "qnt"), ("tla", "tla")]
            .into_iter()
            .flat_map(|(folder, extension)| specs(root, &directory.join(folder), extension))
            .collect();
        module.oracles = specs(root, &directory.join("oracle"), "lean");
    }
    link_imports(modules);
    link_quint(root, modules);
    let ids: BTreeSet<&str> = modules.iter().map(|module| module.id.as_str()).collect();
    let mut warnings = Vec::new();
    for spec in modules.iter().flat_map(|module| &module.state_models) {
        for participant in &spec.participants {
            for module in participant
                .modules
                .iter()
                .filter(|module| !ids.contains(module.as_str()))
            {
                warnings.push(format!(
                    "{} names {module} as a participant, which is not a module",
                    spec.path
                ));
            }
            if participant.modules.is_empty() && participant.boundary.is_none() {
                warnings.push(format!(
                    "{} declares participant `{}` with no module or `(boundary)`",
                    spec.path, participant.role
                ));
            }
        }
    }
    warnings
}

fn specs(root: &Path, folder: &Path, extension: &str) -> Vec<Spec> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut paths = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|found| found == extension))
        .collect::<Vec<_>>();
    paths.sort();
    paths
        .into_iter()
        .filter_map(|path| {
            let source = std::fs::read_to_string(&path).ok()?;
            let comment = leading_comment(&source);
            let (participants, messages) = declarations(&comment);
            // The summary is the prose before any declarations.
            let prose = comment
                .lines()
                .take_while(|line| *line != "participants:" && *line != "messages:")
                .collect::<Vec<_>>()
                .join("\n");
            Some(Spec {
                path: super::relative_path(root, &path),
                summary: summary(&prose),
                imports: Vec::new(),
                participants,
                messages,
                source,
                machine: None,
            })
        })
        .collect()
}

/// The comment a spec starts with, without its markers or Markdown headings:
/// `//` lines in Quint, `\*` lines in TLA+, a `/-! ... -/` block in Lean.
fn leading_comment(source: &str) -> String {
    // Lean puts a file's imports before its module comment, and TLA+ its
    // `---- MODULE name ----` line.
    let text = source
        .lines()
        .skip_while(|line| {
            line.starts_with("import ") || line.starts_with("----") || line.trim().is_empty()
        })
        .collect::<Vec<_>>()
        .join("\n");
    let lines: Vec<&str> = if let Some(block) = text.strip_prefix("/-!") {
        block
            .split("-/")
            .next()
            .unwrap_or_default()
            .lines()
            .collect()
    } else {
        text.lines()
            .map_while(|line| {
                let line = line.trim_start();
                // `///` doc lines too.
                line.strip_prefix("//")
                    .map(|line| line.trim_start_matches('/'))
                    .or_else(|| line.strip_prefix("\\*"))
            })
            .collect()
    };
    lines
        .into_iter()
        .map(str::trim)
        .filter(|line| !line.starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The participants and messages a spec's leading comment declares: the lines
/// after `participants:` and `messages:`, each block ending at a blank line or
/// the next block. A participant is `role: module, module`, or something
/// outside the workspace, `role: what it is (boundary)` or `role (boundary)`,
/// whose role says what it is. `messages:` are read only with participants.
fn declarations(comment: &str) -> (Vec<Participant>, Vec<String>) {
    let mut participants = Vec::new();
    let mut messages = Vec::new();
    let mut block = "";
    for line in comment.lines().map(str::trim) {
        if line == "participants:" || line == "messages:" || line.is_empty() {
            block = line;
            continue;
        }
        match block {
            "participants:" => participants.push(participant(line)),
            "messages:" => messages.push(line.to_owned()),
            _ => {}
        }
    }
    (participants, messages)
}

/// `text` without its `(boundary)` mark, if it has one.
fn outside(text: &str) -> Option<&str> {
    text.strip_suffix("(boundary)").map(str::trim)
}

fn participant(line: &str) -> Participant {
    let (role, rest) = line.split_once(':').unwrap_or((line, ""));
    let (role, rest) = (role.trim(), rest.trim());
    if let Some(role) = outside(role) {
        return Participant {
            role: role.to_owned(),
            modules: Vec::new(),
            boundary: Some(role.to_owned()),
        };
    }
    if let Some(what) = outside(rest) {
        return Participant {
            role: role.to_owned(),
            modules: Vec::new(),
            boundary: Some(what.to_owned()),
        };
    }
    Participant {
        role: role.to_owned(),
        modules: rest
            .split(',')
            .map(str::trim)
            .filter(|module| !module.is_empty())
            .map(str::to_owned)
            .collect(),
        boundary: None,
    }
}

/// Sets each Quint model's imports to the paths of the workspace's models it
/// imports, and reads the state machine of each that is not a protocol (see
/// `machine`), with the machines it contains: those it imports and calls
/// actions of.
fn link_quint(root: &Path, modules: &mut [Module]) {
    let read = modules
        .iter()
        .flat_map(|module| &module.state_models)
        .filter(|spec| spec.path.ends_with(".qnt"))
        .map(|spec| {
            let model = machine::read(&spec.source);
            let folder = root.join(&spec.path);
            let folder = folder.parent().unwrap_or(root);
            // Each import by its name in the model, and the path it resolves to.
            let imports = model
                .imports
                .iter()
                .filter_map(|(alias, from)| {
                    let path = folder.join(format!("{from}.qnt")).canonicalize().ok()?;
                    Some((alias.clone(), super::relative_path(root, &path)))
                })
                .collect::<Vec<_>>();
            (spec.path.clone(), (model, imports))
        })
        .collect::<std::collections::BTreeMap<_, _>>();
    let checks = invariants(&read);
    let inputs = flows(&read);
    for spec in modules
        .iter_mut()
        .flat_map(|module| &mut module.state_models)
    {
        let Some((model, imports)) = read.get(&spec.path) else {
            continue;
        };
        let mut paths = imports
            .iter()
            .map(|(_, path)| path.clone())
            .filter(|path| read.contains_key(path))
            .collect::<Vec<_>>();
        paths.sort();
        paths.dedup();
        spec.imports = paths;
        if !spec.participants.is_empty() {
            continue;
        }
        let children = owned_children(model, imports, |path| {
            read.get(path).map(|(model, _)| model)
        });
        // A model with no states, data or machines of its own is no machine:
        // a checking harness that composes the others, say.
        if model.states.is_empty() && children.is_empty() && model.data.is_empty() {
            continue;
        }
        spec.machine = Some(Machine {
            states: model.states.clone(),
            initial: model.initial.clone(),
            transitions: model
                .transitions
                .iter()
                .map(|(from, to, event, guard)| Transition {
                    from: from.clone(),
                    to: to.clone(),
                    event: event.clone(),
                    guard: guard.clone(),
                })
                .collect(),
            children,
            data: model
                .data
                .iter()
                .map(|(name, kind)| Variable {
                    name: name.clone(),
                    kind: kind.clone(),
                })
                .collect(),
            updates: model
                .updates
                .iter()
                .map(|(action, variable, value)| Update {
                    action: action.clone(),
                    variable: variable.clone(),
                    value: value.clone(),
                })
                .collect(),
            checks: checks.get(&spec.path).cloned().unwrap_or_default(),
            inputs: inputs
                .get(&spec.path)
                .into_iter()
                .flatten()
                .map(|(from, member, variable)| Input {
                    from: from.clone(),
                    member: member.clone(),
                    variable: variable.clone(),
                })
                .collect(),
            regions: model
                .regions
                .iter()
                .map(|(variable, states, initial)| Region {
                    variable: variable.clone(),
                    states: states.clone(),
                    initial: initial.clone(),
                })
                .collect(),
        });
    }
}

/// Where values flow between models: for each model, by path, the members of
/// other models it stores, as `(from path, member, variable)`. A value flows
/// when an action passes another model's member (`world::cameras`) into an
/// imported model's action, directly or through that action's parameters and
/// the calls it makes in turn, until an action stores it in a variable
/// (`renderCameras' = renderCameras.union(cameras)`).
fn flows(read: &ReadModels) -> std::collections::BTreeMap<String, Vec<(String, String, String)>> {
    let mut flows = std::collections::BTreeMap::<String, Vec<(String, String, String)>>::new();
    for (model, imports) in read.values() {
        let path_of = |alias: &str| {
            imports
                .iter()
                .find(|(name, _)| name == alias)
                .map(|(_, path)| path.clone())
        };
        for (_, alias, member, arguments) in &model.passes {
            let Some(target) = path_of(alias) else {
                continue;
            };
            for (index, argument) in arguments.iter().enumerate() {
                let sources = imports
                    .iter()
                    .filter(|(name, _)| name != alias)
                    .flat_map(|(name, path)| {
                        machine_members(argument, name)
                            .into_iter()
                            .map(move |member| (path.clone(), member))
                    })
                    .collect::<Vec<_>>();
                if sources.is_empty() {
                    continue;
                }
                let mut seen = BTreeSet::new();
                for (path, variable) in sinks(read, &target, member, index, &mut seen) {
                    for (source, source_member) in &sources {
                        if *source == path {
                            continue;
                        }
                        let flow = (source.clone(), source_member.clone(), variable.clone());
                        let list = flows.entry(path.clone()).or_default();
                        if !list.contains(&flow) {
                            list.push(flow);
                        }
                    }
                }
            }
        }
    }
    flows
}

/// The members of the model imported as `name` that `expression` mentions.
fn machine_members(expression: &str, name: &str) -> Vec<String> {
    let prefix = format!("{name}::");
    let mut members = Vec::new();
    let mut rest = expression;
    while let Some(index) = rest.find(&prefix) {
        let before = rest[..index].chars().next_back();
        let member: String = rest[index + prefix.len()..]
            .chars()
            .take_while(|character| character.is_alphanumeric() || *character == '_')
            .collect();
        rest = &rest[index + prefix.len()..];
        if before.is_some_and(|character| character.is_alphanumeric() || character == '_') {
            continue;
        }
        if !member.is_empty() && !members.contains(&member) {
            members.push(member);
        }
    }
    members
}

/// The variables a value passed as argument `index` of `action` in the model
/// at `path` ends up stored in, as `(path, variable)`: those its own updates
/// set from the parameter, and those of the actions it passes it on to.
fn sinks(
    read: &ReadModels,
    path: &str,
    action: &str,
    index: usize,
    seen: &mut BTreeSet<(String, String, usize)>,
) -> Vec<(String, String)> {
    if !seen.insert((path.to_owned(), action.to_owned(), index)) {
        return Vec::new();
    }
    let Some((model, imports)) = read.get(path) else {
        return Vec::new();
    };
    let Some(parameter) = model
        .parameters
        .get(action)
        .and_then(|names| names.get(index))
    else {
        return Vec::new();
    };
    let mentions = |expression: &str| {
        expression
            .split(|character: char| {
                !(character.is_alphanumeric() || character == '_' || character == ':')
            })
            .any(|word| word == parameter)
    };
    let mut found = model
        .updates
        .iter()
        .filter(|(setter, _, value)| setter == action && mentions(value))
        .map(|(_, variable, _)| (path.to_owned(), variable.clone()))
        .collect::<Vec<_>>();
    for (caller, alias, member, arguments) in &model.passes {
        if caller != action {
            continue;
        }
        let Some(target) = imports
            .iter()
            .find(|(name, _)| name == alias)
            .map(|(_, path)| path.clone())
        else {
            continue;
        };
        for (next, argument) in arguments.iter().enumerate() {
            if mentions(argument) {
                found.extend(sinks(read, &target, member, next, seen));
            }
        }
    }
    found
}

/// Each model's invariants, by path: the clauses of its own `val invariant`,
/// and those of any model's that name its members, such as a checks module
/// stating properties across machines; `name::member` written `name.member`.
fn invariants(read: &ReadModels) -> std::collections::BTreeMap<String, Vec<String>> {
    let mut checks = std::collections::BTreeMap::<String, Vec<String>>::new();
    for (path, (model, imports)) in read {
        for clause in &model.invariant {
            let mut about = machine_names(clause, imports);
            if about.is_empty() {
                about.insert(path.clone());
            }
            let shown = clause.replace("::", ".");
            for target in about {
                let list = checks.entry(target).or_default();
                if !list.contains(&shown) {
                    list.push(shown.clone());
                }
            }
        }
    }
    checks
}

/// The paths of the models `clause` names members of, through `imports`.
fn machine_names(clause: &str, imports: &[(String, String)]) -> BTreeSet<String> {
    imports
        .iter()
        .filter(|(alias, _)| clause.contains(&format!("{alias}::")))
        .map(|(_, path)| path.clone())
        .collect()
}

/// Each Quint model by path, with its imports as `(name, path)`.
type ReadModels = std::collections::BTreeMap<String, (machine::Model, Vec<(String, String)>)>;

/// The machines `model` owns (see `Child`): those it creates, by calling
/// their `create`, each in the state its creating transitions enter.
fn owned_children<'a>(
    model: &machine::Model,
    imports: &[(String, String)],
    read: impl Fn(&str) -> Option<&'a machine::Model>,
) -> Vec<Child> {
    imports
        .iter()
        .filter(|(alias, _)| model.calls.contains(&(alias.clone(), "create".to_owned())))
        .filter_map(|(alias, path)| {
            let child = read(path)?;
            let created_by = creations(model, alias);
            Some(Child {
                path: path.clone(),
                state: home(&created_by),
                created_by: created_by.unwrap_or_default(),
                triggers: triggers(model, alias, child),
            })
        })
        .collect()
}

/// For each action of `child`, imported as `alias`, the actions of `model`
/// that call it in the same step: directly, or through actions of either
/// module calling others of their own.
fn triggers(
    model: &machine::Model,
    alias: &str,
    child: &machine::Model,
) -> std::collections::BTreeMap<String, Vec<String>> {
    let reach = |model: &machine::Model, action: &str| {
        let mut seen = BTreeSet::from([action.to_owned()]);
        let mut queue = vec![action.to_owned()];
        while let Some(next) = queue.pop() {
            for invoked in model.invokes.get(&next).into_iter().flatten() {
                if !invoked.contains("::") && seen.insert(invoked.clone()) {
                    queue.push(invoked.clone());
                }
            }
        }
        seen
    };
    let prefix = format!("{alias}::");
    let mut triggers = std::collections::BTreeMap::<String, Vec<String>>::new();
    for action in model.invokes.keys() {
        if matches!(action.as_str(), "init" | "keep" | "step") {
            continue;
        }
        let called = reach(model, action)
            .iter()
            .flat_map(|own| model.invokes.get(own).into_iter().flatten())
            .filter_map(|invoked| invoked.strip_prefix(&prefix))
            .flat_map(|member| reach(child, member))
            .collect::<BTreeSet<_>>();
        for member in called {
            triggers.entry(member).or_default().push(action.clone());
        }
    }
    triggers
}

/// The transitions of `model` that create the machine it imports as `alias`.
/// None when its own `create` does, or one that can happen in any state, so
/// the child belongs to `model` as a whole.
fn creations(model: &machine::Model, alias: &str) -> Option<Vec<Creation>> {
    let created = (alias.to_owned(), "create".to_owned());
    let mut creations = BTreeSet::new();
    for (action, moves, mentions) in &model.uses {
        if !mentions.contains(&created) {
            continue;
        }
        if action == "create" {
            return None;
        }
        creations.extend(moves.as_ref()?.iter().map(|(from, to)| Creation {
            from: from.clone(),
            to: to.clone(),
            event: action.clone(),
        }));
    }
    Some(creations.into_iter().collect())
}

/// The state a child lives in: the one all its creating transitions enter.
fn home(creations: &Option<Vec<Creation>>) -> Option<String> {
    let mut states = creations.as_ref()?.iter().map(|creation| &creation.to);
    let first = states.next()?;
    states.all(|state| state == first).then(|| first.clone())
}

/// The modules a Lean file imports, such as `analysis.oracle.Graph`.
fn lean_imports(source: &str) -> Vec<String> {
    source
        .lines()
        .filter_map(|line| line.strip_prefix("import "))
        .flat_map(str::split_whitespace)
        .map(str::to_owned)
        .collect()
}

/// Sets each oracle's imports to the paths of the workspace's oracles its Lean
/// imports name, dropping the rest (Lean's own libraries). Lean names follow
/// paths under one source root, so `a.b.C` is the oracle at `.../a/b/C.lean`.
fn link_imports(modules: &mut [Module]) {
    let paths = modules
        .iter()
        .flat_map(|module| &module.oracles)
        .map(|oracle| oracle.path.clone())
        .collect::<Vec<_>>();
    for oracle in modules.iter_mut().flat_map(|module| &mut module.oracles) {
        let mut imports = lean_imports(&oracle.source)
            .iter()
            .filter_map(|name| {
                let suffix = format!("/{}.lean", name.replace('.', "/"));
                paths.iter().find(|path| path.ends_with(&suffix)).cloned()
            })
            .collect::<Vec<_>>();
        imports.sort();
        imports.dedup();
        oracle.imports = imports;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_leading_comments_of_each_language() {
        assert_eq!(
            summary(&leading_comment(
                "/// Saves notes.\n// Safely.\n//\n// More.\nmodule m {}"
            )),
            "Saves notes. Safely."
        );
        assert_eq!(
            summary(&leading_comment("\\* A clock.\n---- MODULE c ----")),
            "A clock."
        );
        assert_eq!(
            summary(&leading_comment(
                "import a.B\n\n/-!\n# Graphs\n\nModules and edges.\n-/\nnamespace G"
            )),
            "Modules and edges."
        );
        assert_eq!(
            lean_imports("import Lean.Data.Json\nimport a.b.C\n\ndef x := 1"),
            ["Lean.Data.Json", "a.b.C"]
        );
    }

    #[test]
    fn follows_a_value_through_parameters_to_the_variable_storing_it() {
        let model = |source: &str| machine::read(source);
        let read: ReadModels = [
            (
                "app.qnt".to_owned(),
                (
                    model(
                        "module app {\n  import window as window from \"./window\"\n  import engine as engine from \"./engine\"\n  \
                         action start = all { window::create, engine::create(window::nextId, 3) }\n}\n",
                    ),
                    vec![
                        ("window".to_owned(), "window.qnt".to_owned()),
                        ("engine".to_owned(), "engine.qnt".to_owned()),
                    ],
                ),
            ),
            (
                "engine.qnt".to_owned(),
                (
                    model(
                        "module engine {\n  import renderer as renderer from \"./renderer\"\n  \
                         action create(target: int, size: int): bool = renderer::create(target)\n}\n",
                    ),
                    vec![("renderer".to_owned(), "renderer.qnt".to_owned())],
                ),
            ),
            (
                "renderer.qnt".to_owned(),
                (
                    model(
                        "module renderer {\n  var surfaceWindow: int\n  \
                         action create(target: int): bool = surfaceWindow' = target\n}\n",
                    ),
                    vec![],
                ),
            ),
            ("window.qnt".to_owned(), (model("module window {\n  var windowId: int\n}\n"), vec![])),
        ]
        .into_iter()
        .collect();
        assert_eq!(
            flows(&read).get("renderer.qnt").unwrap(),
            &[(
                "window.qnt".to_owned(),
                "nextId".to_owned(),
                "surfaceWindow".to_owned()
            )]
        );
    }

    #[test]
    fn places_a_created_machine_in_the_state_its_creating_transition_enters() {
        let house = |body: &str| {
            machine::read(&format!(
                "module house {{\n  import door as door from \"./door\"\n  type HouseState = Empty | Lived\n  var houseState: HouseState\n  action init = all {{ houseState' = Empty, door::init }}\n{body}\n}}\n"
            ))
        };
        // Moving in creates the door: it lives in Lived, however often it is used later.
        let lived = house(
            "  action moveIn = all { houseState == Empty, houseState' = Lived, door::create }\n  action knock = all { houseState' = houseState, door::swing }",
        );
        let home_of = |model: &machine::Model| home(&creations(model, "door"));
        assert_eq!(home_of(&lived).as_deref(), Some("Lived"));
        assert_eq!(
            creations(&lived, "door").unwrap(),
            [Creation {
                from: "Empty".to_owned(),
                to: "Lived".to_owned(),
                event: "moveIn".to_owned(),
            }]
        );
        // Created by the house's own constructor: the door belongs to the whole house.
        let built = house(
            "  action create = all { houseState' = Empty, door::create }\n  action moveIn = all { houseState == Empty, houseState' = Lived }",
        );
        assert_eq!(home_of(&built), None);
        assert_eq!(creations(&built, "door"), None);
        // Only creating makes an owner: using a door is not owning it.
        let visitor = house("  action knock = all { houseState' = houseState, door::swing }");
        let imports = [("door".to_owned(), "src/quint/door.qnt".to_owned())];
        let door = machine::read(
            "module door {\n  type DoorState = Shut | Open\n  var doorState: DoorState\n  action init = doorState' = Shut\n  action create = doorState' = Shut\n  action open = all { doorState == Shut, doorState' = Open }\n  action swing = any { open, create }\n}\n",
        );
        assert!(owned_children(&visitor, &imports, |_| Some(&door)).is_empty());
        let owned = owned_children(&lived, &imports, |_| Some(&door));
        assert_eq!(owned.len(), 1);
        // Knocking calls the door's swing, which opens it: knock moves the door.
        assert_eq!(owned[0].triggers["open"], ["knock"]);
        assert_eq!(owned[0].triggers["create"], ["knock", "moveIn"]);
    }

    #[test]
    fn reads_a_protocols_participants_and_messages() {
        let comment = leading_comment(
            "// Saving.\n//\n// participants:\n//   page: web::sync\n//   server: app::server, app::store\n\
             //   disk: the file (boundary)\n//   user (boundary)\n// messages:\n//   save → saved\n//\n// Notes.\nmodule m {}",
        );
        let (participants, messages) = declarations(&comment);
        let module = |role: &str, modules: &[&str]| Participant {
            role: role.to_owned(),
            modules: modules.iter().map(|module| module.to_string()).collect(),
            boundary: None,
        };
        let boundary = |role: &str, what: &str| Participant {
            role: role.to_owned(),
            modules: Vec::new(),
            boundary: Some(what.to_owned()),
        };
        assert_eq!(
            participants,
            [
                module("page", &["web::sync"]),
                module("server", &["app::server", "app::store"]),
                boundary("disk", "the file"),
                boundary("user", "user"),
            ]
        );
        assert_eq!(messages, ["save → saved"]);
        assert_eq!(summary(&comment), "Saving.");
        assert_eq!(
            declarations("// A machine.\nmodule m {}"),
            (Vec::new(), Vec::new())
        );
        // Declarations right after the summary stay out of it.
        let tight =
            leading_comment("// Saving.\n// participants:\n//   page: web::sync\nmodule m {}");
        assert_eq!(declarations(&tight).0, [module("page", &["web::sync"])]);
    }
}

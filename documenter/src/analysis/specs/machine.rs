//! A Quint state machine's states and transitions, read from a model that
//! follows the statechart conventions: its states are the variants of a sum
//! type (an enum), held in a `var` of that type, each such `var` a set of
//! states of its own, run side by side as parallel regions; each action is an
//! event, guarding on `var == From` (directly or through the module's `val`s) and
//! setting `var' = To`, or leaving it (`var' = var`, or `keep`), where `To` may
//! also be an `if` or a definition choosing among states; and a machine owns
//! the machines it creates, by calling their `create` (see `specs`).
//!
//! A transition's guard is what picks it among the event's others: the `if`
//! conditions on the way to its target, with a definition's parameters filled
//! in with what the event passes, and, where an event branches, the actions of
//! imported machines its branch calls. Guards are the model's own text.
//!
//! Only these patterns are read, not Quint as a whole: an event whose guard or
//! target is written otherwise is left out, never guessed.

use std::collections::{BTreeMap, BTreeSet};

/// What a Quint model declares, as far as diagrams need it.
#[derive(Debug, Default)]
pub(super) struct Model {
    pub(super) states: Vec<String>,
    pub(super) initial: Option<String>,
    /// `(from, to, event, guard)`, in the order the events are declared.
    pub(super) transitions: Vec<(String, String, String, Option<String>)>,
    /// Each import's name in this model and the path it is imported from.
    pub(super) imports: Vec<(String, String)>,
    pub(super) actions: BTreeSet<String>,
    /// The `name::action` references to imported modules, as `(name, action)`.
    pub(super) calls: BTreeSet<(String, String)>,
    /// The actions each action calls: its own module's by name, and imported
    /// ones as `name::action`.
    pub(super) invokes: BTreeMap<String, BTreeSet<String>>,
    pub(super) uses: Vec<Use>,
    /// Its extended state: each `var` besides the one holding its states,
    /// as `(name, type)`.
    pub(super) data: Vec<(String, String)>,
    /// What its actions set those to, as `(action, var, value)`, leaving out
    /// assignments that keep a var as it was.
    pub(super) updates: Vec<(String, String, String)>,
    /// The clauses of its `val invariant`, one line each.
    pub(super) invariant: Vec<String>,
    /// Each set of states, one per enum-typed variable, as statecharts'
    /// parallel regions: `(variable, states, initial)`.
    pub(super) regions: Vec<(String, Vec<String>, Option<String>)>,
    /// Each action's parameter names.
    pub(super) parameters: BTreeMap<String, Vec<String>>,
    /// The calls to imported modules' actions that pass values, as
    /// `(action, name, member, arguments)`.
    pub(super) passes: Vec<(String, String, String, Vec<String>)>,
}

/// An action, the `(from, to)` states one of its branches takes the machine
/// between, and the `name::member` references the branch makes: `None` when
/// it can happen in any state and leave it as it was.
pub(super) type Use = (
    String,
    Option<BTreeSet<(String, String)>>,
    BTreeSet<(String, String)>,
);

const KEYWORDS: [&str; 11] = [
    "action", "val", "def", "pure", "var", "type", "import", "export", "const", "temporal", "run",
];

pub(super) fn read(source: &str) -> Model {
    let text = without_comments(source);
    let declarations = declarations(&text);
    let mut model = Model::default();
    let mut types = BTreeMap::new();
    let mut vars = Vec::new();
    let mut vals = BTreeMap::new();
    let mut params = BTreeMap::new();
    let mut actions = Vec::new();
    for declaration in &declarations {
        let (keyword, rest) = declaration
            .split_once(char::is_whitespace)
            .unwrap_or((declaration, ""));
        let rest = rest.trim();
        match keyword {
            "type" => {
                if let Some((name, variants)) = rest.split_once('=')
                    && let Some(variants) = enum_variants(variants)
                {
                    types.insert(name.trim().to_owned(), variants);
                }
            }
            "var" => {
                if let Some((name, type_name)) = rest.split_once(':') {
                    vars.push((name.trim().to_owned(), type_name.trim().to_owned()));
                }
            }
            "val" => {
                if let Some((name, body)) = rest.split_once('=') {
                    vals.insert(name.trim().to_owned(), body.trim().to_owned());
                }
            }
            "pure" | "def" => {
                let rest = rest.strip_prefix("def").unwrap_or(rest).trim();
                if let Some((head, body)) = split_definition(rest) {
                    vals.insert(identifier(rest).to_owned(), body.to_owned());
                    params.insert(identifier(rest).to_owned(), parameters(head));
                }
            }
            "action" => {
                let name = identifier(rest);
                if let Some((head, body)) = split_definition(rest) {
                    actions.push((name.to_owned(), body.to_owned()));
                    model.parameters.insert(name.to_owned(), parameters(head));
                }
                model.actions.insert(name.to_owned());
            }
            "import" => {
                if let Some(import) = import(rest) {
                    model.imports.push(import);
                }
            }
            _ => {}
        }
    }
    for (name, body) in &actions {
        let mut invoked: BTreeSet<String> = qualified_names(body)
            .into_iter()
            .map(|(module, member)| format!("{module}::{member}"))
            .collect();
        let local = words(body);
        invoked.extend(
            actions
                .iter()
                .map(|(other, _)| other)
                .filter(|other| *other != name && local.contains(&other.as_str()))
                .cloned(),
        );
        model.invokes.insert(name.clone(), invoked);
    }
    if let Some(body) = vals.get("invariant") {
        let body = body.trim();
        model.invariant = block(body, "and")
            .or_else(|| block(body, "all"))
            .unwrap_or_else(|| vec![body])
            .into_iter()
            .map(one_line)
            .collect();
    }
    // Its control state: each variable of an enum type that its actions both
    // guard on and change, a set of states of its own. An enum only read is
    // configuration, and one only written a record or status: both data.
    let control = vars
        .iter()
        .filter_map(|(var, type_name)| Some((var.clone(), types.get(type_name)?.clone())))
        .filter(|(var, states)| {
            let machine = Machine {
                var: var.clone(),
                states: states.clone(),
                vals: vals.clone(),
                params: params.clone(),
            };
            controls(&machine, &actions)
        })
        .collect::<Vec<_>>();
    model.data = vars
        .iter()
        .filter(|(var, _)| !control.iter().any(|(state_var, _)| state_var == var))
        .cloned()
        .collect();
    let creates = actions.iter().any(|(name, _)| name == "create");
    for (name, body) in &actions {
        // With a `create`, `init` only gives Quint values before the machine
        // exists: its updates say nothing about the machine.
        if creates && name == "init" {
            continue;
        }
        for (var, _) in &model.data {
            if let Some(value) = assigned(body, var).filter(|value| value != var) {
                model.updates.push((name.clone(), var.clone(), value));
            }
        }
    }
    for (name, body) in &actions {
        for (alias, member, arguments) in calls_with_arguments(body) {
            if model.imports.iter().any(|(import, _)| *import == alias) {
                model.passes.push((name.clone(), alias, member, arguments));
            }
        }
    }
    model.calls = qualified_names(&text)
        .into_iter()
        .filter(|(name, _)| model.imports.iter().any(|(alias, _)| alias == name))
        .collect();
    let several = control.len() > 1;
    for (var, states) in control {
        let machine = Machine {
            var: var.clone(),
            states,
            vals: vals.clone(),
            params: params.clone(),
        };
        let initial = read_states(&machine, &actions, several, &mut model);
        if model.initial.is_none() {
            model.initial = initial.clone();
        }
        model.states.extend(machine.states.iter().cloned());
        model.regions.push((var, machine.states, initial));
    }
    model
}

/// Whether `machine`'s variable is control state: some action other than
/// `init` guards on it, and some moves it from one state to another.
fn controls(machine: &Machine, actions: &[(String, String)]) -> bool {
    let acting = || actions.iter().filter(|(name, _)| name != "init");
    let guarded = acting().any(|(_, body)| {
        machine
            .branches(body)
            .iter()
            .any(|branch| branch.from.is_some())
    });
    let moved = acting().any(|(_, body)| {
        machine
            .transitions(body)
            .iter()
            .any(|(from, to, _)| from != to)
    });
    guarded && moved
}

/// Reads the states `machine`'s variable takes into `model`: the transitions
/// and uses of each action, returning its initial state. With `several`
/// such variables, an action neither checking nor changing this one says
/// nothing about it, so it is left out.
fn read_states(
    machine: &Machine,
    actions: &[(String, String)],
    several: bool,
    model: &mut Model,
) -> Option<String> {
    let mut initial = None;
    let mut created = None;
    for (name, body) in actions {
        // A machine another creates starts in what its `create` sets; `init`
        // only gives Quint a value before then.
        if name == "create" {
            created = machine
                .branches(body)
                .into_iter()
                .flat_map(|branch| branch.to.unwrap_or_default())
                .find_map(|(target, _)| match target {
                    Target::State(state) => Some(state),
                    Target::Same => None,
                });
        }
        if name == "init" {
            initial = machine
                .branches(body)
                .into_iter()
                .flat_map(|branch| branch.to.unwrap_or_default())
                .find_map(|(target, _)| match target {
                    Target::State(state) => Some(state),
                    Target::Same => None,
                });
            continue;
        }
        if name == "keep" || name == "step" {
            continue;
        }
        let branches = machine.branches(body);
        let silent = branches.iter().all(|branch| {
            branch.to.as_ref().is_none_or(|targets| {
                branch.from.is_none() && targets.iter().all(|(target, _)| *target == Target::Same)
            })
        });
        if several && silent {
            continue;
        }
        for branch in branches {
            let Some(targets) = &branch.to else { continue };
            let anywhere =
                branch.from.is_none() && targets.iter().any(|(target, _)| *target == Target::Same);
            let from = branch
                .from
                .clone()
                .unwrap_or_else(|| machine.states.iter().cloned().collect());
            let moves = targets
                .iter()
                .flat_map(|(target, _)| {
                    from.iter().map(move |from| match target {
                        Target::State(state) => (from.clone(), state.clone()),
                        Target::Same => (from.clone(), from.clone()),
                    })
                })
                .collect();
            model.uses.push((
                name.clone(),
                (!anywhere).then_some(moves),
                branch.mentions.clone(),
            ));
        }
        for (from, to, guard) in machine.transitions(body) {
            let transition = (from, to, name.clone(), guard);
            if !model.transitions.contains(&transition) {
                model.transitions.push(transition);
            }
        }
    }
    created.or(initial)
}

struct Machine {
    var: String,
    states: Vec<String>,
    /// The module's `val`s and definitions, by name.
    vals: BTreeMap<String, String>,
    /// Each definition's parameters, by its name.
    params: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, PartialEq)]
enum Target {
    State(String),
    /// `var' = var`, or `keep`.
    Same,
}

/// One way through an action: the states it can start in (any, if not
/// guarded), the states it can leave the machine in, each with the conditions
/// that pick it, and the imported machines' actions it calls.
#[derive(Debug, Clone)]
struct Branch {
    from: Option<BTreeSet<String>>,
    to: Option<Vec<(Target, Vec<String>)>>,
    calls: Vec<String>,
    /// Every `name::member` its items mention.
    mentions: BTreeSet<(String, String)>,
}

impl Machine {
    fn transitions(&self, body: &str) -> Vec<(String, String, Option<String>)> {
        let mut transitions = Vec::new();
        let branches = self.branches(body);
        // Calls tell apart branches that can start in the same state; otherwise
        // they are what the event does, not which way it goes.
        let overlap = |a: &Option<BTreeSet<String>>, b: &Option<BTreeSet<String>>| match (a, b) {
            (Some(a), Some(b)) => !a.is_disjoint(b),
            _ => true,
        };
        let shared = branches
            .iter()
            .enumerate()
            .map(|(index, branch)| {
                branches
                    .iter()
                    .enumerate()
                    .any(|(other, rival)| other != index && overlap(&branch.from, &rival.from))
            })
            .collect::<Vec<_>>();
        for (branch, branching) in branches.into_iter().zip(shared) {
            let Some(targets) = branch.to else { continue };
            // Unguarded and unchanged: the event passes through, not a transition.
            if branch.from.is_none() && targets.iter().all(|(target, _)| *target == Target::Same) {
                continue;
            }
            let from = branch
                .from
                .unwrap_or_else(|| self.states.iter().cloned().collect());
            for (target, conditions) in &targets {
                let calls = if branching {
                    branch.calls.clone()
                } else {
                    Vec::new()
                };
                let parts = calls
                    .into_iter()
                    .chain(conditions.iter().cloned())
                    .collect::<Vec<_>>();
                let guard = (!parts.is_empty()).then(|| parts.join(" and "));
                for state in self.states.iter().filter(|state| from.contains(*state)) {
                    let target = match target {
                        Target::State(target) => target.clone(),
                        Target::Same => state.clone(),
                    };
                    transitions.push((state.clone(), target, guard.clone()));
                }
            }
        }
        transitions
    }

    /// The ways through an `any { ... }`, an `all { ... }`, or one condition.
    fn branches(&self, expression: &str) -> Vec<Branch> {
        let expression = without_local_definitions(expression);
        if let Some(items) = block(expression, "any") {
            return items.iter().flat_map(|item| self.branches(item)).collect();
        }
        let items = block(expression, "all").unwrap_or_else(|| vec![expression]);
        let mut level = Branch {
            from: None,
            to: None,
            calls: Vec::new(),
            mentions: BTreeSet::new(),
        };
        let mut nested = Vec::new();
        for item in items {
            let nesting = block(without_local_definitions(item), "any").is_some()
                || block(without_local_definitions(item), "all").is_some();
            if !nesting {
                level.mentions.extend(qualified_names(item));
            }
            if block(without_local_definitions(item), "any").is_some()
                || block(without_local_definitions(item), "all").is_some()
            {
                nested.extend(self.branches(item));
            } else if let Some(to) = self.assignment(item) {
                level.to = Some(to);
            } else if item == "keep" {
                level.to = Some(vec![(Target::Same, Vec::new())]);
            } else if let Some(call) = imported_call(item) {
                level.calls.push(call);
            } else if let Some(from) = self.guard(item, 0) {
                level.from = Some(match level.from {
                    Some(before) => before.intersection(&from).cloned().collect(),
                    None => from,
                });
            }
        }
        if nested.is_empty() {
            return vec![level];
        }
        nested
            .into_iter()
            .map(|branch| Branch {
                from: match (&level.from, branch.from) {
                    (Some(outer), Some(inner)) => {
                        Some(outer.intersection(&inner).cloned().collect())
                    }
                    (outer, inner) => inner.or_else(|| outer.clone()),
                },
                to: branch.to.or_else(|| level.to.clone()),
                calls: level.calls.iter().chain(&branch.calls).cloned().collect(),
                mentions: level
                    .mentions
                    .iter()
                    .chain(&branch.mentions)
                    .cloned()
                    .collect(),
            })
            .collect()
    }

    /// The states `var' = value` can lead to, each with its conditions.
    fn assignment(&self, item: &str) -> Option<Vec<(Target, Vec<String>)>> {
        let value = item
            .strip_prefix(&format!("{}'", self.var))?
            .trim_start()
            .strip_prefix('=')?;
        self.targets(value, 0)
    }

    /// The states `value` can be, each with the conditions that pick it: a
    /// state, the current one (`var`), either side of an `if`, or what a
    /// definition it calls can return, its parameters filled in with the
    /// call's arguments.
    fn targets(&self, value: &str, depth: usize) -> Option<Vec<(Target, Vec<String>)>> {
        let value = value.trim();
        if value == self.var {
            return Some(vec![(Target::Same, Vec::new())]);
        }
        if self.states.iter().any(|state| state == value) {
            return Some(vec![(Target::State(value.to_owned()), Vec::new())]);
        }
        if depth > 4 {
            return None;
        }
        if let Some(rest) = value.strip_prefix("if") {
            let rest = rest.trim_start();
            let condition_end = rest.starts_with('(').then(|| closing(rest, 0)).flatten()?;
            let condition = one_line(&rest[1..condition_end]);
            let (then, otherwise) = split_else(&rest[condition_end + 1..])?;
            let mut targets = Vec::new();
            for (side, holds) in [(then, true), (otherwise, false)] {
                for (target, mut conditions) in self.targets(side, depth + 1)? {
                    let condition = if holds {
                        condition.clone()
                    } else {
                        format!("not({condition})")
                    };
                    conditions.insert(0, condition);
                    targets.push((target, conditions));
                }
            }
            return Some(targets);
        }
        let name = identifier(value);
        let body = self.vals.get(name)?;
        let arguments = &value[name.len()..];
        let body = match (arguments.starts_with('('), self.params.get(name)) {
            (true, Some(params)) if closing(arguments, 0) == Some(arguments.len() - 1) => {
                substitute(
                    body,
                    params,
                    &split_items(&arguments[1..arguments.len() - 1]),
                )
            }
            _ => body.clone(),
        };
        self.targets(&body, depth + 1)
    }

    /// The states a condition allows, from its `var == State` and
    /// `var != State` comparisons, including those of the `val`s it names.
    fn guard(&self, condition: &str, depth: usize) -> Option<BTreeSet<String>> {
        let mut allowed: Option<BTreeSet<String>> = None;
        let mut add = |states: BTreeSet<String>| {
            allowed.get_or_insert_with(BTreeSet::new).extend(states);
        };
        let words = words(condition);
        for (index, word) in words.iter().enumerate() {
            if *word == self.var {
                let (Some(operator), Some(state)) = (words.get(index + 1), words.get(index + 2))
                else {
                    continue;
                };
                if !self.states.iter().any(|known| known == state) {
                    continue;
                }
                match *operator {
                    "==" => add(BTreeSet::from([(*state).to_owned()])),
                    "!=" => add(self
                        .states
                        .iter()
                        .filter(|known| known != state)
                        .cloned()
                        .collect()),
                    _ => {}
                }
            } else if depth < 4
                && let Some(definition) = self.vals.get(*word)
                && let Some(states) = self.guard(definition, depth + 1)
            {
                add(states);
            }
        }
        allowed
    }
}

/// `source` without `//` comments.
fn without_comments(source: &str) -> String {
    source
        .lines()
        .map(|line| line.split_once("//").map_or(line, |(code, _)| code))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The module's declarations, each from its keyword to the next one at the
/// same indentation.
fn declarations(text: &str) -> Vec<String> {
    let Some(open) = text.find('{') else {
        return Vec::new();
    };
    let close = closing(text, open).unwrap_or(text.len());
    let body = &text[open + 1..close];
    let indent = body
        .lines()
        .find(|line| !line.trim().is_empty())
        .map_or(0, |line| line.len() - line.trim_start().len());
    let mut declarations: Vec<String> = Vec::new();
    for line in body.lines() {
        let starts = line.len() - line.trim_start().len() == indent
            && KEYWORDS
                .iter()
                .any(|keyword| line.trim_start().starts_with(&format!("{keyword} ")));
        if starts {
            declarations.push(line.trim().to_owned());
        } else if let Some(last) = declarations.last_mut() {
            last.push('\n');
            last.push_str(line);
        }
    }
    declarations
}

/// A call to an action of an imported module, `name::action` or
/// `name::action(arguments)`, as written; `keep` and `init` are not.
fn imported_call(item: &str) -> Option<String> {
    let module = identifier(item);
    let rest = item[module.len()..].strip_prefix("::")?;
    let action = identifier(rest);
    let after = rest[action.len()..].trim();
    let whole =
        after.is_empty() || (after.starts_with('(') && closing(after, 0) == Some(after.len() - 1));
    (!module.is_empty() && whole && !matches!(action, "keep" | "init")).then(|| one_line(item))
}

/// `text` with its whitespace runs, line breaks included, as single spaces.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The parameter names of a definition's head, `name(a: A, b: B): T`.
fn parameters(head: &str) -> Vec<String> {
    let Some(open) = head.find('(') else {
        return Vec::new();
    };
    let Some(close) = closing(head, open) else {
        return Vec::new();
    };
    split_items(&head[open + 1..close])
        .into_iter()
        .map(|parameter| identifier(parameter.trim()).to_owned())
        .collect()
}

/// `body` with each of `params` replaced by its argument: whole identifiers
/// only, not members such as `x.held` or another module's `m::held`.
fn substitute(body: &str, params: &[String], arguments: &[&str]) -> String {
    let mut result = String::new();
    let mut rest = body;
    while let Some(character) = rest.chars().next() {
        let word = identifier(rest);
        if word.is_empty() {
            result.push(character);
            rest = &rest[character.len_utf8()..];
            continue;
        }
        let member =
            result.ends_with('.') || result.ends_with("::") || rest[word.len()..].starts_with("::");
        match params.iter().position(|param| param == word) {
            Some(index) if !member && index < arguments.len() => {
                // Bracketed when it has spaces, so it keeps its meaning wherever it goes.
                let argument = one_line(arguments[index]);
                if argument.contains(' ') {
                    result.push_str(&format!("({argument})"));
                } else {
                    result.push_str(&argument);
                }
            }
            _ => result.push_str(word),
        }
        rest = &rest[word.len()..];
    }
    result
}

/// `then else otherwise`, split at its top-level `else`.
fn split_else(text: &str) -> Option<(&str, &str)> {
    let mut depth = 0;
    for (index, character) in text.char_indices() {
        match character {
            '{' | '(' | '[' => depth += 1,
            '}' | ')' | ']' => depth -= 1,
            _ if depth == 0
                && text[index..].starts_with("else")
                && text[..index].ends_with(char::is_whitespace) =>
            {
                return Some((&text[..index], &text[index + 4..]));
            }
            _ => {}
        }
    }
    None
}

/// An action's body: what follows its name, parameters and type, after `=`.
fn split_definition(rest: &str) -> Option<(&str, &str)> {
    let mut depth = 0;
    for (index, character) in rest.char_indices() {
        match character {
            '(' => depth += 1,
            ')' => depth -= 1,
            '=' if depth == 0 => return Some((&rest[..index], rest[index + 1..].trim())),
            _ => {}
        }
    }
    None
}

fn identifier(text: &str) -> &str {
    let end = text
        .find(|character: char| !(character.is_alphanumeric() || character == '_'))
        .unwrap_or(text.len());
    &text[..end]
}

/// `A | B(int) | C` as `[A, B, C]`.
/// The variants of a sum type, Quint's enums (`A | B(int) | C`), by name;
/// None for any other type.
fn enum_variants(definition: &str) -> Option<Vec<String>> {
    definition
        .split('|')
        .map(str::trim)
        .filter(|variant| !variant.is_empty())
        .map(|variant| {
            let name = identifier(variant);
            let rest = variant[name.len()..].trim_start();
            (name.starts_with(char::is_uppercase) && (rest.is_empty() || rest.starts_with('(')))
                .then(|| name.to_owned())
        })
        .collect::<Option<Vec<_>>>()
        .filter(|variants| variants.len() > 1)
}

/// `name as alias from "./path"`, or `name.* from "./path"`, as `(alias, path)`.
fn import(rest: &str) -> Option<(String, String)> {
    let (names, path) = rest.split_once(" from ")?;
    let path = path.trim().trim_matches('"').to_owned();
    let alias = match names.split_once(" as ") {
        Some((_, alias)) => alias.trim().to_owned(),
        None => identifier(names.trim()).to_owned(),
    };
    Some((alias, path))
}

/// Every `name::member` in `text`.
fn qualified_names(text: &str) -> BTreeSet<(String, String)> {
    let mut names = BTreeSet::new();
    let mut rest = text;
    while let Some(index) = rest.find("::") {
        let before = &rest[..index];
        let start = before
            .rfind(|character: char| !(character.is_alphanumeric() || character == '_'))
            .map_or(0, |found| found + 1);
        let member = identifier(&rest[index + 2..]);
        if start < index && !member.is_empty() {
            names.insert((before[start..].to_owned(), member.to_owned()));
        }
        rest = &rest[index + 2..];
    }
    names
}

/// `expression` without the `nondet` and `val` lines and the braces that may
/// wrap them, which only name values for what follows.
fn without_local_definitions(expression: &str) -> &str {
    let mut expression = expression.trim();
    if expression.starts_with('{') && closing(expression, 0) == Some(expression.len() - 1) {
        expression = expression[1..expression.len() - 1].trim();
    }
    while expression.starts_with("nondet ") || expression.starts_with("val ") {
        expression = expression
            .split_once('\n')
            .map_or("", |(_, rest)| rest)
            .trim();
    }
    expression
}

/// The calls `name::member(arguments)` in `body`, each argument on one line.
fn calls_with_arguments(body: &str) -> Vec<(String, String, Vec<String>)> {
    let mut calls = Vec::new();
    let mut offset = 0;
    while let Some(index) = body[offset..].find("::") {
        let at = offset + index;
        offset = at + 2;
        let before = &body[..at];
        let start = before
            .rfind(|character: char| !(character.is_alphanumeric() || character == '_'))
            .map_or(0, |found| found + 1);
        let member = identifier(&body[at + 2..]);
        let open = at + 2 + member.len();
        if start == at || member.is_empty() || !body[open..].starts_with('(') {
            continue;
        }
        let Some(close) = closing(body, open) else {
            continue;
        };
        let arguments = split_items(&body[open + 1..close])
            .into_iter()
            .map(one_line)
            .collect();
        calls.push((before[start..].to_owned(), member.to_owned(), arguments));
    }
    calls
}

/// The value `body` sets `var` to (`var' = value`), on one line.
fn assigned(body: &str, var: &str) -> Option<String> {
    let mut rest = body;
    while let Some(index) = rest.find(&format!("{var}'")) {
        let before = rest[..index].chars().next_back();
        let after = rest[index + var.len() + 1..].trim_start();
        rest = &rest[index + var.len() + 1..];
        if before.is_some_and(|character| {
            character.is_alphanumeric() || character == '_' || character == ':'
        }) {
            continue;
        }
        let Some(value) = after
            .strip_prefix('=')
            .filter(|value| !value.starts_with('='))
        else {
            continue;
        };
        let mut depth = 0i32;
        let end = value
            .char_indices()
            .find(|(_, character)| {
                match character {
                    '{' | '(' | '[' => depth += 1,
                    '}' | ')' | ']' => depth -= 1,
                    ',' if depth == 0 => return true,
                    _ => {}
                }
                depth < 0
            })
            .map_or(value.len(), |(index, _)| index);
        return Some(one_line(&value[..end]));
    }
    None
}

/// The items of `keyword { a, b, ... }` when that is all `expression` is.
fn block<'a>(expression: &'a str, keyword: &str) -> Option<Vec<&'a str>> {
    let rest = expression.strip_prefix(keyword)?.trim_start();
    let open = expression.len() - rest.len();
    if !rest.starts_with('{') || closing(expression, open)? != expression.len() - 1 {
        return None;
    }
    Some(split_items(&expression[open + 1..expression.len() - 1]))
}

/// Where the bracket opened at `open` closes.
fn closing(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0;
    for (index, character) in text.char_indices().skip_while(|(index, _)| *index < open) {
        match character {
            '{' | '(' | '[' => depth += 1,
            '}' | ')' | ']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => {}
        }
    }
    None
}

/// `text` split at its top-level commas, with empty items dropped.
fn split_items(text: &str) -> Vec<&str> {
    let mut items = Vec::new();
    let (mut depth, mut start) = (0, 0);
    for (index, character) in text.char_indices() {
        match character {
            '{' | '(' | '[' => depth += 1,
            '}' | ')' | ']' => depth -= 1,
            ',' if depth == 0 => {
                items.push(text[start..index].trim());
                start = index + 1;
            }
            _ => {}
        }
    }
    items.push(text[start..].trim());
    items.retain(|item| !item.is_empty());
    items
}

/// Identifiers and the operators `==` and `!=`, in order, leaving out primed
/// names (`x'`) and other modules' (`a::b`), which are never this machine's.
fn words(text: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut rest = text;
    while let Some(character) = rest.chars().next() {
        if rest.starts_with("==") || rest.starts_with("!=") {
            words.push(&rest[..2]);
            rest = &rest[2..];
            continue;
        }
        let word = identifier(rest);
        if word.is_empty() {
            rest = &rest[character.len_utf8()..];
            continue;
        }
        let mut end = word.len();
        let mut qualified = false;
        while rest[end..].starts_with("::") {
            qualified = true;
            end += 2 + identifier(&rest[end + 2..]).len();
        }
        if !qualified && !rest[end..].starts_with('\'') {
            words.push(word);
        }
        rest = &rest[end..];
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODEL: &str = r#"
// A door.
module door {
  import lock as lock from "./lock"
  type DoorState = Opened | Closed | Locked(int)

  var doorState: DoorState
  var count: int

  val shut = doorState == Closed or doorState == Locked

  action init = all { doorState' = Closed, count' = 0, lock::init }
  action keep = all { doorState' = doorState, count' = count }

  action open = all { doorState == Closed, doorState' = Opened, count' = count }
  action close = all {
    doorState == Opened,
    doorState' = Closed,
    count' = count + 1,
    lock::keep,
  }
  // Locked from closed, or stays put when already locked
  action lockIt = any {
    all { doorState == Closed, doorState' = Locked, lock::engage },
    all { doorState == Locked, keep },
  }
  action knock = {
    nondet loud = oneOf(Set(true, false))
    all { shut, any { all { loud, doorState' = Opened }, all { doorState' = doorState } } }
  }
  action tick = all { doorState' = doorState, count' = count + 1 }
  pure def after(n: int): DoorState = if (n > 3) Locked else Closed
  action slam(force: int): bool = all { doorState == Opened, doorState' = after(force + 1) }
  action jiggle = all { doorState != Opened, doorState' = if (count > 0) Opened else doorState }
  action bang = any {
    all { doorState == Opened, lock::jam, doorState' = Locked },
    all { doorState == Opened, lock::slip, keep },
  }
  action step = any { open, close, lockIt, knock, tick }
}
"#;

    #[test]
    fn reads_states_transitions_and_calls() {
        let model = read(MODEL);
        assert_eq!(model.states, ["Opened", "Closed", "Locked"]);
        assert_eq!(model.initial.as_deref(), Some("Closed"));
        let transitions = model
            .transitions
            .iter()
            .map(|(from, to, event, guard)| match guard {
                Some(guard) => format!("{from} -{event} [{guard}]-> {to}"),
                None => format!("{from} -{event}-> {to}"),
            })
            .collect::<Vec<_>>();
        assert_eq!(
            transitions,
            [
                "Closed -open-> Opened",
                "Opened -close-> Closed",
                "Closed -lockIt-> Locked",
                "Locked -lockIt-> Locked",
                "Closed -knock-> Opened",
                "Locked -knock-> Opened",
                "Closed -knock-> Closed",
                "Locked -knock-> Locked",
                "Opened -slam [(force + 1) > 3]-> Locked",
                "Opened -slam [not((force + 1) > 3)]-> Closed",
                "Closed -jiggle [count > 0]-> Opened",
                "Locked -jiggle [count > 0]-> Opened",
                "Closed -jiggle [not(count > 0)]-> Closed",
                "Locked -jiggle [not(count > 0)]-> Locked",
                "Opened -bang [lock::jam]-> Locked",
                "Opened -bang [lock::slip]-> Opened",
            ]
        );
        assert_eq!(model.imports, [("lock".to_owned(), "./lock".to_owned())]);
        assert!(
            model
                .calls
                .contains(&("lock".to_owned(), "engage".to_owned()))
        );
        assert!(model.actions.contains("lockIt"));
    }

    #[test]
    fn reads_extended_state_its_updates_and_invariant() {
        let model = read(
            "module renderer {\n  type RendererState = Idle | Busy\n  var rendererState: RendererState\n  var cameras: Set[int]\n  \
             action init = all { rendererState' = Idle, cameras' = Set() }\n  \
             action sync(seen: Set[int]): bool = all { rendererState == Idle, rendererState' = Busy, cameras' = cameras.union(seen) }\n  \
             action keep = all { rendererState' = rendererState, cameras' = cameras }\n  \
             val invariant = and {\n    cameras.size() < 10,\n    rendererState == Idle or cameras != Set(),\n  }\n}\n",
        );
        assert_eq!(model.data, [("cameras".to_owned(), "Set[int]".to_owned())]);
        // Keeping a variable as it was is no update.
        assert_eq!(
            model.updates,
            [
                ("init".to_owned(), "cameras".to_owned(), "Set()".to_owned()),
                (
                    "sync".to_owned(),
                    "cameras".to_owned(),
                    "cameras.union(seen)".to_owned()
                ),
            ]
        );
        assert_eq!(
            model.invariant,
            [
                "cameras.size() < 10",
                "rendererState == Idle or cameras != Set()"
            ]
        );
    }

    #[test]
    fn reads_each_enum_variable_as_a_set_of_states_of_its_own() {
        let model = read(
            "module window {\n  type Size = Normal | Minimised\n  type Focus = Focused | Unfocused\n  \
             var size: Size\n  var focus: Focus\n  var width: int\n  \
             action init = all { size' = Normal, focus' = Unfocused, width' = 1 }\n  \
             action minimise = all { size == Normal, size' = Minimised, focus' = focus, width' = 0 }\n  \
             action click = all { focus == Unfocused, focus' = Focused, size' = size, width' = width }\n  \
             action blur = all { focus == Focused, focus' = Unfocused, size' = size, width' = width }\n}\n",
        );
        assert_eq!(
            model.regions,
            [
                (
                    "size".to_owned(),
                    vec!["Normal".to_owned(), "Minimised".to_owned()],
                    Some("Normal".to_owned())
                ),
                (
                    "focus".to_owned(),
                    vec!["Focused".to_owned(), "Unfocused".to_owned()],
                    Some("Unfocused".to_owned())
                ),
            ]
        );
        assert_eq!(model.data, [("width".to_owned(), "int".to_owned())]);
        // Each action moves only the variable it checks or changes.
        let transitions = model
            .transitions
            .iter()
            .map(|(from, to, event, _)| format!("{from} -{event}-> {to}"))
            .collect::<Vec<_>>();
        assert_eq!(
            transitions,
            [
                "Normal -minimise-> Minimised",
                "Unfocused -click-> Focused",
                "Focused -blur-> Unfocused"
            ]
        );
    }

    #[test]
    fn reads_enums_only_read_or_only_written_as_data() {
        let model = read(
            "module gpu {\n  type GpuState = Ready | Lost\n  type Backend = Vulkan | Metal\n  type Answer = Ok | Timeout\n  \
             var gpuState: GpuState\n  var backend: Backend\n  var lastAnswer: Answer\n  \
             action init = all { gpuState' = Ready, backend' = Metal, lastAnswer' = Ok }\n  \
             action acquire = all { gpuState == Ready, backend == Metal, gpuState' = Ready, backend' = backend, lastAnswer' = Ok }\n  \
             action lose = all { gpuState == Ready, gpuState' = Lost, backend' = backend, lastAnswer' = Timeout }\n}\n",
        );
        // Guarded on and changed: control state. Only guarded on (configuration)
        // or only written (a record of what happened): data.
        assert_eq!(model.states, ["Ready", "Lost"]);
        assert_eq!(
            model.data,
            [
                ("backend".to_owned(), "Backend".to_owned()),
                ("lastAnswer".to_owned(), "Answer".to_owned())
            ]
        );
    }

    #[test]
    fn reads_nothing_from_a_model_without_a_state_type() {
        let model = read("module plain {\n  var x: int\n  action init = x' = 0\n}\n");
        assert!(model.states.is_empty() && model.transitions.is_empty());
    }
}

# AGENT Preferences

- Err on the side of simplicity when writing code. If a decision depends on user preference, use the brainstorming skill to ask.
- Before making any change, state what you think the user wants.
- Prefer deep, cohesive modules that hide substantial implementation behind a small public API.
- Use underscores instead of hyphens for project-owned directory, module, and crate names.
- Expose only what consumers actually need. Keep implementation details private.
- After implementation, check for bugs with the Quint state models (`npm --prefix documenter/web run models`) and the Lean oracles (the Rust and web tests compare the code with them; `lake build` checks their proofs), and fix what they find before finishing.
- To get oriented, run `documenter modules` and `documenter module <name>` (see the README) before reading files one by one. Without an installed `documenter`, use `cargo run -q -p documenter -- modules`.

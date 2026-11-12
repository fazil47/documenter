//! Random runs of a Quint state model, for tests that replay them against the
//! code the model describes: `quint run --mbt` writes each run as an ITF trace,
//! whose states record the action taken and every variable after it.

use std::path::Path;

use serde_json::Value;

/// `count` runs of at most `steps` steps of the model at `model` (relative to
/// the crate), drawn with `seed`, or none when Quint is not installed (`npm
/// install` in `documenter/web` installs it). A model Quint cannot run fails.
pub(crate) fn model_runs(model: &str, count: usize, steps: usize, seed: u64) -> Vec<Value> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    if !manifest.join("web/node_modules/.bin/quint").exists() {
        eprintln!("skipped: Quint is not installed (npm install in documenter/web)");
        return Vec::new();
    }
    let output = tempfile::tempdir().unwrap();
    let ran = std::process::Command::new("npx")
        .current_dir(manifest.join("web"))
        .args(["--no-install", "quint", "run", "--mbt"])
        .arg(format!("--max-steps={steps}"))
        .arg(format!("--n-traces={count}"))
        .arg(format!("--max-samples={count}"))
        .arg(format!("--seed={seed}"))
        .arg(format!(
            "--out-itf={}/run_{{seq}}.itf.json",
            output.path().display()
        ))
        .arg(manifest.join(model))
        .output()
        .expect("running Quint");
    assert!(
        ran.status.success(),
        "Quint could not run {model}:\n{}{}",
        String::from_utf8_lossy(&ran.stdout),
        String::from_utf8_lossy(&ran.stderr)
    );
    std::fs::read_dir(output.path())
        .unwrap()
        .map(|entry| {
            serde_json::from_slice(&std::fs::read(entry.unwrap().path()).unwrap()).unwrap()
        })
        .collect()
}

/// A seed for `model_runs`: a different one each time, so runs explore, and
/// printed when a test fails so its runs can be drawn again.
pub(crate) fn seed() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .subsec_nanos()
        .into()
}

/// The numbers in an ITF set of integers, such as `{"#set": [{"#bigint": "1"}]}`, in order.
pub(crate) fn numbers(set: &Value) -> Vec<u64> {
    let mut numbers: Vec<u64> = set["#set"]
        .as_array()
        .expect("an ITF set")
        .iter()
        .map(|number| number["#bigint"].as_str().unwrap().parse().unwrap())
        .collect();
    numbers.sort_unstable();
    numbers
}

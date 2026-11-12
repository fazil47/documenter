// Random runs of a Quint state model, drawn with `seed`, as ITF traces, for
// tests that replay them against the code: none without Quint, and a model
// Quint cannot run fails. `model` is relative to this folder.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function modelRuns(model, count, steps, seed) {
  const web = fileURLToPath(new URL(".", import.meta.url));
  if (!existsSync(join(web, "node_modules/.bin/quint"))) return [];
  const output = mkdtempSync(join(tmpdir(), "model-runs-"));
  try {
    execFileSync("npx", [
      "--no-install", "quint", "run", "--mbt", `--max-steps=${steps}`, `--n-traces=${count}`,
      `--max-samples=${count}`, `--seed=${seed}`, `--out-itf=${join(output, "run_{seq}.itf.json")}`,
      model,
    ], { cwd: web, stdio: "pipe" });
    return readdirSync(output).map((file) => JSON.parse(readFileSync(join(output, file), "utf8")));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

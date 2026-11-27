// What changed in a file since the last commit, line by line: each change's
// kind (`added`, `modified` or `deleted`), its lines now (`start` to `end`,
// zero-based and exclusive) and the lines it removed. A deletion has no lines
// now, and was before line `start`.
import { parseDiffFromFile } from "@pierre/diffs";

// The changes from `base`, the file as of the last commit (null when the commit
// does not have it, so all of it is new), to `text`.
export function lineChanges(base, text, name = "file") {
  if (base === text) return [];
  if (base === null) {
    const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
    return text === "" ? [] : [{ kind: "added", start: 0, end: lines, removed: [] }];
  }
  const diff = parseDiffFromFile({ name, contents: base }, { name, contents: text });
  const changes = [];
  for (const hunk of diff.hunks) {
    for (const block of hunk.hunkContent) {
      if (block.type !== "change") continue;
      const removed = diff.deletionLines
        .slice(block.deletionLineIndex, block.deletionLineIndex + block.deletions)
        .map((line) => line.replace(/\r?\n$/u, ""));
      const kind = block.additions === 0 ? "deleted" : block.deletions === 0 ? "added" : "modified";
      changes.push({ kind, start: block.additionLineIndex, end: block.additionLineIndex + block.additions, removed });
    }
  }
  return changes;
}

// Marks each change `staged` when the index already has all of it: none of
// the changes from the index to the text (`unstaged`) touches its lines. A
// partly staged change counts as unstaged, as in Zed.
export function markStaged(changes, unstaged) {
  const touches = (a, b) => (a.start < b.end && b.start < a.end)
    || (a.start === a.end && b.start <= a.start && a.start <= b.end)
    || (b.start === b.end && a.start <= b.start && b.start <= a.end);
  return changes.map((change) => ({ ...change, staged: !unstaged.some((other) => touches(change, other)) }));
}

// CSS for Pierre's shadow root that marks `changes` in the gutter, in diff
// colours, as editors do, staged ones a little fainter; with `inline`, their
// new lines get a background too, and the removed lines show as annotations
// (see `removedAnnotations`).
export function changeStyles(changes, inline) {
  const lines = (change) => Array.from({ length: change.end - change.start }, (_, index) => change.start + index);
  const select = (column, indexes) => indexes.map((index) => `[data-${column}] > [data-line-index="${index}"]`).join(",");
  const faint = (color, staged) => (staged ? `color-mix(in srgb, ${color} 45%, transparent)` : color);
  const rules = [];
  for (const staged of [false, true]) {
    const ours = changes.filter((change) => Boolean(change.staged) === staged);
    for (const kind of ["added", "modified"]) {
      const indexes = ours.filter((change) => change.kind === kind).flatMap(lines);
      if (indexes.length === 0) continue;
      rules.push(`${select("gutter", indexes)} { box-shadow: inset 3px 0 0 ${faint(`var(--git-${kind})`, staged)}; }`);
      if (inline) rules.push(`${select("content", indexes)} { background-color: ${faint("var(--git-added-bg)", staged)}; }`);
    }
    const deleted = ours.filter((change) => change.kind === "deleted").map((change) => change.start);
    if (deleted.length > 0) {
      const color = faint("var(--git-removed)", staged);
      rules.push(`${select("gutter", deleted)} { background-image: linear-gradient(${color}, ${color}); background-size: 8px 2px; background-repeat: no-repeat; background-position: left top; }`);
    }
  }
  return rules.join("\n");
}

// The lines each change removed, as annotations after the line before them.
export function removedAnnotations(changes) {
  return changes
    .filter((change) => change.removed.length > 0)
    .map((change) => ({ lineNumber: change.start, metadata: { removed: change.removed, staged: Boolean(change.staged) } }));
}

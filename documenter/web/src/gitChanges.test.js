import { describe, expect, it } from "vitest";

import { changeStyles, lineChanges, markStaged, removedAnnotations } from "./gitChanges.js";

describe("lineChanges", () => {
  it("finds added, modified and deleted lines since the last commit", () => {
    const changes = lineChanges("a\nb\nc\nd\ne\nf\n", "a\nB\nc\nx\ny\nd\nf\n");
    expect(changes).toEqual([
      { kind: "modified", start: 1, end: 2, removed: ["b"] },
      { kind: "added", start: 3, end: 5, removed: [] },
      { kind: "deleted", start: 6, end: 6, removed: ["e"] },
    ]);
  });

  it("treats a file the last commit does not have as all added, and an unchanged one as unchanged", () => {
    expect(lineChanges(null, "a\nb\n")).toEqual([{ kind: "added", start: 0, end: 2, removed: [] }]);
    expect(lineChanges("a\n", "a\n")).toEqual([]);
  });
});

describe("changeStyles and removedAnnotations", () => {
  const changes = [
    { kind: "added", start: 0, end: 1, removed: [] },
    { kind: "deleted", start: 3, end: 3, removed: ["gone"] },
  ];

  it("marks the gutter, and the lines too when inline", () => {
    const gutterOnly = changeStyles(changes, false);
    expect(gutterOnly).toContain('[data-gutter] > [data-line-index="0"] { box-shadow: inset 3px 0 0 var(--git-added); }');
    expect(gutterOnly).toContain('[data-gutter] > [data-line-index="3"] { background-image');
    expect(gutterOnly).not.toContain("[data-content]");
    expect(changeStyles(changes, true)).toContain('[data-content] > [data-line-index="0"] { background-color: var(--git-added-bg); }');
  });

  it("puts removed lines after the line before them", () => {
    expect(removedAnnotations(changes)).toEqual([{ lineNumber: 3, metadata: { removed: ["gone"], staged: false } }]);
  });
});

describe("markStaged", () => {
  it("counts a change as staged only when the index has all of it", () => {
    const base = "a\nb\nc\nd\ne\n";
    const index = "A\nb\nc\nD\ne\n";
    const text = "A\nb\nc\nD!\ne\nf\n";
    const changes = markStaged(lineChanges(base, text), lineChanges(index, text));
    expect(changes.map((change) => [change.start, change.staged])).toEqual([[0, true], [3, false], [5, false]]);
    expect(changeStyles(changes, false)).toContain("color-mix(in srgb, var(--git-modified) 45%, transparent)");
  });
});

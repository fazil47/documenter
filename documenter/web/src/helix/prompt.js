// Prompt submissions: the `:` command line, search, and regex selection prompts.

import {
  NEEDS_SHELL,
  clipboardPaste,
  clipboardYank,
  gotoLine,
  regexSelect,
  replaceEach,
  searchMove,
  yank,
} from "./commands.js";
import { rangeText } from "./selection.js";

const COMMANDS = {
  write: (cx) => cx.command({ type: "write" }),
  quit: (cx) => cx.command({ type: "quit", force: false }),
  "quit!": (cx) => cx.command({ type: "quit", force: true }),
  "write-quit": (cx) => cx.command({ type: "write", quit: true }),
  reload: (cx) => cx.command({ type: "reload" }),
  sort: (cx) => sortSelections(cx, false),
  rsort: (cx) => sortSelections(cx, true),
  goto: (cx, [line]) => gotoLine(cx, Number(line) - 1),
  earlier: (cx, [steps]) => cx.command({ type: "undo", count: Number(steps) || 1 }),
  later: (cx, [steps]) => cx.command({ type: "redo", count: Number(steps) || 1 }),
  "yank-join": (cx, [separator = "\n"]) => yank(cx, [cx.ranges.map((range) => rangeText(cx.text, range)).join(separator)]),
  "clipboard-yank": clipboardYank(true),
  "clipboard-yank-join": clipboardYank(false),
  "clipboard-paste-after": clipboardPaste("after"),
  "clipboard-paste-before": clipboardPaste("before"),
  "clipboard-paste-replace": clipboardPaste("replace"),
  echo: (cx, words) => cx.message(words.join(" ")),
};

const ALIASES = {
  w: "write",
  "w!": "write",
  "write!": "write",
  q: "quit",
  "q!": "quit!",
  wq: "write-quit",
  "wq!": "write-quit",
  x: "write-quit",
  "x!": "write-quit",
  xit: "write-quit",
  rl: "reload",
  "reload!": "reload",
  g: "goto",
  ear: "earlier",
  lat: "later",
  sh: "shell",
  run: "shell",
};

function sortSelections(cx, reverse) {
  const values = cx.ranges.map((range) => rangeText(cx.text, range)).sort();
  if (reverse) values.reverse();
  replaceEach(cx, (_, index) => values[index]);
}

// What the `:` command line's last word completes to (`items`, each replacing
// `input` from `start`): a command's name for the first word, and after a
// page's own command (see `Engine.pageCommands`), what it offers for `text`.
export function commandCompletions(input, pageCommands, text) {
  const start = input.length - input.match(/\S*$/u)[0].length;
  const prefix = input.slice(start);
  const [name] = input.slice(0, start).trim().split(/\s+/u);
  if (!name) {
    const names = [...Object.keys(COMMANDS), ...pageCommands.map((command) => command.name)];
    return { start, items: names.filter((each) => each.startsWith(prefix)).sort() };
  }
  const command = pageCommands.find((each) => each.name === name);
  const items = command?.complete?.(text) ?? [];
  return { start, items: items.filter((each) => each.startsWith(prefix)) };
}

function runCommand(cx, input) {
  const [name, ...args] = input.trim().split(/\s+/u);
  if (!name) return;
  if (/^\d+$/u.test(name)) {
    gotoLine(cx, Number(name) - 1);
    return;
  }
  const command = ALIASES[name] ?? name;
  if (command === "shell" || command.startsWith("pipe") || command.startsWith("insert-output") || command.startsWith("append-output")) {
    NEEDS_SHELL(cx);
    return;
  }
  if (cx.state.pageCommands.some((each) => each.name === command)) {
    cx.command({ type: "page", name: command, args });
    return;
  }
  const run = COMMANDS[command];
  if (!run) cx.message(`no such command: ${name}`, true);
  else run(cx, args);
}

export function submitPrompt(cx, kind, input) {
  if (kind === "command") {
    runCommand(cx, input);
    return;
  }
  if (kind === "search" || kind === "reverseSearch") {
    const pattern = input || cx.state.register("/")[0];
    if (input) cx.state.setRegister("/", [input]);
    searchMove(cx, pattern, kind === "reverseSearch");
    return;
  }
  if (input) regexSelect(cx, input, kind);
}

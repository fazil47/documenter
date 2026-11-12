// Starting a language server for code pages, and not restarting a broken one
// on every poll (`LanguageServers::status` and `client` in
// `language_server.rs`, and `useLanguageServer` in `CodePage.jsx`).
//
// A code page in Helix mode polls the server's status, and the first poll
// starts the language server, as an editor starts one when a file opens; a
// goto command asks the server again, and starts it if it is not running. A
// server process may exit at any time, or fail while starting. The server keeps
// the outcome per language: running (alive or exited), failed to start, or not
// started, which is also where a server that is not installed leaves it, since
// trying again is cheap and finds it once installed. A page stops polling on a
// missing or failed server, but other pages, and pages opened later, still
// poll, so polls may come at any time.
//
// The point: a server that crashed, while starting or after, is started again
// only by a goto, however many pages poll, so a crashing server is never
// respawned in a loop. Checked with `quint run --invariant=invariant`.
//
// participants:
//   page: documenter_web::CodePage
//   server: documenter::server::language_server
//   language server: rust-analyzer or tsc --lsp, a process that may exit (boundary)
//   user (boundary)
// messages:
//   status → missing | failed | indexing | ready (GET /api/language-server)
//   goto → locations | error (POST /api/navigate)
module starting {
  type Slot = NotStarted | Running | Exited | Failed

  var slot: Slot
  var installed: bool
  // Whether the server crashed (failed to start, or exited) since the last
  // goto, and whether a poll started it again in the meantime.
  var broken: bool
  var restartedByPoll: bool
  var starts: int

  action init = all {
    nondet isInstalled = Set(true, false).oneOf()
    installed' = isInstalled,
    slot' = NotStarted,
    broken' = false,
    restartedByPoll' = false,
    starts' = 0,
  }

  // What starting the process leads to: not installed leaves the slot as it
  // was; otherwise the process starts, or fails while starting.
  val outcomes = if (installed) Set(Running, Failed) else Set(NotStarted)

  // Starting leads to `after`; a start by a poll while the server is broken is
  // what must never happen.
  action start(after: Slot, byPoll: bool): bool = all {
    slot' = after,
    starts' = if (installed) starts + 1 else starts,
    restartedByPoll' = (restartedByPoll or (byPoll and installed and broken)),
  }

  // A poll, from any page: the server starts a server that was never started
  // (or is not installed), and reports the rest as they are.
  action poll = all {
    installed' = installed,
    if (slot == NotStarted) {
      nondet after = outcomes.oneOf()
      all { start(after, true), broken' = (broken or after == Failed) }
    } else all {
      slot' = slot, broken' = broken, restartedByPoll' = restartedByPoll, starts' = starts,
    },
  }

  // The user's goto: the server starts the language server unless it is
  // running. What crashed before no longer counts.
  action goto = all {
    installed' = installed,
    if (slot == Running) all {
      slot' = slot, broken' = false, restartedByPoll' = restartedByPoll, starts' = starts,
    } else {
      nondet after = outcomes.oneOf()
      all { start(after, false), broken' = (after == Failed) }
    },
  }

  action exit = all {
    slot == Running,
    slot' = Exited,
    broken' = true,
    installed' = installed, restartedByPoll' = restartedByPoll, starts' = starts,
  }

  action install = all {
    not(installed),
    installed' = true,
    slot' = slot, broken' = broken, restartedByPoll' = restartedByPoll, starts' = starts,
  }

  action step = any { poll, goto, exit, install }

  // A crashed server is started again only by a goto, never by polls.
  val invariant = not(restartedByPoll)

  // Witnesses that runs reach the interesting cases, for `--witnesses`.
  val failedToStart = slot == Failed
  val restartedByGoto = starts >= 2
}

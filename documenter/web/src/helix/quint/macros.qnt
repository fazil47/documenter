// Recording and replaying Helix macros: `Q` starts and stops a recording into
// a register, and `q` replays one (`toggleRecording` and `replayMacro` in
// `commands.js`, the key dispatch in `state.js`, and the replay loop in
// `useHelix.js`).
//
// While recording, the engine keeps every key the user presses. Stopping keeps
// what came before the stopping `Q`. Replaying feeds a register's keys back one
// at a time, marked as replayed: they are not recorded again, since the `q`
// that replays them is, and a `q` among them is refused, so a macro cannot
// replay itself. A register may also hold yanked text, which `q` replays as
// keys, so a replay can press `Q` too. In insert mode, keys are text, until
// Escape. Only the default register is modelled, as registers do not interact.
//
// The point: a recording holds exactly the keys the user pressed while it ran,
// whoever stops it. Checked with `quint run --invariant=invariant`; random runs
// are also replayed against the engine (`macros.test.js`).
module macros {
  // `Q`, `q`, `i`, Escape, `y` (yank), and any other key.
  type Key = Record | Replay | Insert | Escape | Yank | Other
  type Mode = Normal | Inserting

  var mode: Mode
  var recording: bool
  // The keys the engine has recorded since the recording started.
  var recorded: List[Key]
  var register: List[Key]
  // Keys of a replay still to come; a replay is under way while there are any.
  var replay: List[Key]
  // The keys the user pressed since the recording started, and whether a
  // stopped recording ever held anything else.
  var pressed: List[Key]
  var wrong: bool

  action init = all {
    mode' = Normal,
    recording' = false,
    recorded' = [],
    register' = [],
    replay' = [],
    pressed' = [],
    wrong' = false,
  }

  // The engine handles `key`, which the user pressed or a replay fed back;
  // `yanked` is what `y` puts in the register.
  action handle(key: Key, replaying: bool, rest: List[Key], yanked: List[Key]): bool = {
    val kept = if (recording and not(replaying)) recorded.append(key) else recorded
    val byUser = if (recording and not(replaying)) pressed.append(key) else pressed
    if (mode == Inserting) all {
      mode' = if (key == Escape) Normal else Inserting,
      recording' = recording, recorded' = kept, register' = register, replay' = rest, pressed' = byUser, wrong' = wrong,
    } else if (key == Record and recording) {
      // Stopping keeps what came before the stopping `Q`, which is recorded
      // only if the user pressed it.
      val stored = if (replaying) kept else kept.slice(0, kept.length() - 1)
      all {
        mode' = mode, recording' = false, recorded' = [], register' = stored, replay' = rest, pressed' = [],
        wrong' = (wrong or stored != pressed),
      }
    } else if (key == Record) all {
      mode' = mode, recording' = true, recorded' = [], register' = register, replay' = rest, pressed' = [], wrong' = wrong,
    } else if (key == Replay) all {
      // Refused inside a replay; otherwise the register's keys come next.
      mode' = mode, recording' = recording, recorded' = kept, register' = register,
      replay' = if (replaying) rest else register,
      pressed' = byUser, wrong' = wrong,
    } else all {
      mode' = if (key == Insert) Inserting else mode,
      recording' = recording, recorded' = kept,
      register' = if (key == Yank) yanked else register,
      replay' = rest, pressed' = byUser, wrong' = wrong,
    }
  }

  // Some texts a yank can take, as keys.
  pure val TEXTS = Set([], [Other], [Record], [Other, Record], [Insert, Other, Escape], [Replay])

  action press = all {
    replay == [],
    nondet key = Set(Record, Replay, Insert, Escape, Yank, Other).oneOf()
    nondet yanked = TEXTS.oneOf()
    handle(key, false, [], yanked),
  }

  action replayNext = all {
    replay != [],
    nondet yanked = TEXTS.oneOf()
    handle(replay.head(), true, replay.tail(), yanked),
  }

  action step = any { press, replayNext }

  // A stopped recording holds exactly the keys the user pressed while it ran.
  val invariant = not(wrong)

  // Witnesses that runs reach the interesting cases, for `--witnesses`.
  val recordedKeys = not(recording) and register.length() >= 2
}

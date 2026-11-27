// Keys while a source page saves: saving ends Pierre's edit session, which
// detaches the editor Helix drives, and once the file is written a new session
// makes the code editable again and attaches a new editor (`save`,
// `onEditComplete` and `persist` in `CodePage.jsx`, `complete` and `onAttach`
// in `PierreEditor.jsx`, and `routeKey` in `useHelix.js`). Focus can stay in
// the code throughout, so keys may come at any moment, also between the code
// becoming editable and the editor attaching.
//
// The point: no key types into the code by itself, so a `j` in normal mode
// moves the cursor and never replaces the character under it. Checked with
// `quint run --invariant=invariant`; random runs are also replayed against
// `routeKey` (`keyRouting.test.js`).
module key_routing {
  type KeyRoutingState = Attached | SessionEnded | Editable
  // Where `routeKey` sends a key: to Helix, through to the browser (which
  // types it into the code while the code is editable), or nowhere.
  type Route = ToHelix | ToBrowser | Swallowed

  var keyRoutingState: KeyRoutingState
  var saving: bool
  var lastRoute: Route
  // Whether a key ever reached editable code without Helix handling it.
  var typedByBrowser: bool

  // As `routeKey` routes a key: Helix handles it with an editor attached, and
  // without one it goes nowhere, since the browser would type it.
  pure def route(attached: bool): Route = if (attached) ToHelix else Swallowed

  action init = all {
    keyRoutingState' = Attached,
    saving' = false,
    lastRoute' = ToHelix,
    typedByBrowser' = false,
  }

  // `save`: the page turns editing off, and Pierre ends the session at once,
  // calling `onEditComplete`, which detaches the editor and starts writing.
  action saveRequested = all {
    keyRoutingState == Attached,
    not(saving),
    keyRoutingState' = SessionEnded,
    saving' = true,
    lastRoute' = lastRoute,
    typedByBrowser' = typedByBrowser,
  }

  // `persist` finishes, written or not, and turns editing back on: the code is
  // editable before Pierre's new editor attaches.
  action saveFinished = all {
    keyRoutingState == SessionEnded,
    saving,
    keyRoutingState' = Editable,
    saving' = false,
    lastRoute' = lastRoute,
    typedByBrowser' = typedByBrowser,
  }

  // `onAttach`: the new session's editor reaches Helix.
  action editorAttached = all {
    keyRoutingState == Editable,
    keyRoutingState' = Attached,
    saving' = saving,
    lastRoute' = lastRoute,
    typedByBrowser' = typedByBrowser,
  }

  // A key, at any moment: the browser types what reaches it while the code is
  // editable, replacing the selection Helix shows as the cursor.
  action keyPressed = {
    val sent = route(keyRoutingState == Attached)
    all {
      keyRoutingState' = keyRoutingState,
      saving' = saving,
      lastRoute' = sent,
      typedByBrowser' = or { typedByBrowser, sent == ToBrowser and keyRoutingState == Editable },
    }
  }

  action step = any { saveRequested, saveFinished, editorAttached, keyPressed }

  val invariant = not(typedByBrowser)
}

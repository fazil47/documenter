import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api.js";

// Whether Helix mode is on: saved by the server, so it survives new ports and
// cleared browser storage, and shared by every editor. Undefined until loaded,
// so an editor can wait and no keys type as plain text. `onError` hears
// failures to load or save it.
export default function useHelixSetting(onError) {
  const [enabled, setEnabled] = useState(undefined);
  const write = useRef(Promise.resolve());
  const reportError = useRef(onError);
  reportError.current = onError;

  useEffect(() => {
    api("/api/settings")
      .then((settings) => setEnabled(Boolean(settings.helix)))
      .catch((reason) => {
        setEnabled(false);
        reportError.current(reason.message);
      });
  }, []);

  const toggle = useCallback(() => {
    const next = !enabled;
    setEnabled(next);
    // One save at a time, so the last toggle wins.
    write.current = write.current
      .then(() => api("/api/settings", { method: "PUT", body: JSON.stringify({ helix: next }) }))
      .catch((reason) => reportError.current(reason.message));
  }, [enabled]);

  return [enabled, toggle];
}

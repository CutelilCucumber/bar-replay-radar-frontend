import { useCallback, useEffect, useRef, useState } from "react";
import { onSavedChange } from "./storage.js";

/** A list from localStorage that stays current when anything (or another browser tab) saves. */
export function useSavedList(read) {
  const [list, setList] = useState(read);
  useEffect(() => onSavedChange(() => setList(read())), [read]);
  return list;
}

/**
 * Loads the card a URL points at when it isn't in the list on screen. `id` null means
 * nothing to load. Results are tagged with the request they answer, so a slow reply
 * can't replace a newer one. `load` must be a stable function: (id, { retry }).
 */
export function useLinkedCard(id, load) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ key: null, data: null, error: null });
  const key = id && `${id}#${attempt}`;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    load(id, { retry: attempt > 0 })
      .then((data) => !cancelled && setResult({ key, data, error: null }))
      .catch((e) => !cancelled && setResult({ key, data: null, error: e.message ?? String(e) }));
    return () => {
      cancelled = true;
    };
  }, [key, id, attempt, load]);

  const current = Boolean(key) && result.key === key;
  return {
    data: current ? result.data : null,
    error: current ? result.error : null,
    loading: Boolean(key) && !current,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}

/**
 * Scrolls to the card that was already open when the page loaded, once it renders.
 * Returns a function that asks for the same on demand. `openId` is the DOM id of the
 * open card: a request for a card that has since been closed is dropped.
 */
export function useScrollToCard(openId) {
  const pending = useRef(openId);
  useEffect(() => {
    if (!pending.current) return;
    if (pending.current !== openId) {
      pending.current = null;
      return;
    }
    const el = document.getElementById(openId);
    if (!el) return; // still loading; try again after the next render
    pending.current = null;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  return useCallback((id) => {
    pending.current = id;
  }, []);
}

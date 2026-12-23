import { useSyncExternalStore } from "react";

/** The five-minute interval under the pointer, shared so every chart marks the same moment. */
let at: number | null = null;
const listeners = new Set<() => void>();

export function setCursor(next: number | null) {
  if (next === at) return;
  at = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useCursor = () => useSyncExternalStore(subscribe, () => at);

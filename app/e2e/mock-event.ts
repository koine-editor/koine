type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Set<Listener>>();

export async function listen(event: string, handler: Listener): Promise<() => void> {
  const set = listeners.get(event) ?? new Set<Listener>();
  set.add(handler);
  listeners.set(event, set);
  return () => set.delete(handler);
}

(window as unknown as { __KOINE_E2E_EMIT__?: (event: string, payload: unknown) => void }).__KOINE_E2E_EMIT__ = (
  event: string,
  payload: unknown,
) => {
  for (const handler of listeners.get(event) ?? []) handler({ payload });
};

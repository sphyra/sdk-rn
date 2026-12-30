// Test stand-in for react-native: only what the SDK uses (AppState), controllable from tests.
type Handler = (state: string) => void;
const handlers = new Set<Handler>();

export const AppState = {
  currentState: "active" as string,
  addEventListener(_type: "change", handler: Handler): { remove: () => void } {
    handlers.add(handler);
    return { remove: () => void handlers.delete(handler) };
  },
};

/** Test helper: the app moved to `state` ("active", "background", "inactive"). */
export function __emitAppState(state: string): void {
  AppState.currentState = state;
  for (const handler of [...handlers]) handler(state);
}

/** Test helper: how many AppState listeners are subscribed. */
export function __appStateListenerCount(): number {
  return handlers.size;
}

/** A common Android density (Galaxy A51). */
export const PixelRatio = { get: (): number => 2.625 };

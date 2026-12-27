export type KeyRenderResult = "sent" | "unchanged";

type ActionLike = {
  id?: string;
};

type KeyAction = ActionLike & {
  setImage(value: string): Promise<void>;
  setTitle(value: string): Promise<void>;
};

type DialAction = ActionLike & {
  setFeedback(value: unknown): Promise<void>;
  setFeedbackLayout?(layout: string): Promise<void>;
};

/** What was sent to a dial, for the log. */
export type DialSend = "layout" | "feedback";

type RenderState = {
  image?: string;
  title?: string;
  feedback?: string;
  layout?: string;
  /** For an action without an ID, which only this state can find. */
  slot?: Slot;
  tail?: Promise<void>;
  keyPending?: { payload: string; promise: Promise<KeyRenderResult> };
  feedbackPending?: { payload: string; promise: Promise<void> };
};

/**
 * One appearance of a dial. The object is the token: a late callback keeps its
 * own slot, so it can't match a new appearance that has the same context ID.
 */
type Slot = {
  owner: object;
  generation: number;
  timer?: ReturnType<typeof setTimeout>;
};

const REASSERT_MS = 120;
const renders = new WeakMap<object, RenderState>();
const contexts = new Map<string, Slot>();

function stateFor(action: object): RenderState {
  const existing = renders.get(action);
  if (existing) return existing;
  const state: RenderState = {};
  renders.set(action, state);
  return state;
}

function currentSlot(
  action: ActionLike,
  state: RenderState | undefined,
): Slot | undefined {
  return action.id ? contexts.get(action.id) : state?.slot;
}

/** End this appearance: stop its timer, and let its late callbacks do nothing. */
function releaseSlot(action: ActionLike, state: RenderState | undefined): void {
  clearTimeout(currentSlot(action, state)?.timer);
  if (action.id) contexts.delete(action.id);
  else if (state) delete state.slot;
}

function claimSlot(action: ActionLike, state: RenderState): Slot {
  const existing = currentSlot(action, state);
  if (existing?.owner === action) return existing;
  releaseSlot(action, state);
  const slot: Slot = { owner: action, generation: 0 };
  if (action.id) contexts.set(action.id, slot);
  else state.slot = slot;
  return slot;
}

function scheduleReassert(
  action: DialAction,
  state: RenderState,
  slot: Slot,
  serialized: string,
  feedback: unknown,
): void {
  const { generation } = slot;
  const current = () =>
    currentSlot(action, state) === slot &&
    slot.generation === generation &&
    state.feedback === serialized;
  slot.timer = setTimeout(() => {
    if (!current()) return;
    void serialize(state, async () => {
      if (current()) await action.setFeedback(feedback);
    }).catch(() => undefined);
  }, REASSERT_MS);
  slot.timer.unref?.();
}

function serialize<T>(state: RenderState, work: () => Promise<T>): Promise<T> {
  const task = (state.tail ?? Promise.resolve()).then(work);
  state.tail = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

/**
 * Release this context on disappear. The SDK's disappear event has its own
 * action object, so find the slot by context ID.
 */
export function forgetRender(action: ActionLike): void {
  releaseSlot(action, renders.get(action));
  renders.delete(action);
}

/** True when a dial context slot is retained for `id` (test diagnostic). */
export function hasRetainedContext(id: string): boolean {
  return contexts.has(id);
}

/** A page reappearance resets the host layout even when the SDK action is reused. */
export async function resetRender(action: ActionLike): Promise<void> {
  const state = stateFor(action);
  releaseSlot(action, state);
  await serialize(state, async () => {
    delete state.image;
    delete state.title;
    delete state.feedback;
    delete state.layout;
  });
}

/** Send a key render only when its image or title transport payload changed. */
export async function renderKey(
  action: KeyAction,
  image: string,
): Promise<KeyRenderResult> {
  const state = stateFor(action);
  if (state.keyPending?.payload === image) {
    return state.keyPending.promise;
  }
  const task = serialize(state, async (): Promise<KeyRenderResult> => {
    let sent = false;
    if (state.image !== image) {
      await action.setImage(image);
      state.image = image;
      sent = true;
    }
    if (state.title !== "") {
      await action.setTitle("");
      state.title = "";
    }
    return sent ? "sent" : "unchanged";
  });
  state.keyPending = { payload: image, promise: task };
  void task
    .finally(() => {
      if (state.keyPending?.promise === task) delete state.keyPending;
    })
    .catch(() => undefined);
  return task;
}

/**
 * Send dial feedback only when its serialized SDK payload changed. The layout
 * goes first, once per appearance, and a new layout always gets a new frame.
 */
export async function renderFeedback(
  action: DialAction,
  feedback: unknown,
  layout?: string,
  onSent?: (what: DialSend) => void,
): Promise<void> {
  const serialized = JSON.stringify(feedback);
  const state = stateFor(action);
  const slot = claimSlot(action, state);
  if (state.feedbackPending?.payload === serialized) {
    return state.feedbackPending.promise;
  }
  const layoutNeedsSwitch = Boolean(
    layout && action.setFeedbackLayout && state.layout !== layout,
  );
  if (!layoutNeedsSwitch && state.feedback === serialized) {
    return;
  }
  const task = serialize(state, async () => {
    if (currentSlot(action, state) !== slot) return;
    const needsSwitch = Boolean(
      layout && action.setFeedbackLayout && state.layout !== layout,
    );
    if (!needsSwitch && state.feedback === serialized) return;
    clearTimeout(slot.timer);
    slot.generation += 1;
    const switched = layout
      ? await selectLayout(action, state, layout, onSent)
      : false;
    if (currentSlot(action, state) !== slot || state.feedback === serialized)
      return;
    await action.setFeedback(feedback);
    state.feedback = serialized;
    onSent?.("feedback");
    if (switched && currentSlot(action, state) === slot)
      scheduleReassert(action, state, slot, serialized, feedback);
  });
  state.feedbackPending = { payload: serialized, promise: task };
  void task
    .finally(() => {
      if (state.feedbackPending?.promise === task) delete state.feedbackPending;
    })
    .catch(() => undefined);
  return task;
}

async function selectLayout(
  action: DialAction,
  state: RenderState,
  layout: string,
  onSent?: (what: DialSend) => void,
): Promise<boolean> {
  if (!action.setFeedbackLayout || state.layout === layout) return false;
  await action.setFeedbackLayout(layout);
  state.layout = layout;
  delete state.feedback;
  onSent?.("layout");
  return true;
}

/** Serialize the replay behind in-flight sends. A failed send stays invalid. */
export async function replayRender(
  action: KeyAction | DialAction,
): Promise<void> {
  const state = renders.get(action);
  if (!state) return;
  releaseSlot(action, state);
  await serialize(state, async () => {
    if ("setImage" in action && state.image !== undefined) {
      const image = state.image;
      delete state.image;
      delete state.title;
      await action.setImage(image);
      state.image = image;
      await action.setTitle("");
      state.title = "";
    } else if ("setFeedback" in action && state.feedback !== undefined) {
      const { feedback: payload, layout } = state;
      delete state.feedback;
      delete state.layout;
      if (layout) await selectLayout(action, state, layout);
      await action.setFeedback(JSON.parse(payload));
      state.feedback = payload;
    }
  });
}

export interface SecretCopyDialogRequest {
  /** The machines the key would go to, one entry each: two machines may share a name. */
  readonly targets: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /** The keys, by field or variable name; never a value. */
  readonly items: ReadonlyArray<string>;
  /** The machines already hold their own key, and this overwrites it. */
  readonly replace: boolean;
  /** The machine the saved key comes from, named when the dialog asks to replace. */
  readonly sourceLabel?: string;
}

export interface SecretCopyDialogState {
  readonly open: boolean;
  /** Kept while the dialog closes, so its text does not vanish mid-animation. */
  readonly request: SecretCopyDialogRequest | null;
}

let state: SecretCopyDialogState = { open: false, request: null };
let answer: ((confirmed: boolean) => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: SecretCopyDialogState) {
  state = next;
  for (const listener of listeners) listener();
}

export const readSecretCopyDialogState = () => state;

/** A subscriber is a mounted host. When the last one leaves, a pending question is declined. */
export function subscribeSecretCopyDialogHost(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    respondToSecretCopyDialog(false);
  };
}

/** Asks before any key is sent. With no host mounted nobody can say yes, so it answers no. */
export function confirmSecretCopy(request: SecretCopyDialogRequest): Promise<boolean> {
  if (listeners.size === 0) return Promise.resolve(false);
  answer?.(false);
  return new Promise<boolean>((resolve) => {
    answer = resolve;
    publish({ open: true, request });
  });
}

export function respondToSecretCopyDialog(confirmed: boolean) {
  const resolve = answer;
  answer = null;
  resolve?.(confirmed);
  publish({ open: false, request: state.request });
}

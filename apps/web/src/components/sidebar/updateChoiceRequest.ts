let listener: (() => void) | null = null;
let pending = false;

/** Asks the update button to do what a click does, from the settings window. */
export function requestUpdateChoice(): void {
  if (listener) listener();
  else pending = true;
}

export function onUpdateChoiceRequested(next: () => void): () => void {
  listener = next;
  if (pending) {
    pending = false;
    next();
  }
  return () => {
    if (listener === next) listener = null;
  };
}

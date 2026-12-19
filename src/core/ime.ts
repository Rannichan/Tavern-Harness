export interface ImeEnterState {
  composing: boolean;
  justEnded: boolean;
}

export function shouldSuppressImeEnter(
  event: { key: string; isComposing: boolean; keyCode?: number },
  state: ImeEnterState,
): boolean {
  if (event.key !== 'Enter') return false;
  return event.isComposing || event.keyCode === 229 || state.composing || state.justEnded;
}

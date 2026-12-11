export type PinDragState = { source: string; original: string[]; preview: string[]; repositorySignature: string; mode: "pointer" | "keyboard" };
export function beginPinDrag(order: string[], source: string, repositorySignature: string, mode: PinDragState["mode"]): PinDragState | null {
  return order.includes(source) ? { source, original: [...order], preview: [...order], repositorySignature, mode } : null;
}
export function movePinDrag(state: PinDragState, index: number): PinDragState {
  const preview = state.preview.filter((key) => key !== state.source);
  preview.splice(Math.max(0, Math.min(index, preview.length)), 0, state.source);
  return preview.every((key, i) => state.preview[i] === key) ? state : { ...state, preview };
}
export function finishPinDrag(state: PinDragState): { order: string[]; changed: boolean } {
  return { order: state.preview, changed: state.preview.some((key, i) => key !== state.original[i]) };
}
export function cancelPinDrag(state: PinDragState): string[] {
  return state.original;
}

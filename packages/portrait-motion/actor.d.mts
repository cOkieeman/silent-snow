export interface PortraitController {
  setExpression(expression: number): void;
  dispose(): void;
}

export function createPortrait(
  canvas: HTMLCanvasElement,
  expression: number,
  onReady: () => void,
  onFailure: () => void
): PortraitController;

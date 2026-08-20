export type ImageContentRect = Pick<DOMRect, "left" | "top" | "width" | "height">;

export function pointFromImageClientPosition(rect: ImageContentRect, clientX: number, clientY: number) {
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return undefined;
  return {
    xPercent: roundCoordinate(clampPercent((clientX - rect.left) / rect.width * 100)),
    yPercent: roundCoordinate(clampPercent((clientY - rect.top) / rect.height * 100))
  };
}

function clampPercent(value: number) {
  return Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));
}

function roundCoordinate(value: number) {
  return Math.round(value * 100) / 100;
}

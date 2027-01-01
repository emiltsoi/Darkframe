// Non-destructive session view rotation (design doc Part 2.2). Pure helpers
// only: Darkframe is a viewer, not an editor — nothing here touches disk.
export type RotationDegrees = 0 | 90 | 180 | 270

const CLOCKWISE: Record<RotationDegrees, RotationDegrees> = {
  0: 90,
  90: 180,
  180: 270,
  270: 0,
}

const COUNTER_CLOCKWISE: Record<RotationDegrees, RotationDegrees> = {
  0: 270,
  90: 0,
  180: 90,
  270: 180,
}

export function rotateClockwise(deg: RotationDegrees): RotationDegrees {
  return CLOCKWISE[deg]
}

export function rotateCounterClockwise(deg: RotationDegrees): RotationDegrees {
  return COUNTER_CLOCKWISE[deg]
}

// The visual bounding box of the photo after rotation: 90/270 swap the axes,
// 0/180 keep them. Every fit-mode computation in Viewer and useViewerTransform
// runs against this effective size so a rotated landscape fills the vertical
// viewport instead of overflowing or shrinking.
export function getEffectiveDimensions(
  size: { width: number; height: number },
  rotation: RotationDegrees,
): { width: number; height: number } {
  if (rotation === 90 || rotation === 270) {
    return { width: size.height, height: size.width }
  }
  return size
}
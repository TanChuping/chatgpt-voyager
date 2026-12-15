/** The historical pixel-to-percent projection uses the same fixed reference in every window. */
const LEGACY_BASELINE_PX = 1200;

// Visuals have no legacy pixel values or implied opt-in.
export const VISUAL_WIDTH = { min: 30, max: 100, defaultValue: 60 };

export function isVisualWidth(value: unknown): value is number {
  return typeof value === 'number' && value >= VISUAL_WIDTH.min && value <= VISUAL_WIDTH.max;
}

export function visualWidthPercent(value: unknown): number {
  return isVisualWidth(value) ? Math.round(value) : VISUAL_WIDTH.defaultValue;
}

export function layoutWidthPercent(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const percent = raw > 100 ? (raw / LEGACY_BASELINE_PX) * 100 : raw;
  return Math.min(100, Math.max(30, Math.round(percent)));
}

export function layoutWidthEnabled(raw: unknown, flag: unknown, fallback: number): boolean {
  return flag === undefined ? layoutWidthPercent(raw, fallback) !== fallback : flag === true;
}

/** Preserve the stored unit and any fractional value that already projects to this selection. */
export function editedLayoutWidth(raw: unknown, percent: number, fallback: number): number | undefined {
  if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 30 || raw > 2400)) {
    throw new Error('Unrecognized stored layout width');
  }
  if (layoutWidthPercent(raw, fallback) === percent) return undefined;
  return typeof raw === 'number' && raw > 100 ? Math.round((percent * LEGACY_BASELINE_PX) / 100) : percent;
}

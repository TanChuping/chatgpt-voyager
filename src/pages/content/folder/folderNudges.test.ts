import { expect, it } from 'vitest';
import { shouldShowFloatingModeNudge } from './floatingModeNudge';
import { shouldShowHideArchivedNudge } from './hideArchivedNudge';

it.each([
  [false, false, true],
  [false, true, false],
  [true, false, false],
  [true, true, false],
])(
  'shows folder hints only when unseen and inactive (seen %s, active %s)',
  (nudgeShown, active, expected) => {
    expect(shouldShowFloatingModeNudge({ nudgeShown, floatingAlreadyOpen: active })).toBe(expected);
    expect(shouldShowHideArchivedNudge({ nudgeShown, hideArchivedAlreadyOn: active })).toBe(
      expected,
    );
  },
);

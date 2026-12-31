import { describe, expect, it } from 'vitest';
import { computePillBounds, PILL_WINDOW_HEIGHT, PILL_WINDOW_WIDTH } from '../src/main/pillWindow';
import {
  computeDockedBounds,
  computeSecondaryDockBounds,
  isRectOnSecondaryDisplay,
  pickSecondaryDisplay,
  type DisplayLike,
} from '../src/main/windowDocking';

describe('computeDockedBounds', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const winSize = { width: 410, height: 780 };

  it('docks to the right edge of the League client when space fits', () => {
    const client = { x: 200, y: 120, width: 1280, height: 720 };
    expect(computeDockedBounds(client, workArea, winSize)).toEqual({ x: 1488, y: 120 });
  });

  it('falls back to the left edge when the right side overflows the work area', () => {
    const client = { x: 600, y: 100, width: 1280, height: 720 };
    expect(computeDockedBounds(client, workArea, winSize)).toEqual({ x: 182, y: 100 });
  });

  it('snaps inside the right edge of workArea when neither side fits', () => {
    const client = { x: 100, y: 80, width: 1700, height: 900 };
    expect(computeDockedBounds(client, workArea, winSize)).toEqual({ x: 1498, y: 80 });
  });

  it('clamps vertical position inside workArea bounds', () => {
    const lowClient = { x: 100, y: 500, width: 1280, height: 720 };
    expect(computeDockedBounds(lowClient, workArea, winSize)).toEqual({ x: 1388, y: 252 });

    const highClient = { x: 100, y: -40, width: 1280, height: 720 };
    expect(computeDockedBounds(highClient, workArea, winSize)).toEqual({ x: 1388, y: 8 });
  });

  it('respects non-zero workArea origins on secondary monitors', () => {
    const secondary = { x: 1920, y: 0, width: 1920, height: 1040 };
    const client = { x: 2020, y: 100, width: 1280, height: 720 };
    expect(computeDockedBounds(client, secondary, winSize)).toEqual({ x: 3308, y: 100 });
  });

  it('handles negative-X secondary monitor bounds accurately', () => {
    const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 };

    // Fits on right side of client while still remaining on negative-X monitor
    const clientLeft = { x: -1800, y: 120, width: 1280, height: 720 };
    expect(computeDockedBounds(clientLeft, leftMonitor, winSize)).toEqual({ x: -512, y: 120 });

    // Overflows past x=0 -> falls back to left side inside [-1920, 0)
    const clientRight = { x: -1350, y: 100, width: 1280, height: 720 };
    expect(computeDockedBounds(clientRight, leftMonitor, winSize)).toEqual({ x: -1768, y: 100 });

    // Neither side fits -> snaps inside right edge of negative-X workArea
    const clientWide = { x: -1820, y: 80, width: 1700, height: 900 };
    expect(computeDockedBounds(clientWide, leftMonitor, winSize)).toEqual({ x: -422, y: 80 });

    // Pill position on negative-X game window stays in negative-X DIP space
    const pillGameRect = { x: -1920, y: 0, width: 1920, height: 1080 };
    expect(
      computePillBounds(pillGameRect, 'right-upper', {
        width: PILL_WINDOW_WIDTH,
        height: PILL_WINDOW_HEIGHT,
      }),
    ).toEqual({
      x: -1920 + 1920 - PILL_WINDOW_WIDTH - 24,
      y: Math.round(1080 * 0.34),
    });
    expect(
      computePillBounds(pillGameRect, 'top-center', {
        width: PILL_WINDOW_WIDTH,
        height: PILL_WINDOW_HEIGHT,
      }),
    ).toEqual({
      x: -1920 + Math.round((1920 - PILL_WINDOW_WIDTH) / 2),
      y: Math.round(1080 * 0.09),
    });
  });
});

describe('secondary monitor docking', () => {
  const primaryDisplay: DisplayLike = {
    id: 1,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1392 },
  };
  const rightSecondary: DisplayLike = {
    id: 2,
    bounds: { x: 2560, y: 0, width: 2194, height: 1234 },
    workArea: { x: 2560, y: 0, width: 2194, height: 1186 },
  };
  const leftSecondary: DisplayLike = {
    id: 3,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
  };
  const farRight: DisplayLike = {
    id: 4,
    bounds: { x: 4754, y: 0, width: 1920, height: 1080 },
    workArea: { x: 4754, y: 0, width: 1920, height: 1040 },
  };
  const winSize = { width: 410, height: 780 };

  it('pickSecondaryDisplay selects appropriate secondary screen across topologies', () => {
    expect(pickSecondaryDisplay([primaryDisplay], null, 1)).toBeNull();
    expect(pickSecondaryDisplay([primaryDisplay, rightSecondary], null, 1)?.id).toBe(2);
    expect(pickSecondaryDisplay([primaryDisplay, leftSecondary], null, 1)?.id).toBe(3);

    // If LoL is running on DISPLAY2, the secondary coach screen should be DISPLAY1
    const gameOnSecondary = { x: 2660, y: 100, width: 1920, height: 1080 };
    expect(pickSecondaryDisplay([primaryDisplay, rightSecondary], gameOnSecondary, 1)?.id).toBe(1);

    // 3 displays: picks nearest to game monitor
    const gameOnPrimary = { x: 0, y: 0, width: 2560, height: 1440 };
    expect(pickSecondaryDisplay([primaryDisplay, farRight, rightSecondary], gameOnPrimary, 1)?.id).toBe(2);
  });

  it('computeSecondaryDockBounds docks cleanly near game monitor edge and honors savedPos', () => {
    // Right secondary (user real geometry: DISPLAY1 2560x1440 + DISPLAY2 2560,0 2194x1234)
    expect(computeSecondaryDockBounds(rightSecondary.workArea, primaryDisplay.bounds, winSize, null)).toEqual({
      x: 2576,
      y: Math.round((1186 - 780) / 2),
      width: 410,
      height: 780,
    });

    // Left negative-X secondary -> docks to right edge closest to primary
    expect(computeSecondaryDockBounds(leftSecondary.workArea, primaryDisplay.bounds, winSize, null)).toEqual({
      x: -426,
      y: Math.round((1040 - 780) / 2),
      width: 410,
      height: 780,
    });

    // Saved manual drag position within secondary workArea is preserved & clamped
    expect(
      computeSecondaryDockBounds(rightSecondary.workArea, primaryDisplay.bounds, winSize, { x: 3800, y: 120 }),
    ).toEqual({
      x: 3800,
      y: 120,
      width: 410,
      height: 780,
    });

    // Saved position outside secondary monitor (e.g. disconnected/shifted) falls back to near edge
    expect(
      computeSecondaryDockBounds(rightSecondary.workArea, primaryDisplay.bounds, winSize, { x: 100, y: 100 }),
    ).toEqual({
      x: 2576,
      y: Math.round((1186 - 780) / 2),
      width: 410,
      height: 780,
    });

    // Small monitor height clamps window cleanly inside workArea
    const shortWorkArea = { x: 2560, y: 0, width: 1280, height: 700 };
    expect(computeSecondaryDockBounds(shortWorkArea, primaryDisplay.bounds, winSize, null)).toEqual({
      x: 2576,
      y: 12,
      width: 410,
      height: 676,
    });
  });

  it('isRectOnSecondaryDisplay distinguishes primary vs secondary correctly', () => {
    expect(
      isRectOnSecondaryDisplay({ x: 200, y: 100, width: 410, height: 780 }, [primaryDisplay], null, 1),
    ).toBe(false);
    expect(
      isRectOnSecondaryDisplay(
        { x: 200, y: 100, width: 410, height: 780 },
        [primaryDisplay, rightSecondary],
        null,
        1,
      ),
    ).toBe(false);
    expect(
      isRectOnSecondaryDisplay(
        { x: 2600, y: 200, width: 410, height: 780 },
        [primaryDisplay, rightSecondary],
        null,
        1,
      ),
    ).toBe(true);
  });
});

/**
 * A stand-in for Cloudflare's three point-in-time recovery calls, which the local runtime does not have: a test object
 * takes it in its constructor, and the tests read what the shell asked for and choose the answers. It restores nothing:
 * that a restore brings the state back is tried on real servers.
 */
export const pointInTime = {
  /** Every bookmark a restore was set to, in order. */
  restores: [] as string[],
  /** The alarm confirmed in storage by the last `sync()` when each restore was asked for, refused ones included. */
  alarms: [] as (number | null)[],
  /** The alarm when the bookmark of each time was asked for. */
  lookupAlarms: [] as (number | null)[],
  /** The error `getCurrentBookmark()` throws, while one is set. */
  currentFails: undefined as Error | undefined,
  /** The error `onNextSessionRestoreBookmark()` throws, while one is set. */
  restoreFails: undefined as Error | undefined,
  /** While set, a restore's bookmark call waits for it. */
  hold: undefined as Promise<void> | undefined,
};

let count = 0;

/** Back to answering every call, with no restore recorded. */
export function resetPointInTime(): void {
  pointInTime.restores.length = 0;
  pointInTime.alarms.length = 0;
  pointInTime.lookupAlarms.length = 0;
  pointInTime.currentFails = undefined;
  pointInTime.restoreFails = undefined;
  pointInTime.hold = undefined;
}

/** Gives `storage` the stand-in's calls. */
export function standInPointInTime(storage: DurableObjectStorage): void {
  storage.getCurrentBookmark = () => {
    if (pointInTime.currentFails !== undefined) return Promise.reject(pointInTime.currentFails);
    count += 1;
    return Promise.resolve(`bookmark-${count}`);
  };
  storage.getBookmarkForTime = async (time) => {
    pointInTime.lookupAlarms.push(await storage.getAlarm());
    return `bookmark-at-${Number(time)}`;
  };
  const sync = storage.sync.bind(storage);
  let confirmed: number | null = null;
  storage.sync = async () => {
    await sync();
    confirmed = await storage.getAlarm();
  };
  storage.onNextSessionRestoreBookmark = async (bookmark) => {
    pointInTime.alarms.push(confirmed);
    await pointInTime.hold;
    if (pointInTime.restoreFails !== undefined) throw pointInTime.restoreFails;
    pointInTime.restores.push(bookmark);
    return `undo-${bookmark}`;
  };
}

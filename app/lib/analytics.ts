// The inactivity threshold lives here rather than in analyticsService so that
// pages can state it without pulling the database driver into the browser
// bundle.

/** A student who has not completed is inactive after more than this long. */
export const INACTIVE_AFTER_DAYS = 14;

// Migration 008: the cash already in the drawer when the day started (closing the day).
export const migration008 = `
ALTER TABLE day_closings ADD COLUMN opening_paise INTEGER NOT NULL DEFAULT 0;
`;

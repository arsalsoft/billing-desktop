// Migration 009: a device's own bill number prefix (phones: "M1-", "M2-"…). Local table, not synced.
export const migration009 = `
ALTER TABLE device ADD COLUMN bill_prefix TEXT;
`;

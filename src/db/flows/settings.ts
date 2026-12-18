import { randomUUID } from 'node:crypto';
import type { AppSettings, BusinessProfileInput } from '../../shared/api-types';
import type { DataService, WriteOptions } from '../data-service';
import type { Db } from '../open';
import { SETTING_KEYS } from '../queries/settings';
import { nowIso } from '../time';
import { FlowError, clean } from './common';

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/** Saves an image in the local images table and returns its id. */
export function storeImage(db: Db, mime: string, data: Buffer): string {
  const id = randomUUID();
  db.prepare(`INSERT INTO images (id, mime, data, created_at) VALUES (?, ?, ?, ?)`).run(id, mime, data, nowIso());
  return id;
}

export function saveBusinessProfile(db: Db, ds: DataService, input: BusinessProfileInput): void {
  ds.transaction(() => {
    const name = clean(input.name);
    if (!name) throw new FlowError('Enter the business name.');
    const fields: Record<string, unknown> = { name, phone: clean(input.phone), address: clean(input.address) };
    if (input.logoDataUrl === null) fields.logo_image_id = null;
    else if (typeof input.logoDataUrl === 'string') {
      const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(input.logoDataUrl);
      if (!m) throw new FlowError('The logo must be a PNG, JPEG, GIF or WebP image.');
      const data = Buffer.from(m[2], 'base64');
      if (data.length > MAX_LOGO_BYTES) throw new FlowError('The logo is too big (2 MB at most).');
      fields.logo_image_id = storeImage(db, m[1], data);
    }
    const current = db
      .prepare(`SELECT id FROM business_profile WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1`)
      .get() as { id: string } | undefined;
    if (current) ds.update('business_profile', current.id, fields);
    else ds.insert('business_profile', fields);
  });
}

export function setSetting(db: Db, ds: DataService, key: string, value: string | null, opts?: WriteOptions): void {
  const row = db
    .prepare(`SELECT id, value FROM settings WHERE key = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`)
    .get(key) as { id: string; value: string | null } | undefined;
  if (!row) ds.insert('settings', { key, value }, opts);
  else if (row.value !== value) ds.update('settings', row.id, { value }, opts);
}

export function saveAppSettings(db: Db, ds: DataService, input: AppSettings): void {
  ds.transaction(() => {
    if (input.defaultPaymentTypeId && !ds.get('payment_types', input.defaultPaymentTypeId)) {
      throw new FlowError('Payment type not found.');
    }
    if (input.counterPartyId) {
      const p = ds.get('parties', input.counterPartyId);
      if (!p || p.deleted_at) throw new FlowError('Counter party not found.');
    }
    setSetting(db, ds, SETTING_KEYS.roundOffDefault, input.roundOffDefault ? '1' : '0');
    setSetting(db, ds, SETTING_KEYS.defaultPaymentTypeId, input.defaultPaymentTypeId);
    setSetting(db, ds, SETTING_KEYS.counterPartyId, input.counterPartyId);
  });
}

/** Adds a bank account as a payment type. */
export function addBankAccount(db: Db, ds: DataService, name: string): { id: string } {
  const n = clean(name);
  if (!n) throw new FlowError('Enter the bank account name.');
  return { id: ds.insert('payment_types', { kind: 'bank', name: n }).id };
}

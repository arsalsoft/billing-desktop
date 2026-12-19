import type { AppSettings, BusinessProfile } from '../../shared/api-types';
import type { Db } from '../open';
import { toBase64 } from '../bytes';

export const SETTING_KEYS = {
  roundOffDefault: 'sale.round_off_default',
  defaultPaymentTypeId: 'payment.default_type_id',
  counterPartyId: 'sale.counter_party_id',
  oldPaymentsLinkedAt: 'data.old_payments_linked_at',
  oldPaymentsRule: 'data.old_payments_rule',
  oldBillsRestoredAt: 'data.old_bills_restored_at',
  reminderMessage: 'reminder.message',
} as const;

/** Name of the counter party used when none is set: the shop's existing one. */
export const DEFAULT_COUNTER_PARTY_NAME = 'cash sale';

export function counterPartyId(db: Db): string | null {
  const set = getSetting(db, SETTING_KEYS.counterPartyId);
  if (set) {
    const live = db.prepare(`SELECT id FROM parties WHERE id = ? AND deleted_at IS NULL`).get(set) as { id: string } | undefined;
    if (live) return live.id;
  }
  const byName = db
    .prepare(`SELECT id FROM parties WHERE lower(trim(name)) = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1`)
    .get(DEFAULT_COUNTER_PARTY_NAME) as { id: string } | undefined;
  return byName?.id ?? null;
}

export function getSetting(db: Db, key: string): string | null {
  const r = db
    .prepare(`SELECT value FROM settings WHERE key = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`)
    .get(key) as { value: string | null } | undefined;
  return r ? r.value : null;
}

export function getAppSettings(db: Db): AppSettings {
  const round = getSetting(db, SETTING_KEYS.roundOffDefault);
  let payType = getSetting(db, SETTING_KEYS.defaultPaymentTypeId);
  if (!payType) {
    const cash = db
      .prepare(`SELECT id FROM payment_types WHERE deleted_at IS NULL ORDER BY kind = 'cash' DESC, legacy_id LIMIT 1`)
      .get() as { id: string } | undefined;
    payType = cash?.id ?? null;
  }
  return {
    roundOffDefault: round === null ? true : round === '1',
    defaultPaymentTypeId: payType,
    counterPartyId: counterPartyId(db),
  };
}

export function getBusinessProfile(db: Db): BusinessProfile {
  const p = db
    .prepare(`SELECT * FROM business_profile WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1`)
    .get() as Record<string, any> | undefined;
  if (!p) return { id: null, version: 0, name: '', phone: null, address: null, logoDataUrl: null };
  let logo: string | null = null;
  if (p.logo_image_id) {
    const img = db.prepare(`SELECT mime, data FROM images WHERE id = ?`).get(p.logo_image_id) as
      | { mime: string; data: Uint8Array }
      | undefined;
    if (img) logo = `data:${img.mime};base64,${toBase64(img.data)}`;
  }
  return { id: p.id, version: p.version, name: p.name, phone: p.phone, address: p.address, logoDataUrl: logo };
}

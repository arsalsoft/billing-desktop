import { existsSync } from 'node:fs';
import type { OldPaymentLinkResult } from '../shared/api-types';
import { DataService, type Values } from '../db/data-service';
import { computeItemStock, computePartyBalance } from '../db/ledger';
import { openDatabase, type Db } from '../db/open';
import type { SyncedTable } from '../db/tables';
import { toPctMilli, toMilli, toPaise } from '../db/units';
import { storeImage } from '../db/flows/settings';
import { setSetting } from '../db/flows/settings';
import { SETTING_KEYS } from '../db/queries/settings';
import { nowIso } from '../db/time';
import {
  IMPORTED_TABLES,
  LEGACY_ADJ_TYPES,
  LEGACY_NAME_EXPENSE,
  LEGACY_NAME_PARTY,
  LEGACY_TXN_TYPES,
  SKIPPED_TABLES,
  isSearchIndexTable,
  legacyRows,
  openLegacySource,
} from './legacy-source';

export interface TableCount {
  read: number;
  written: number;
}

export interface UnmappedRow {
  table: string;
  legacyId: number | string | null;
  reason: string;
}

export interface ImportSummary {
  tables: Record<string, TableCount>;
  unmapped: UnmappedRow[];
  warnings: string[];
  skippedTables: Record<string, string>;
  /** Tables in the source that have rows but are neither imported nor skipped on purpose. */
  unknownTablesWithRows: Record<string, number>;
  outboxRows: number;
  /** Parties / items whose stored balance or stock disagrees with our formula after import. */
  balanceMismatches: number;
  stockMismatches: number;
  /** Result of setting old payments against old sales. */
  oldPaymentLinks?: OldPaymentLinkResult;
}

type LegacyRow = Record<string, any>;

const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
const day = (v: unknown): string | null => {
  const s = str(v);
  return s ? s.slice(0, 10) : null;
};
const flag = (v: unknown): number => (v ? 1 : 0);
const positiveId = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v : null);

/**
 * Reads the previous software's data file (read only) and writes everything
 * into a new database of ours at targetPath. targetPath must not exist yet.
 */
export function importLegacy(sourcePath: string, targetPath: string): ImportSummary {
  if (existsSync(targetPath)) {
    throw new Error(`target already exists, refusing to import twice: ${targetPath}`);
  }
  const src = openLegacySource(sourcePath);
  const db = openDatabase(targetPath);
  try {
    return runImport(src, db);
  } finally {
    src.close();
    db.close();
  }
}

export function runImport(src: Db, db: Db): ImportSummary {
  const ds = new DataService(db);
  const summary: ImportSummary = {
    tables: {},
    unmapped: [],
    warnings: [],
    skippedTables: {},
    unknownTablesWithRows: {},
    outboxRows: 0,
    balanceMismatches: 0,
    stockMismatches: 0,
  };
  const opts = { initialLoad: true };
  const count = (t: string) => (summary.tables[t] ??= { read: 0, written: 0 });
  const unmapped = (table: string, legacyId: unknown, reason: string) =>
    summary.unmapped.push({ table, legacyId: (legacyId as number) ?? null, reason });

  // legacy id -> our uuid, per legacy table
  const ids: Record<string, Map<number, string>> = {};
  const idMap = (t: string) => (ids[t] ??= new Map());
  const ref = (t: string, legacyId: unknown): string | null => {
    const id = positiveId(legacyId);
    return id === null ? null : (idMap(t).get(id) ?? null);
  };

  /** Reads every row of a legacy table, maps it, writes it. A row that fails is listed, not imported. */
  const importTable = (
    legacyTable: string,
    idColumn: string,
    target: SyncedTable,
    map: (r: LegacyRow) => Values | string,
  ) => {
    const c = count(legacyTable);
    for (const r of legacyRows(src, legacyTable, idColumn)) {
      c.read++;
      let values: Values | string;
      try {
        values = map(r);
      } catch (err) {
        values = (err as Error).message;
      }
      if (typeof values === 'string') {
        unmapped(legacyTable, r[idColumn], values);
        continue;
      }
      const saved = ds.insert(target, { legacy_id: r[idColumn], ...values }, opts);
      idMap(legacyTable).set(r[idColumn], saved.id);
      c.written++;
    }
  };

  ds.transaction(() => {
    // ---------------------------------------------------------- business
    // Only the business logo is imported from the image table (local images table).
    const images = count('kb_images');
    const logoIds = new Map<number, string>();
    for (const img of legacyRows(src, 'kb_images', 'image_id')) {
      images.read++;
      const used = legacyRows(src, 'kb_firms', 'firm_id').some((f) => f.firm_logo === img.image_id);
      const data = img.image_bitmap as Buffer | null;
      if (!used) {
        unmapped('kb_images', img.image_id, 'not the business logo');
        continue;
      }
      const mime = !data ? null : data[0] === 0x89 && data[1] === 0x50 ? 'image/png' : data[0] === 0xff && data[1] === 0xd8 ? 'image/jpeg' : null;
      if (!data || !mime) {
        unmapped('kb_images', img.image_id, 'logo is not a PNG or JPEG image');
        continue;
      }
      logoIds.set(img.image_id, storeImage(db, mime, data));
      images.written++;
    }

    importTable('kb_firms', 'firm_id', 'business_profile', (r) => ({
      logo_image_id: logoIds.get(r.firm_logo) ?? null,
      name: str(r.firm_name) ?? '',
      phone: str(r.firm_phone),
      email: str(r.firm_email),
      address: str(r.firm_address),
      pincode: str(r.firm_pincode),
      state: str(r.firm_state),
      gstin: str(r.firm_gstin_number),
      tin: str(r.firm_tin_number),
      business_type: r.firm_business_type ?? null,
      business_category: str(r.firm_business_category),
      description: str(r.firm_description),
      invoice_prefix: str(r.firm_invoice_prefix),
      next_invoice_number: r.firm_invoice_number ?? null,
      bank_name: str(r.firm_bank_name),
      bank_account_number: str(r.firm_bank_account_number),
      bank_ifsc: str(r.firm_bank_ifsc_code),
      upi_account_number: str(r.firm_upi_bank_account_number),
      upi_ifsc: str(r.firm_upi_bank_ifsc_code),
      dispatch_address: str(r.firm_dispatch_address),
      dispatch_pincode: str(r.firm_dispatch_pincode),
    }));

    // ------------------------------------------------------------- units
    importTable('kb_item_units', 'unit_id', 'units', (r) => ({
      name: str(r.unit_name) ?? '',
      short_name: str(r.unit_short_name) ?? '',
      is_builtin: r.unit_deletable === 0 ? 1 : 0,
    }));
    importTable('kb_item_units_mapping', 'unit_mapping_id', 'unit_conversions', (r) => {
      const base = ref('kb_item_units', r.base_unit_id);
      const second = ref('kb_item_units', r.secondary_unit_id);
      if (!base || !second) return 'unit not found';
      return { base_unit_id: base, secondary_unit_id: second, rate: r.conversion_rate };
    });

    // ------------------------------------------------------------- items
    importTable('kb_item_categories', 'item_category_id', 'item_categories', (r) => ({
      name: str(r.item_category_name) ?? '',
    }));
    importTable('kb_items', 'item_id', 'items', (r) => {
      if (positiveId(r.item_tax_id)) summary.warnings.push(`item ${r.item_id}: tax code not mapped (no tax table imported)`);
      return {
        name: str(r.item_name) ?? '',
        code: str(r.item_code),
        description: str(r.item_description),
        category_id: ref('kb_item_categories', r.category_id),
        base_unit_id: ref('kb_item_units', r.base_unit_id),
        secondary_unit_id: ref('kb_item_units', r.secondary_unit_id),
        unit_conversion_id: ref('kb_item_units_mapping', r.unit_mapping_id),
        sale_price_paise: toPaise(r.item_sale_unit_price),
        purchase_price_paise: toPaise(r.item_purchase_unit_price),
        wholesale_price_paise: toPaise(r.item_wholesale_price),
        wholesale_min_qty_milli: toMilli(r.item_min_wholesale_qty),
        mrp_paise: toPaise(r.item_mrp),
        discount_type: r.item_discount_type ?? null,
        discount_pct_milli: toPctMilli(r.item_discount),
        hsn_sac_code: str(r.item_hsn_sac_code),
        tax_rate_pct_milli: null,
        sale_price_tax_inclusive: r.item_tax_type === 1 ? 1 : 0,
        purchase_price_tax_inclusive: r.item_tax_type_purchase === 1 ? 1 : 0,
        // Stored as the source had it; checked against our stock formula at the end.
        stock_qty_milli: toMilli(r.item_stock_quantity),
        min_stock_qty_milli: toMilli(r.item_min_stock_quantity),
        location: str(r.item_location),
        is_active: r.item_is_active === 0 ? 0 : 1,
      };
    });

    // ----------------------------------------------------------- parties
    importTable('kb_party_groups', 'party_group_id', 'party_groups', (r) => ({
      name: str(r.party_group_name) ?? '',
    }));

    // The source does not mark customers vs suppliers; we infer it from their bills.
    // Opening balances are their own entries; a copy is kept on the party.
    const sellsTo = new Set<number>();
    const buysFrom = new Set<number>();
    const openingPaise = new Map<number, number>();
    for (const t of legacyRows(src, 'kb_transactions', 'txn_id')) {
      const type = LEGACY_TXN_TYPES[t.txn_type];
      if (type === 'sale') sellsTo.add(t.txn_name_id);
      if (type === 'purchase') buysFrom.add(t.txn_name_id);
      if (type === 'party_opening_balance') {
        try {
          openingPaise.set(t.txn_name_id, (openingPaise.get(t.txn_name_id) ?? 0) + toPaise(t.txn_balance_amount));
        } catch {
          /* reported when the transaction itself is imported */
        }
      }
    }

    const names = count('kb_names');
    for (const r of legacyRows(src, 'kb_names', 'name_id')) {
      names.read++;
      try {
        if (r.name_type === LEGACY_NAME_PARTY) {
          const partyType = buysFrom.has(r.name_id) ? (sellsTo.has(r.name_id) ? 'both' : 'supplier') : 'customer';
          const saved = ds.insert(
            'parties',
            {
              legacy_id: r.name_id,
              name: str(r.full_name) ?? '',
              party_type: partyType,
              group_id: ref('kb_party_groups', r.name_group_id),
              phone: str(r.phone_number),
              email: str(r.email),
              address: str(r.address),
              shipping_address: str(r.name_shipping_address),
              pincode: str(r.pincode),
              shipping_pincode: str(r.name_shipping_pincode),
              state: str(r.name_state),
              gstin: str(r.name_gstin_number),
              tin: str(r.name_tin_number),
              opening_balance_paise: openingPaise.get(r.name_id) ?? 0,
              // Stored as the source had it; checked against our balance formula at the end.
              current_balance_paise: toPaise(r.amount),
              credit_limit_paise: r.credit_limit === null || r.credit_limit === undefined ? null : toPaise(r.credit_limit),
              credit_limit_enabled: flag(r.credit_limit_enabled),
              last_txn_date: day(r.name_last_txn_date),
            },
            opts,
          );
          idMap('kb_names').set(r.name_id, saved.id);
          names.written++;
        } else if (r.name_type === LEGACY_NAME_EXPENSE) {
          const saved = ds.insert(
            'expense_categories',
            {
              legacy_id: r.name_id,
              name: str(r.full_name) ?? '',
              legacy_expense_type: r.name_expense_type === null ? null : Number(r.name_expense_type),
            },
            opts,
          );
          idMap('kb_names_expense').set(r.name_id, saved.id);
          names.written++;
        } else {
          unmapped('kb_names', r.name_id, `unknown name_type ${r.name_type}`);
        }
      } catch (err) {
        unmapped('kb_names', r.name_id, (err as Error).message);
      }
    }

    importTable('kb_address', 'address_id', 'party_addresses', (r) => {
      const party = ref('kb_names', r.name_id);
      if (!party) return 'party not found';
      return { party_id: party, kind: r.address_type ?? null, address: str(r.address) ?? '' };
    });

    // ----------------------------------------------------- lookup tables
    importTable('kb_paymentTypes', 'paymentType_id', 'payment_types', (r) => ({
      kind: (str(r.paymentType_type) ?? 'other').toLowerCase(),
      name: str(r.paymentType_name) ?? '',
      bank_name: str(r.paymentType_bankName),
      account_number: str(r.paymentType_accountNumber),
      ifsc: str(r.pt_bank_ifsc_code),
      account_holder: str(r.pt_bank_account_holder_name),
      upi_id: str(r.pt_bank_upi_id),
      opening_balance_paise: toPaise(r.paymentType_opening_balance),
      opening_date: day(r.paymentType_opening_date),
    }));
    importTable('kb_payment_terms', 'payment_term_id', 'payment_terms', (r) => ({
      name: str(r.term_name) ?? '',
      days: r.term_days ?? 0,
      is_default: flag(r.is_default),
    }));
    importTable('kb_custom_fields', 'custom_field_id', 'custom_fields', (r) => ({
      name: str(r.custom_field_display_name) ?? '',
      field_type: r.custom_field_type ?? null,
      is_visible: flag(r.custom_field_visibility),
    }));
    importTable('kb_extra_charges', 'extra_charges_id', 'extra_charges', (r) => ({
      name: str(r.extra_charges_name) ?? '',
    }));

    // ------------------------------------------------------ transactions
    importTable('kb_transactions', 'txn_id', 'transactions', (r) => {
      const type = LEGACY_TXN_TYPES[r.txn_type];
      if (!type) return `unknown transaction type ${r.txn_type}`;
      const party = ref('kb_names', r.txn_name_id);
      if (positiveId(r.txn_name_id) && !party) return 'party not found';
      const date = day(r.txn_date);
      if (!date) return 'no date';
      const paid = toPaise(r.txn_cash_amount);
      const balance = toPaise(r.txn_balance_amount);
      return {
        txn_type: type,
        legacy_type: r.txn_type,
        party_id: party,
        party_display_name: str(r.txn_display_name),
        txn_date: date,
        txn_time_seconds: r.txn_time ?? null,
        due_date: day(r.txn_due_date),
        ref_number: str(r.txn_ref_number_char),
        invoice_prefix: str(r.txn_invoice_prefix),
        description: str(r.txn_description),
        payment_type_id: ref('kb_paymentTypes', r.txn_payment_type_id),
        payment_reference: str(r.txn_payment_reference),
        payment_term_id: ref('kb_payment_terms', r.txn_payment_term_id),
        discount_pct_milli: toPctMilli(r.txn_discount_percent),
        discount_paise: toPaise(r.txn_discount_amount),
        tax_pct_milli: toPctMilli(r.txn_tax_percent),
        tax_paise: toPaise(r.txn_tax_amount),
        round_off_paise: toPaise(r.txn_round_off_amount),
        extra_charge_1_paise: toPaise(r.txn_ac1_amount),
        extra_charge_2_paise: toPaise(r.txn_ac2_amount),
        extra_charge_3_paise: toPaise(r.txn_ac3_amount),
        total_paise: paid + balance,
        paid_paise: paid,
        balance_paise: balance,
        payment_status: balance === 0 ? 'paid' : paid === 0 ? 'unpaid' : 'partial',
        tax_inclusive: r.txn_tax_inclusive ?? null,
        place_of_supply: str(r.txn_place_of_supply),
        billing_address: str(r.txn_billing_address),
        shipping_address: str(r.txn_shipping_address),
        po_date: day(r.txn_po_date),
        po_ref_number: str(r.txn_po_ref_number),
        eway_bill_number: str(r.txn_eway_bill_number),
        custom_data: str(r.txn_custom_field),
      };
    });

    const lineNo = new Map<string, number>();
    importTable('kb_lineitems', 'lineitem_id', 'transaction_lines', (r) => {
      const txn = ref('kb_transactions', r.lineitem_txn_id);
      if (!txn) return 'transaction not imported or not found';
      const item = ref('kb_items', r.item_id);
      if (positiveId(r.item_id) && !item) return 'item not found';
      if (positiveId(r.lineitem_unit_mapping_id)) {
        summary.warnings.push(`line ${r.lineitem_id}: uses a unit conversion; quantity unit needs checking`);
      }
      if (positiveId(r.lineitem_tax_id)) summary.warnings.push(`line ${r.lineitem_id}: tax code not mapped`);
      const n = (lineNo.get(txn) ?? 0) + 1;
      lineNo.set(txn, n);
      return {
        transaction_id: txn,
        line_no: n,
        item_id: item,
        description: str(r.lineitem_description),
        quantity_milli: toMilli(r.quantity),
        free_quantity_milli: toMilli(r.lineitem_free_quantity),
        unit_id: ref('kb_item_units', r.lineitem_unit_id),
        unit_conversion_id: ref('kb_item_units_mapping', r.lineitem_unit_mapping_id),
        price_paise: toPaise(r.priceperunit),
        mrp_paise: toPaise(r.lineitem_mrp),
        discount_pct_milli: toPctMilli(r.lineitem_discount_percent),
        discount_paise: toPaise(r.lineitem_discount_amount),
        tax_rate_pct_milli: null,
        tax_paise: toPaise(r.lineitem_tax_amount),
        cess_paise: toPaise(r.lineitem_additional_cess),
        total_paise: toPaise(r.total_amount),
        batch_number: str(r.lineitem_batch_number),
        serial_number: str(r.lineitem_serial_number),
        expiry_date: day(r.lineitem_expiry_date),
        manufacturing_date: day(r.lineitem_manufacturing_date),
        size: str(r.lineitem_size),
      };
    });

    importTable('kb_item_adjustments', 'item_adj_id', 'stock_adjustments', (r) => {
      const type = LEGACY_ADJ_TYPES[r.item_adj_type];
      if (!type) return `unknown stock adjustment type ${r.item_adj_type}`;
      const item = ref('kb_items', r.item_adj_item_id);
      if (!item) return 'item not found';
      const date = day(r.item_adj_date);
      if (!date) return 'no date';
      return {
        item_id: item,
        adjustment_type: type,
        legacy_type: r.item_adj_type,
        quantity_milli: toMilli(r.item_adj_quantity),
        price_paise: toPaise(r.item_adj_atprice),
        unit_id: ref('kb_item_units', r.item_adj_unit_id),
        adjustment_date: date,
        description: str(r.item_adj_description),
      };
    });

    importTable('kb_party_item_rate', 'party_item_rate_id', 'party_item_rates', (r) => {
      const party = ref('kb_names', r.party_item_rate_party_id);
      const item = ref('kb_items', r.party_item_rate_item_id);
      if (!party) return 'party not found';
      if (!item) return 'item not found';
      return {
        party_id: party,
        item_id: item,
        sale_price_paise: r.party_item_rate_sale_price === null ? null : toPaise(r.party_item_rate_sale_price),
        purchase_price_paise: r.party_item_rate_purchase_price === null ? null : toPaise(r.party_item_rate_purchase_price),
      };
    });

    // Settings are kept for reference only (local table, not synced).
    const settings = count('kb_settings');
    const putSetting = db.prepare('INSERT INTO legacy_settings (legacy_id, key, value) VALUES (?, ?, ?)');
    for (const r of legacyRows(src, 'kb_settings', 'setting_id')) {
      settings.read++;
      putSetting.run(r.setting_id, r.setting_key, r.setting_value);
      settings.written++;
    }

    // ------------- stored balance / stock must match our own formulas
    for (const p of ds.list('parties')) {
      if (computePartyBalance(db, p.id) !== p.current_balance_paise) {
        summary.balanceMismatches++;
        summary.warnings.push(`party legacy ${p.legacy_id}: stored balance differs from formula`);
      }
    }
    for (const it of ds.list('items')) {
      if (computeItemStock(db, it.id) !== it.stock_qty_milli) {
        summary.stockMismatches++;
        summary.warnings.push(`item legacy ${it.legacy_id}: stored stock differs from formula`);
      }
    }
    // Old bills keep the paid / balance the old program showed: old payments are not set
    // against old bills here (Settings > Data can still do that by hand). Marked as done,
    // so the start-up restore has nothing to do.
    setSetting(db, ds, SETTING_KEYS.oldBillsRestoredAt, nowIso(), opts);
  });

  // ------------------------------------------- tables we did not touch
  const allTables = src
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence'")
    .all() as { name: string }[];
  for (const { name } of allTables) {
    if (isSearchIndexTable(name)) {
      summary.skippedTables[name] = 'search index, rebuildable';
      continue;
    }
    if (IMPORTED_TABLES.includes(name)) continue;
    const n = (src.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n;
    if (SKIPPED_TABLES[name]) summary.skippedTables[name] = `${SKIPPED_TABLES[name]} (${n} rows)`;
    else if (n > 0) summary.unknownTablesWithRows[name] = n;
  }

  summary.outboxRows = (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE is_initial_load = 1').get() as { n: number }).n;
  return summary;
}

export function formatSummary(s: ImportSummary): string {
  const lines: string[] = ['Import summary', '', 'Source table                 read   written'];
  for (const [t, c] of Object.entries(s.tables)) {
    lines.push(`${t.padEnd(26)} ${String(c.read).padStart(7)} ${String(c.written).padStart(9)}`);
  }
  lines.push('', `Outbox rows (initial load): ${s.outboxRows}`);
  lines.push(`Party balance mismatches after import: ${s.balanceMismatches}`);
  lines.push(`Item stock mismatches after import: ${s.stockMismatches}`);
  if (s.oldPaymentLinks) {
    const o = s.oldPaymentLinks;
    lines.push(`Old payments set against old sales: ${o.linksAdded} links, ${(o.amountLinkedPaise / 100).toFixed(2)}, ${o.billsChanged} bills changed status`);
  }
  lines.push('', `Rows that could not be mapped: ${s.unmapped.length}`);
  for (const u of s.unmapped) lines.push(`  ${u.table} #${u.legacyId}: ${u.reason}`);
  lines.push('', `Warnings: ${s.warnings.length}`);
  for (const w of s.warnings) lines.push(`  ${w}`);
  lines.push('', 'Skipped tables:');
  for (const [t, why] of Object.entries(s.skippedTables)) lines.push(`  ${t}: ${why}`);
  const unknown = Object.entries(s.unknownTablesWithRows);
  lines.push('', `Other source tables with rows, not imported: ${unknown.length}`);
  for (const [t, n] of unknown) lines.push(`  ${t}: ${n} rows`);
  return lines.join('\n');
}

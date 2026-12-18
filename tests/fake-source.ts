// Builds a tiny made-up source database shaped like the previous software's file.
// All names and numbers are invented. The real shop file is never used in tests.
import Database from 'better-sqlite3';

export interface FakeOptions {
  /** Adds a transaction with a type we do not know. */
  withUnknownType?: boolean;
}

/** Expected results for the made-up data. */
export const EXPECTED = {
  party1Balance: 1325, // rupees: 200 + 175 - 50 + 1000
  party2Balance: -300, // rupees: -400 + 100
  itemAStock: 105, // 100 opening + 10 bought - 5 sold
  itemBStock: 48.5, // 50 opening - 1.5 sold
};

export function buildFakeSource(path: string, opts: FakeOptions = {}): void {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE kb_firms (firm_id INTEGER PRIMARY KEY, firm_logo INTEGER, firm_name TEXT, firm_phone TEXT, firm_invoice_prefix TEXT, firm_invoice_number INTEGER, firm_gstin_number TEXT, firm_state TEXT);
    CREATE TABLE kb_item_units (unit_id INTEGER PRIMARY KEY, unit_name TEXT, unit_short_name TEXT, unit_full_name_editable INTEGER, unit_deletable INTEGER);
    CREATE TABLE kb_item_units_mapping (unit_mapping_id INTEGER PRIMARY KEY, base_unit_id INTEGER, secondary_unit_id INTEGER, conversion_rate REAL);
    CREATE TABLE kb_item_categories (item_category_id INTEGER PRIMARY KEY, item_category_name TEXT);
    CREATE TABLE kb_items (item_id INTEGER PRIMARY KEY, item_name TEXT, item_sale_unit_price REAL, item_purchase_unit_price REAL, item_stock_quantity REAL, item_min_stock_quantity REAL, item_type INTEGER, category_id INTEGER, item_code TEXT, base_unit_id INTEGER, secondary_unit_id INTEGER, unit_mapping_id INTEGER, item_hsn_sac_code TEXT, item_tax_id INTEGER, item_tax_type INTEGER, item_is_active INTEGER);
    CREATE TABLE kb_party_groups (party_group_id INTEGER PRIMARY KEY, party_group_name TEXT);
    CREATE TABLE kb_names (name_id INTEGER PRIMARY KEY, full_name TEXT, phone_number TEXT, amount REAL, address TEXT, name_type INTEGER, name_group_id INTEGER, name_expense_type TEXT, credit_limit INTEGER, credit_limit_enabled INTEGER);
    CREATE TABLE kb_address (address_id INTEGER PRIMARY KEY, name_id INTEGER, address_type INTEGER, address TEXT);
    CREATE TABLE kb_paymentTypes (paymentType_id INTEGER PRIMARY KEY, paymentType_type TEXT, paymentType_name TEXT, paymentType_opening_balance REAL);
    CREATE TABLE kb_payment_terms (payment_term_id INTEGER PRIMARY KEY, term_name TEXT, term_days INTEGER, is_default INTEGER);
    CREATE TABLE kb_custom_fields (custom_field_id INTEGER PRIMARY KEY, custom_field_display_name TEXT, custom_field_type INTEGER, custom_field_visibility INTEGER);
    CREATE TABLE kb_extra_charges (extra_charges_id INTEGER PRIMARY KEY, extra_charges_name TEXT);
    CREATE TABLE kb_transactions (txn_id INTEGER PRIMARY KEY, txn_name_id INTEGER, txn_cash_amount REAL, txn_balance_amount REAL, txn_type INTEGER, txn_date TEXT, txn_discount_percent REAL, txn_discount_amount REAL, txn_round_off_amount REAL, txn_payment_type_id INTEGER, txn_ref_number_char TEXT, txn_time INTEGER, txn_custom_field TEXT);
    CREATE TABLE kb_lineitems (lineitem_id INTEGER PRIMARY KEY, lineitem_txn_id INTEGER, item_id INTEGER, quantity REAL, priceperunit REAL, total_amount REAL, lineitem_discount_amount REAL, lineitem_unit_id INTEGER, lineitem_free_quantity REAL);
    CREATE TABLE kb_item_adjustments (item_adj_id INTEGER PRIMARY KEY, item_adj_item_id INTEGER, item_adj_type INTEGER, item_adj_quantity REAL, item_adj_date TEXT, item_adj_atprice REAL, item_adj_unit_id INTEGER);
    CREATE TABLE kb_party_item_rate (party_item_rate_id INTEGER PRIMARY KEY, party_item_rate_item_id INTEGER, party_item_rate_party_id INTEGER, party_item_rate_sale_price REAL, party_item_rate_purchase_price REAL);
    CREATE TABLE kb_settings (setting_id INTEGER PRIMARY KEY, setting_key TEXT, setting_value TEXT);
    CREATE TABLE recycle_bin (id INTEGER PRIMARY KEY, txn_data_json TEXT);
    CREATE TABLE kb_fts_vtable_content (docid INTEGER PRIMARY KEY, c0 TEXT);
    CREATE TABLE kb_images (image_id INTEGER PRIMARY KEY, image_bitmap BLOB);

    INSERT INTO kb_firms VALUES (1, 1, 'Test Mart', '0000000000', 'TM', 8, NULL, 'Test State');
    INSERT INTO kb_item_units VALUES (1, 'KILOGRAMS', 'Kg', 0, 0), (2, 'GRAMMES', 'Gm', 0, 0);
    INSERT INTO kb_item_units_mapping VALUES (1, 1, 2, 1000);
    INSERT INTO kb_item_categories VALUES (1, 'General');
    INSERT INTO kb_items VALUES
      (1, 'Apple Box', 50, 40, 105, 5, 1, 1, 'A1', 1, NULL, NULL, '0808', NULL, 1, 1),
      (2, 'Banana Crate', 150, 120, 48.5, 0, 1, NULL, NULL, 1, NULL, NULL, NULL, NULL, 1, 1);
    INSERT INTO kb_party_groups VALUES (1, 'General');
    INSERT INTO kb_names VALUES
      (1, 'Made Up Customer', '0300000000', 1325, 'Street 1', 1, 1, NULL, NULL, 0),
      (2, 'Made Up Supplier', NULL, -300, NULL, 1, 1, NULL, NULL, 0),
      (3, 'Rent', NULL, 0, NULL, 2, 1, '2', NULL, 0);
    INSERT INTO kb_address VALUES (1, 1, 1, 'Street 2');
    INSERT INTO kb_paymentTypes VALUES (1, 'CASH', 'Cash', 0);
    INSERT INTO kb_payment_terms VALUES (1, 'Due on Receipt', 0, 1);
    INSERT INTO kb_custom_fields VALUES (1, 'Vehicle No', 1, 0);
    INSERT INTO kb_extra_charges VALUES (1, 'Shipping');
    INSERT INTO kb_transactions VALUES
      (1, 1, 100, 200, 1, '2026-01-02 00:00:00', 0, 0, 0, 1, '1', 36000, '{"x":[]}'),
      (2, 1, 0, 175, 1, '2026-01-03 00:00:00', 6.666, 0, 0, 1, '2', 36000, NULL),
      (3, 2, 0, 400, 2, '2026-01-01 00:00:00', 0, 0, 0, 1, NULL, 36000, NULL),
      (4, 1, 50, 0, 3, '2026-01-04 00:00:00', 0, 0, 0, 1, NULL, 36000, NULL),
      (5, 2, 100, 0, 4, '2026-01-04 00:00:00', 0, 0, 0, 1, NULL, 36000, NULL),
      (6, 1, 0, 1000, 5, '2026-01-01 00:00:00', 0, 0, 0, 1, NULL, 0, NULL);
    INSERT INTO kb_lineitems VALUES
      (1, 1, 1, 3, 50, 150, 0, 1, 0),
      (2, 1, 2, 1, 150, 150, 0, 1, 0),
      (3, 2, 1, 1, 50, 50, 0, 1, 1),
      (4, 2, 2, 0.5, 250, 125, 0, 1, 0),
      (5, 3, 1, 10, 40, 400, 0, 1, 0);
    INSERT INTO kb_item_adjustments VALUES
      (1, 1, 10, 100, '2026-01-01 00:00:00', 40, 1),
      (2, 2, 10, 50, '2026-01-01 00:00:00', 120, 1);
    INSERT INTO kb_party_item_rate VALUES (1, 1, 1, 45, NULL);
    INSERT INTO kb_settings VALUES (1, 'SOME.KEY', '1'), (2, 'OTHER.KEY', 'abc');
    INSERT INTO recycle_bin VALUES (1, '{}');
    INSERT INTO kb_fts_vtable_content VALUES (1, 'apple');
    INSERT INTO kb_images VALUES (1, x'89504E470D0A1A0A00');
  `);
  if (opts.withUnknownType) {
    db.exec(`INSERT INTO kb_transactions VALUES (7, 1, 10, 0, 99, '2026-01-05 00:00:00', 0, 0, 0, 1, NULL, 0, NULL);`);
  }
  db.close();
}

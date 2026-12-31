import { useEffect, useRef, useState } from 'react';
import type { PartyOption, PaymentDetail, UnpaidBill } from '../../../shared/api-types';
import { formatAmount, formatDate, isoDate, secondsNow } from '../../../shared/format';
import { api, newId } from '../api';
import { Balance, FormActions, Money, PageHeader, ShortcutBar } from '../components/common';
import { DateField, MoneyField, TimeField } from '../components/fields';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { FORM_KEYS, keyLabel } from '../../../shared/shortcuts';
import { useUi } from '../ui';
import { canReceipt, useReceipts, type ReceiptAction } from '../printing';
import { CAN } from '../platform';
import { Kbd } from '../shortcut-labels';
import { useAuth } from '../auth';

interface Form {
  id: string;
  version?: number;
  refNumber: string | null;
  deleted: boolean;
  party: PartyOption | null;
  partyText: string;
  amountPaise: number;
  paymentTypeId: string | null;
  /** Cheque number when paid by cheque */
  reference: string;
  txnDate: string;
  txnTime: number;
  description: string;
  linkOn: boolean;
  /** billId -> amount set against it. */
  links: Record<string, number>;
  linksTouched: boolean;
  /** Amount of this payment already in the party balance (when editing). */
  savedAmount: number;
  savedPartyId: string | null;
}

/** Spreads an amount over bills, oldest first. */
function autoLinks(bills: UnpaidBill[], amount: number): Record<string, number> {
  const out: Record<string, number> = {};
  let left = amount;
  for (const b of bills) {
    if (left <= 0) break;
    const take = Math.min(left, b.duePaise);
    out[b.id] = take;
    left -= take;
  }
  return out;
}

/**
 * Money received from a party, or paid to one: one screen with a choice at the top, so it is
 * always clear which of the two is being saved. A saved payment keeps its kind.
 */
export function PaymentForm({ kind: startKind, id, partyId }: { kind: 'in' | 'out'; id?: string; partyId?: string }) {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [kind, setKind] = useState(startKind);
  const title = kind === 'in' ? 'Money received' : 'Money paid';
  const billWord = kind === 'in' ? 'sale bills' : 'purchase bills';
  const blank = (): Form => ({
    id: newId(),
    refNumber: null,
    deleted: false,
    party: null,
    partyText: '',
    amountPaise: 0,
    paymentTypeId: ui.settings!.defaultPaymentTypeId,
    reference: '',
    txnDate: isoDate(),
    txnTime: secondsNow(),
    description: '',
    linkOn: true,
    links: {},
    linksTouched: false,
    savedAmount: 0,
    savedPartyId: null,
  });
  const [f, setF] = useState<Form>(blank);
  const [bills, setBills] = useState<UnpaidBill[]>([]);
  const [loading, setLoading] = useState(!!id);
  const [dirty, setDirty] = useState(false);
  const savingRef = useRef(false);
  const partyRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => {
    ui.setLeaveGuard(() => dirtyRef.current);
    return () => ui.setLeaveGuard(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<Form> | ((f: Form) => Partial<Form>)) => {
    setDirty(true);
    setF((cur) => ({ ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) }));
  };

  const loadBills = async (pid: string, paymentId?: string, of = kind) => {
    const list = await api.unpaidBills(pid, of, paymentId);
    setBills(list);
    return list;
  };

  useEffect(() => {
    (async () => {
      if (id) {
        const p = (await ui.run(api.payment(id))) as PaymentDetail | null | undefined;
        if (!p) return setLoading(false);
        const party = p.partyId ? await api.partyOption(p.partyId) : null;
        if (p.partyId) await loadBills(p.partyId, p.id);
        const links: Record<string, number> = {};
        for (const l of p.links) links[l.billId] = l.amountPaise;
        setF({
          id: p.id,
          version: p.version,
          refNumber: p.refNumber,
          deleted: p.deleted,
          party,
          partyText: party?.name ?? p.partyName,
          amountPaise: p.amountPaise,
          paymentTypeId: p.paymentTypeId,
          reference: p.reference ?? '',
          txnDate: p.txnDate,
          txnTime: p.txnTimeSeconds ?? 0,
          description: p.description ?? '',
          linkOn: p.links.length > 0,
          links,
          linksTouched: true,
          savedAmount: p.deleted ? 0 : p.amountPaise,
          savedPartyId: p.partyId,
        });
        setLoading(false);
        requestAnimationFrame(() => amountRef.current?.focus());
      } else if (partyId) {
        const party = await api.partyOption(partyId);
        if (party) {
          await loadBills(party.id);
          setF((cur) => ({ ...cur, party, partyText: party.name }));
          requestAnimationFrame(() => amountRef.current?.focus());
        }
      } else {
        partyRef.current?.focus();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, partyId]);

  const links = f.linkOn ? (f.linksTouched ? f.links : autoLinks(bills, f.amountPaise)) : {};
  const linked = Object.values(links).reduce((a, b) => a + b, 0);
  const sign = kind === 'in' ? -1 : 1;
  // Balance before this payment (an edited payment is taken out first).
  const before = f.party ? f.party.balancePaise - (f.savedPartyId === f.party.id ? sign * f.savedAmount : 0) : 0;
  const after = before + sign * f.amountPaise;

  const pickParty = async (p: PartyOption) => {
    await loadBills(p.id, f.version !== undefined ? f.id : undefined);
    update({ party: p, partyText: p.name, links: {}, linksTouched: false });
    requestAnimationFrame(() => amountRef.current?.focus());
  };

  const chooseKind = async (k: 'in' | 'out') => {
    if (k === kind || f.version !== undefined) return;
    setKind(k);
    setBills([]);
    setF((cur) => ({ ...cur, links: {}, linksTouched: false }));
    if (f.party) await loadBills(f.party.id, undefined, k);
    requestAnimationFrame(() => (f.party ? amountRef : partyRef).current?.focus());
  };

  const setLink = (billId: string, amount: number) =>
    update({ links: { ...links, [billId]: amount }, linksTouched: true });

  const receipts = useReceipts();
  const isNew = f.version === undefined;
  const receiptAction = (action: ReceiptAction) => {
    if (loading || !canReceipt(action)) return;
    if (!isNew && (!dirty || f.deleted)) {
      receipts.run(action, { kind: 'payment', id: f.id });
      return;
    }
    save(false, action);
  };

  const save = async (andNew: boolean, then?: ReceiptAction) => {
    if (savingRef.current || f.deleted || loading) return;
    if (!f.party) {
      ui.toast('Pick a party.', 'error');
      partyRef.current?.focus();
      return;
    }
    if (f.amountPaise <= 0) {
      ui.toast('Enter the amount.', 'error');
      amountRef.current?.focus();
      return;
    }
    if (linked > f.amountPaise) {
      ui.toast('Linked amounts are more than the payment.', 'error');
      return;
    }
    savingRef.current = true;
    const r = await ui.run(
      api.savePayment({
        id: f.id,
        version: f.version,
        kind,
        partyId: f.party.id,
        amountPaise: f.amountPaise,
        paymentTypeId: f.paymentTypeId,
        reference: f.reference,
        txnDate: f.txnDate,
        txnTimeSeconds: f.txnTime,
        description: f.description,
        links: Object.entries(links)
          .filter(([, a]) => a > 0)
          .map(([billId, amountPaise]) => ({ billId, amountPaise })),
      }),
    );
    if (!r) {
      savingRef.current = false;
      return;
    }
    if (!r.duplicate) {
      ui.toast(`${title} ${r.refNumber ?? ''} saved — ${formatAmount(f.amountPaise)}`);
      if (then) receipts.run(then, { kind: 'payment', id: r.id });
      else if (isNew) receipts.afterSave({ kind: 'payment', id: r.id }, { name: 'payment', kind, id: r.id }, !andNew);
    }
    setDirty(false);
    dirtyRef.current = false;
    if (andNew && f.version === undefined) {
      setF(blank());
      setBills([]);
      savingRef.current = false;
      requestAnimationFrame(() => partyRef.current?.focus());
    } else if (andNew) {
      ui.replace({ name: 'payment', kind });
    } else {
      ui.back();
    }
  };

  const remove = async () => {
    if (f.version === undefined || f.deleted) return;
    const ok = await ui.confirm(`Delete ${title.toLowerCase()} ${f.refNumber ?? ''}?`, {
      danger: true,
      yes: 'Delete',
      body: <p>It moves to Deleted and can be restored. Bills it paid go back to unpaid or part paid.</p>,
    });
    if (!ok) return;
    if ((await ui.run(api.deletePayment(f.id).then(() => true))) !== true) return;
    ui.toast('Payment deleted');
    setDirty(false);
    dirtyRef.current = false;
    ui.back();
  };

  const restore = async () => {
    if (!f.deleted) return;
    if ((await ui.run(api.restorePayment(f.id).then(() => true))) === true) {
      ui.toast('Payment restored');
      ui.replace({ name: 'payment', kind, id: f.id });
    }
  };

  useKeys({
    [FORM_KEYS.save]: () => save(false),
    [FORM_KEYS.saveAndNew]: () => save(true),
    [FORM_KEYS.print]: () => receiptAction('print'),
    [FORM_KEYS.pdf]: () => receiptAction('pdf'),
    [FORM_KEYS.share]: () => receiptAction('share'),
    [FORM_KEYS.delete]: () => remove(),
    'ctrl+r': () => restore(),
    'alt+l': () => update({ linkOn: !f.linkOn }),
    // the two shortcuts of this screen switch between them while a new one is open
    ...(isNew ? { 'alt+p': () => void chooseKind('in'), ...(isOwner ? { 'alt+o': () => void chooseKind('out') } : {}) } : {}),
  });

  if (loading) return <div className="loading">Loading…</div>;

  return (
    <div className="screen payment-screen">
      <PageHeader title={f.version === undefined ? 'Payments' : `${title} ${f.refNumber ?? ''}`} sub={f.deleted && <span className="tag tag-deleted">Deleted</span>}>
        {!isNew && CAN.pdfShare && (
          <>
            <button type="button" className="btn" onClick={() => receiptAction('share')} title="Saves a PDF and opens its folder">
              Share <Kbd>Alt+W</Kbd>
            </button>
            <button type="button" className="btn" onClick={() => receiptAction('pdf')}>
              PDF <Kbd>Alt+F</Kbd>
            </button>
          </>
        )}
        {f.deleted ? (
          <>
            {CAN.print && (
              <button type="button" className="btn" onClick={() => receiptAction('print')}>
                Print <Kbd>Ctrl+P</Kbd>
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={restore}>
              Restore <Kbd>Ctrl+R</Kbd>
            </button>
          </>
        ) : (
          f.version !== undefined && isOwner && (
            <button type="button" className="btn btn-danger-outline" onClick={remove}>
              Delete <Kbd>Alt+Del</Kbd>
            </button>
          )
        )}
      </PageHeader>

      {isNew && (
        <div className="pay-kind" role="radiogroup" aria-label="Money received or paid">
          <button type="button" role="radio" aria-checked={kind === 'in'} className={`pay-in ${kind === 'in' ? 'on' : ''}`} onClick={() => chooseKind('in')}>
            <b>Money received</b>
            <span>A party gave money to the shop</span>
          </button>
          {isOwner && (
            <button type="button" role="radio" aria-checked={kind === 'out'} className={`pay-out ${kind === 'out' ? 'on' : ''}`} onClick={() => chooseKind('out')}>
              <b>Money paid</b>
              <span>The shop gave money to a party</span>
            </button>
          )}
        </div>
      )}

      <fieldset className="payment-body" disabled={f.deleted}>
        <section className="card payment-main">
          <label className="field party-field">
            <span>{kind === 'in' ? 'Received from (party name or phone)' : 'Paid to (party name or phone)'}</span>
            <SearchSelect<PartyOption>
              ref={partyRef}
              value={f.partyText}
              onChange={(t) => update({ partyText: t, party: null })}
              search={(t) => api.searchParties(t)}
              onPick={pickParty}
              optionKey={(p) => p.id}
              placeholder="Type a party name or phone"
              renderOption={(p) => (
                <div className="opt">
                  <span>
                    <b>{p.name}</b> {p.phone && <small>{p.phone}</small>}
                  </span>
                  <Balance paise={p.balancePaise} />
                </div>
              )}
            />
          </label>
          <div className="pay-grid">
            <label className="field">
              <span>Amount {kind === 'in' ? 'received' : 'paid'}</span>
              <MoneyField
                ref={amountRef}
                className="big-input"
                value={f.amountPaise}
                blankZero
                onValue={(v) => update({ amountPaise: v })}
              />
            </label>
            <label className="field">
              <span>Payment type</span>
              <select value={f.paymentTypeId ?? ''} onChange={(e) => update({ paymentTypeId: e.target.value || null })}>
                {ui.lookups!.paymentTypes.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {ui.lookups!.paymentTypes.find((p) => p.id === f.paymentTypeId)?.kind === 'cheque' && (
              <label className="field">
                <span>Cheque no.</span>
                <input value={f.reference} onChange={(e) => update({ reference: e.target.value })} />
              </label>
            )}
            <label className="field">
              <span>Date</span>
              <DateField value={f.txnDate} onValue={(d) => update({ txnDate: d })} />
            </label>
            <label className="field small">
              <span>Time</span>
              <TimeField value={f.txnTime} onValue={(s) => update({ txnTime: s })} />
            </label>
          </div>
          <label className="field">
            <span>Note</span>
            <input value={f.description} onChange={(e) => update({ description: e.target.value })} />
          </label>
        </section>

        <section className="card balance-card">
          <div className="t-row">
            <span>Balance before</span>
            {f.party ? <Balance paise={before} /> : <span className="muted">—</span>}
          </div>
          <div className="t-row">
            <span>This payment</span>
            <Money paise={f.amountPaise} />
          </div>
          <div className="t-row total-row">
            <span>Balance after</span>
            {f.party ? <Balance paise={after} /> : <span className="muted">—</span>}
          </div>
        </section>

        <section className="card links-card">
          <div className="links-head">
            <label className="check">
              <input type="checkbox" checked={f.linkOn} onChange={(e) => update({ linkOn: e.target.checked })} /> Set against unpaid{' '}
              {billWord} <Kbd>Alt+L</Kbd>
            </label>
            {f.linkOn && (
              <span className="muted">
                {f.linksTouched ? (
                  <button type="button" className="btn btn-link" onClick={() => update({ linksTouched: false })}>
                    Oldest first again
                  </button>
                ) : (
                  'Oldest first'
                )}{' '}
                · linked <Money paise={linked} /> · not linked (advance) <Money paise={Math.max(0, f.amountPaise - linked)} />
              </span>
            )}
          </div>
          {f.linkOn &&
            (bills.length === 0 ? (
              <div className="empty">{f.party ? `No unpaid ${billWord} for this party.` : 'Pick a party to see unpaid bills.'}</div>
            ) : (
              <div className="table-wrap short">
                <table className="list">
                  <thead>
                    <tr>
                      <th>Bill</th>
                      <th>Date</th>
                      <th className="c-num">Total</th>
                      <th className="c-num">Due</th>
                      <th className="c-num">Set against it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bills.map((b) => (
                      <tr key={b.id}>
                        <td>{b.refNumber}</td>
                        <td>{formatDate(b.txnDate)}</td>
                        <td className="c-num">{formatAmount(b.totalPaise)}</td>
                        <td className="c-num">{formatAmount(b.duePaise)}</td>
                        <td className="c-num">
                          <MoneyField value={links[b.id] ?? 0} blankZero onValue={(v) => setLink(b.id, Math.min(v, b.duePaise))} aria-label={`Amount for bill ${b.refNumber}`} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
        </section>
      </fieldset>

      {!f.deleted && (
        <FormActions>
          {CAN.print && (
            <button type="button" className="btn" onClick={() => receiptAction('print')}>
              {isNew || dirty ? 'Save and print' : 'Print'} <Kbd>Ctrl+P</Kbd>
            </button>
          )}
          <button type="button" className="btn" onClick={() => save(true)}>
            Save and new <Kbd>{keyLabel(FORM_KEYS.saveAndNew)}</Kbd>
          </button>
          <button type="button" className="btn btn-primary" onClick={() => save(false)}>
            Save <Kbd>Ctrl+S</Kbd>
          </button>
        </FormActions>
      )}

      <ShortcutBar
        items={[
          { keys: 'Enter', label: 'pick party' },
          { keys: 'Tab', label: 'next field' },
          { keys: 'Alt+L', label: 'link to bills on/off' },
          { keys: 'Ctrl+S', label: 'save' },
          { keys: keyLabel(FORM_KEYS.saveAndNew), label: 'save and new' },
          { keys: 'Ctrl+P', label: isNew ? 'save and print' : 'print' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

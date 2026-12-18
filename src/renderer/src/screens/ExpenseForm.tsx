import { useEffect, useRef, useState } from 'react';
import { formatAmount, isoDate, secondsNow } from '../../../shared/format';
import { FORM_KEYS, keyLabel } from '../../../shared/shortcuts';
import { api, newId } from '../api';
import { PageHeader, ShortcutBar } from '../components/common';
import { DateField, MoneyField, TimeField } from '../components/fields';
import { useKeys } from '../keys';
import { useUi } from '../ui';
import { Kbd } from '../shortcut-labels';

interface Form {
  id: string;
  version?: number;
  deleted: boolean;
  categoryId: string;
  amountPaise: number;
  paymentTypeId: string | null;
  txnDate: string;
  txnTime: number;
  description: string;
}

/** An expense: money out of the shop for rent, wages, bills ... (no party, no stock). */
export function ExpenseForm({ id }: { id?: string }) {
  const ui = useUi();
  const blank = (): Form => ({
    id: newId(),
    deleted: false,
    categoryId: '',
    amountPaise: 0,
    paymentTypeId: ui.settings!.defaultPaymentTypeId,
    txnDate: isoDate(),
    txnTime: secondsNow(),
    description: '',
  });
  const [f, setF] = useState<Form>(blank);
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  const [newCat, setNewCat] = useState('');
  const [loading, setLoading] = useState(!!id);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const saving = useRef(false);
  const catRef = useRef<HTMLSelectElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ui.setLeaveGuard(() => dirtyRef.current);
    return () => ui.setLeaveGuard(null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    (async () => {
      setCats(await api.expenseCategories());
      if (id) {
        const e = await api.expense(id);
        if (e) {
          setF({
            id: e.id, version: e.version, deleted: e.deleted, categoryId: e.categoryId ?? '', amountPaise: e.amountPaise,
            paymentTypeId: e.paymentTypeId, txnDate: e.txnDate, txnTime: e.txnTimeSeconds ?? 0, description: e.description ?? '',
          });
        }
        setLoading(false);
      }
      requestAnimationFrame(() => catRef.current?.focus());
    })();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<Form>) => {
    setDirty(true);
    setF((cur) => ({ ...cur, ...patch }));
  };

  const addCategory = async () => {
    const r = await ui.run(api.addExpenseCategory(newCat));
    if (!r) return;
    setCats(await api.expenseCategories());
    setNewCat('');
    update({ categoryId: r.id });
    requestAnimationFrame(() => amountRef.current?.focus());
  };

  const save = async (andNew: boolean) => {
    if (saving.current || f.deleted || loading) return;
    saving.current = true;
    const r = await ui.run(
      api.saveExpense({
        id: f.id, version: f.version, categoryId: f.categoryId, amountPaise: f.amountPaise, paymentTypeId: f.paymentTypeId,
        txnDate: f.txnDate, txnTimeSeconds: f.txnTime, description: f.description,
      }),
    );
    if (!r) {
      saving.current = false;
      return;
    }
    if (!r.duplicate) ui.toast(`Expense saved — ${formatAmount(f.amountPaise)}`);
    setDirty(false);
    dirtyRef.current = false;
    if (andNew && f.version === undefined) {
      setF(blank());
      saving.current = false;
      requestAnimationFrame(() => catRef.current?.focus());
    } else if (andNew) ui.replace({ name: 'expense' });
    else ui.back();
  };

  const remove = async () => {
    if (f.version === undefined || f.deleted) return;
    if (!(await ui.confirm('Delete this expense?', { danger: true, yes: 'Delete', body: <p>It moves to Deleted entries and can be restored.</p> }))) return;
    if ((await ui.run(api.deleteExpense(f.id).then(() => true))) === true) {
      ui.toast('Expense deleted');
      setDirty(false);
      dirtyRef.current = false;
      ui.back();
    }
  };
  const restore = async () => {
    if (f.deleted && (await ui.run(api.restoreExpense(f.id).then(() => true))) === true) {
      ui.toast('Expense restored');
      ui.replace({ name: 'expense', id: f.id });
    }
  };

  useKeys({
    [FORM_KEYS.save]: () => save(false),
    [FORM_KEYS.saveAndNew]: () => save(true),
    [FORM_KEYS.delete]: () => remove(),
    'ctrl+r': () => restore(),
  });

  if (loading) return <div className="loading">Loading…</div>;
  return (
    <div className="screen form-screen">
      <PageHeader title={f.version === undefined ? 'New expense' : 'Expense'} sub={f.deleted && <span className="tag tag-deleted">Deleted</span>}>
        {f.deleted ? (
          <button type="button" className="btn btn-primary" onClick={restore}>
            Restore <Kbd>Ctrl+R</Kbd>
          </button>
        ) : (
          <>
            {f.version !== undefined && (
              <button type="button" className="btn btn-danger-outline" onClick={remove}>
                Delete <Kbd>Alt+Del</Kbd>
              </button>
            )}
            <button type="button" className="btn" onClick={() => save(true)}>
              Save and new <Kbd>{keyLabel(FORM_KEYS.saveAndNew)}</Kbd>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => save(false)}>
              Save <Kbd>Ctrl+S</Kbd>
            </button>
          </>
        )}
      </PageHeader>
      <fieldset disabled={f.deleted}>
        <section className="card narrow">
          <div className="row">
            <label className="field">
              <span>Expense category</span>
              <select ref={catRef} value={f.categoryId} onChange={(e) => update({ categoryId: e.target.value })}>
                <option value="">Pick a category…</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Or add a category</span>
              <span className="row">
                <input value={newCat} placeholder="e.g. Electricity" onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addCategory())} />
                <button type="button" className="btn btn-small" onClick={addCategory}>Add</button>
              </span>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Amount</span>
              <MoneyField ref={amountRef} className="big-input" value={f.amountPaise} blankZero onValue={(v) => update({ amountPaise: v })} />
            </label>
            <label className="field">
              <span>Paid by</span>
              <select value={f.paymentTypeId ?? ''} onChange={(e) => update({ paymentTypeId: e.target.value || null })}>
                {ui.lookups!.paymentTypes.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Date</span>
              <DateField value={f.txnDate} onValue={(d) => update({ txnDate: d })} />
            </label>
            <label className="field small">
              <span>Time</span>
              <TimeField value={f.txnTime} onValue={(t) => update({ txnTime: t })} />
            </label>
          </div>
          <label className="field">
            <span>Note</span>
            <input value={f.description} onChange={(e) => update({ description: e.target.value })} />
          </label>
        </section>
      </fieldset>
      <ShortcutBar items={[{ keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Ctrl+Enter', label: 'save and new' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}

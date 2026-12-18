import { useEffect, useRef, useState } from 'react';
import type { BusinessProfile } from '../../../shared/api-types';
import { api } from '../api';
import { PageHeader, ShortcutBar } from '../components/common';
import { useKeys } from '../keys';
import { useUi } from '../ui';

export function SettingsScreen() {
  const ui = useUi();
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [logo, setLogo] = useState<string | null | undefined>(undefined); // undefined = unchanged
  const [roundOff, setRoundOff] = useState(ui.settings!.roundOffDefault);
  const [payType, setPayType] = useState(ui.settings!.defaultPaymentTypeId ?? '');
  const [bankName, setBankName] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.businessProfile().then((p) => {
      setProfile(p);
      setName(p.name);
      setPhone(p.phone ?? '');
      setAddress(p.address ?? '');
      nameRef.current?.focus();
    });
  }, []);

  const save = async () => {
    const ok1 = await ui.run(api.saveBusinessProfile({ name, phone, address, logoDataUrl: logo }).then(() => true));
    if (!ok1) return;
    const ok2 = await ui.run(api.saveAppSettings({ roundOffDefault: roundOff, defaultPaymentTypeId: payType || null }).then(() => true));
    if (!ok2) return;
    await ui.reloadLookups();
    setProfile(await api.businessProfile());
    setLogo(undefined);
    ui.toast('Settings saved');
  };

  const addBank = async () => {
    const r = await ui.run(api.addBankAccount(bankName));
    if (r) {
      setBankName('');
      await ui.reloadLookups();
      ui.toast('Bank account added');
    }
  };

  useKeys({ 'ctrl+s': () => save() });

  const shownLogo = logo === undefined ? profile?.logoDataUrl : logo;
  return (
    <div className="screen form-screen">
      <PageHeader title="Settings">
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <kbd>Ctrl+S</kbd>
        </button>
      </PageHeader>
      <div className="form-grid">
        <section className="card">
          <h2>Business</h2>
          <label className="field">
            <span>Name</span>
            <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Phone</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>
          <label className="field">
            <span>Address</span>
            <textarea rows={3} value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <div className="field">
            <span>Logo</span>
            <div className="logo-row">
              {shownLogo ? <img className="logo-preview" src={shownLogo} alt="Business logo" /> : <span className="muted">No logo</span>}
              <button type="button" className="btn btn-small" onClick={() => fileRef.current?.click()}>
                Choose image
              </button>
              {shownLogo && (
                <button type="button" className="btn btn-small" onClick={() => setLogo(null)}>
                  Remove
                </button>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => setLogo(String(reader.result));
                  reader.readAsDataURL(file);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </section>
        <section className="card">
          <h2>Bills</h2>
          <label className="check">
            <input type="checkbox" checked={roundOff} onChange={(e) => setRoundOff(e.target.checked)} /> Round off new bills to the
            nearest rupee
          </label>
          <label className="field">
            <span>Default payment type</span>
            <select value={payType} onChange={(e) => setPayType(e.target.value)}>
              {ui.lookups!.paymentTypes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <h2>Payment types</h2>
          <ul className="plain">
            {ui.lookups!.paymentTypes.map((p) => (
              <li key={p.id}>
                {p.name} <small className="muted">({p.kind})</small>
              </li>
            ))}
          </ul>
          <div className="row">
            <input value={bankName} placeholder="New bank account name" onChange={(e) => setBankName(e.target.value)} />
            <button type="button" className="btn btn-small" onClick={addBank}>
              Add bank account
            </button>
          </div>
          <h2>About</h2>
          <dl className="about">
            <dt>App</dt>
            <dd>
              {ui.info?.productName} {ui.info?.version}
            </dd>
            <dt>Device id</dt>
            <dd className="mono">{ui.info?.deviceId}</dd>
            <dt>Data file</dt>
            <dd className="mono small">{ui.info?.dbPath}</dd>
          </dl>
        </section>
      </div>
      <ShortcutBar items={[{ keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}

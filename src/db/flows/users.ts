// Optional PIN log-in: users with a role (owner or salesman). While there is no active user,
// nobody logs in and the app works as before (everyone is the owner). PINs are kept only as
// a salted scrypt hash.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DataService } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean } from './common';

export type Role = 'owner' | 'salesman';

export interface UserView {
  id: string;
  name: string;
  role: Role;
  active: boolean;
}

export interface UserInput {
  id: string;
  version?: number;
  name: string;
  role: Role;
  /** New PIN (4 to 6 digits). Needed for a new user; left out or empty keeps the PIN. */
  pin?: string | null;
  active: boolean;
}

export const hashPin = (pin: string, salt: string) => scryptSync(pin, salt, 32).toString('hex');

export function listUsers(db: Db): (UserView & { version: number })[] {
  return (
    db.prepare(`SELECT id, version, name, role, active FROM users WHERE deleted_at IS NULL ORDER BY role, name COLLATE NOCASE`).all() as {
      id: string;
      version: number;
      name: string;
      role: Role;
      active: number;
    }[]
  ).map((u) => ({ ...u, active: u.active === 1 }));
}

/** True when at least one active user exists: then the app asks for a PIN. */
export function loginRequired(db: Db): boolean {
  return !!db.prepare(`SELECT 1 FROM users WHERE deleted_at IS NULL AND active = 1 LIMIT 1`).get();
}

export function saveUser(db: Db, ds: DataService, input: UserInput): { id: string } {
  return ds.transaction(() => {
    const name = clean(input.name);
    if (!name) throw new FlowError('Enter the name.');
    if (input.role !== 'owner' && input.role !== 'salesman') throw new FlowError('Pick owner or salesman.');
    const pin = (input.pin ?? '').trim();
    if (pin && !/^\d{4,6}$/.test(pin)) throw new FlowError('The PIN is 4 to 6 digits.');
    const clash = db.prepare(`SELECT 1 FROM users WHERE lower(name) = lower(?) AND deleted_at IS NULL AND id <> ?`).get(name, input.id);
    if (clash) throw new FlowError(`There is already a user called ${name}.`);
    const existing = ds.get('users', input.id);
    const pinFields = pin ? (() => {
      const salt = randomBytes(16).toString('hex');
      return { pin_salt: salt, pin_hash: hashPin(pin, salt) };
    })() : {};
    if (existing) {
      checkVersion(existing, input.version, 'user');
      ds.update('users', existing.id, { name, role: input.role, active: input.active ? 1 : 0, ...pinFields });
    } else {
      if (!pin) throw new FlowError('Give the new user a PIN (4 to 6 digits).');
      ds.insert('users', { id: input.id, name, role: input.role, active: input.active ? 1 : 0, ...pinFields });
    }
    // There must always be an active owner once anyone logs in (else nobody could manage users).
    const users = listUsers(db).filter((u) => u.active);
    if (users.length > 0 && !users.some((u) => u.role === 'owner')) throw new FlowError('Keep at least one active owner.');
    return { id: input.id };
  });
}

/** The user when the PIN is right; null otherwise. */
export function checkPin(db: Db, userId: string, pin: string): UserView | null {
  const u = db.prepare(`SELECT * FROM users WHERE id = ? AND deleted_at IS NULL AND active = 1`).get(userId) as
    | { id: string; name: string; role: Role; pin_salt: string; pin_hash: string }
    | undefined;
  if (!u || typeof pin !== 'string' || !/^\d{4,6}$/.test(pin)) return null;
  const want = Buffer.from(u.pin_hash, 'hex');
  const got = Buffer.from(hashPin(pin, u.pin_salt), 'hex');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { id: u.id, name: u.name, role: u.role, active: true };
}

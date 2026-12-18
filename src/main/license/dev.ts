// Running from source only. A packaged build ignores these variables.
import { normalizeMachineCode } from './codec';

/** ARSALSOFT_DEV_UNLOCK=1 skips the lock, but only when not packaged. */
export function devUnlockAllowed(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return !isPackaged && env.ARSALSOFT_DEV_UNLOCK === '1';
}

/** ARSALSOFT_DEV_MACHINE_CODE shows a made-up machine code (screenshots, tests), only when not packaged. */
export function devMachineCode(isPackaged: boolean, env: NodeJS.ProcessEnv): string | null {
  if (isPackaged) return null;
  return normalizeMachineCode(env.ARSALSOFT_DEV_MACHINE_CODE);
}

/** ARSALSOFT_DEV_NO_REVOCATION=1 skips the online revocation check (tests, screenshots), only when not packaged. */
export function devSkipRevocation(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return !isPackaged && env.ARSALSOFT_DEV_NO_REVOCATION === '1';
}

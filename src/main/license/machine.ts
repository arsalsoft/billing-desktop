// This computer's machine code: SHA-256 of a few hardware ids, first 16 hex characters,
// shown as 7F3A-91C2-0B5E-44D8. Windows: registry MachineGuid + system disk serial +
// board serial + CPU id (PowerShell Get-CimInstance). A part that cannot be read is
// left out; reading never throws.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';

export interface MachineParts {
  /** The anchor: Windows MachineGuid (macOS IOPlatformUUID, Linux machine-id when developing). */
  machineGuid: string | null;
  diskSerial: string | null;
  boardSerial: string | null;
  cpuId: string | null;
}

const EMPTY: MachineParts = { machineGuid: null, diskSerial: null, boardSerial: null, cpuId: null };

/** Values boards and disks report when they have no real id. */
const JUNK = /^(|0+|none|n\/a|default string|to be filled by o\.?e\.?m\.?|system serial number|not applicable|not specified|serial|123456789|ffffffff+)$/i;

export function cleanPart(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).replace(/\s+/g, ' ').trim().toUpperCase();
  return JUNK.test(v) ? null : v;
}

/** Hash of the parts that could be read; falls back to the host name if none could. */
export function machineCodeFrom(parts: MachineParts): { code: string; weak: boolean } {
  const fields: [string, string | null][] = [
    ['guid', parts.machineGuid],
    ['disk', parts.diskSerial],
    ['board', parts.boardSerial],
    ['cpu', parts.cpuId],
  ];
  const known = fields.filter(([, v]) => v);
  const weak = known.length === 0;
  const text = weak
    ? `arsalsoft-machine-v1\nhost=${hostname().toUpperCase()}\nplatform=${process.platform}`
    : `arsalsoft-machine-v1\n${known.map(([k, v]) => `${k}=${v}`).join('\n')}`;
  const hex = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16).toUpperCase();
  return { code: hex.match(/.{4}/g)!.join('-'), weak };
}

/**
 * Keeps the code stable: if this computer's anchor id is the one remembered, use the
 * remembered parts (a disk or board id that is slow or missing today changes nothing).
 * A copied data folder on another computer has a different anchor, so it gets its own code.
 */
export function stableParts(current: MachineParts, remembered: MachineParts | null): { parts: MachineParts; remember: MachineParts } {
  if (remembered && current.machineGuid && remembered.machineGuid === current.machineGuid) {
    return { parts: remembered, remember: remembered };
  }
  return { parts: current, remember: current };
}

/** `reg query ... /v MachineGuid` output -> the GUID. */
export function parseRegMachineGuid(stdout: string): string | null {
  const m = /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{20,})/.exec(stdout);
  return m ? cleanPart(m[1]) : null;
}

/** JSON printed by the PowerShell script below -> parts. */
export function parsePowerShellIds(stdout: string): Pick<MachineParts, 'diskSerial' | 'boardSerial' | 'cpuId'> {
  try {
    const o = JSON.parse(stdout.trim() || '{}') as Record<string, unknown>;
    return { diskSerial: cleanPart(o.disk), boardSerial: cleanPart(o.board), cpuId: cleanPart(o.cpu) };
  } catch {
    return { diskSerial: null, boardSerial: null, cpuId: null };
  }
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
    } catch {
      resolve('');
    }
  });
}

const POWERSHELL_IDS = `
$ErrorActionPreference = 'SilentlyContinue'
$disk = $null; $board = $null; $cpu = $null
try {
  $n = (Get-Partition -DriveLetter $env:SystemDrive.Substring(0,1)).DiskNumber
  $disk = (Get-CimInstance Win32_DiskDrive | Where-Object { $_.Index -eq $n } | Select-Object -First 1).SerialNumber
} catch {}
try { $board = (Get-CimInstance Win32_BaseBoard | Select-Object -First 1).SerialNumber } catch {}
try { $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).ProcessorId } catch {}
[pscustomobject]@{ disk = $disk; board = $board; cpu = $cpu } | ConvertTo-Json -Compress
`;

/** Reads this computer's ids. Never throws; unreadable parts are null. */
export async function readMachineParts(): Promise<MachineParts> {
  try {
    if (process.platform === 'win32') {
      let guid = parseRegMachineGuid(await run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], 5000));
      if (!guid) guid = parseRegMachineGuid(await run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], 5000));
      const ids = parsePowerShellIds(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_IDS], 20000));
      return { machineGuid: guid, ...ids };
    }
    if (process.platform === 'darwin') {
      const out = await run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], 5000);
      return { ...EMPTY, machineGuid: cleanPart(/"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out)?.[1]) };
    }
    let id: string | null = null;
    try {
      id = cleanPart(readFileSync('/etc/machine-id', 'utf8'));
    } catch {
      id = null;
    }
    return { ...EMPTY, machineGuid: id };
  } catch {
    return { ...EMPTY };
  }
}

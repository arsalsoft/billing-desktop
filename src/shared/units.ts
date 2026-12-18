// Units on bill lines: an item counts stock in its own (base) unit; a line may be in another
// unit when a conversion exists (1 base unit = rate of the other unit, e.g. 1 Kg = 1000 Gm).
import type { UnitConversionOption, UnitOption } from './api-types';

/** How many of a unit make one of the item's own unit (1 for the own unit; null = cannot convert). */
export function unitRate(baseUnitId: string | null, unitId: string | null, conversions: UnitConversionOption[]): number | null {
  if (!unitId || !baseUnitId || unitId === baseUnitId) return 1;
  return conversions.find((c) => c.baseUnitId === baseUnitId && c.secondaryUnitId === unitId)?.rate ?? null;
}

/** The units a line can be in: the item's own, then those it converts to. */
export function unitChoices(baseUnitId: string | null, units: UnitOption[], conversions: UnitConversionOption[]): UnitOption[] {
  if (!baseUnitId) return [];
  const own = units.find((u) => u.id === baseUnitId);
  const others = conversions
    .filter((c) => c.baseUnitId === baseUnitId)
    .map((c) => units.find((u) => u.id === c.secondaryUnitId))
    .filter((u): u is UnitOption => !!u && u.id !== baseUnitId);
  return own ? [own, ...others.filter((u, i) => others.findIndex((x) => x.id === u.id) === i)] : [];
}

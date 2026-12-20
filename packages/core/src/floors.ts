export const FLOOR_NAMES = [
  "Garage",
  "Coworking",
  "Studio",
  "Loft",
  "Corner office",
  "Penthouse",
] as const;

export function floorName(stage: 1 | 2 | 3 | 4 | 5 | 6): string {
  return FLOOR_NAMES[stage - 1] as (typeof FLOOR_NAMES)[number];
}

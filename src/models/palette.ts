/* ---------------------------------------------------------------------------
   Default finishes for parametric furniture and the room shell.
--------------------------------------------------------------------------- */

export const PALETTE = {
  /** warm near-black: fittings and edit guides */
  ink: '#2E2A26',
  /** warm cream: walls, linens, door panels */
  cream: '#FFF3DC',
  /** light warm wood: floor, table tops */
  wood: '#BC946C',
  /** darker wood: legs, frames, shelf backs */
  woodDark: '#835F44',
  /** clay upholstery: sofas and stools */
  coral: '#AD7B65',
  /** light woven fabric: cushions and rugs */
  pink: '#C1A695',
  /** brass-toned lampshades and chair pads */
  yellow: '#BFA568',
  /** leaf green: plants */
  green: '#637852',
  /** terracotta: plant pots */
  terra: '#A95E46',
  /** teal: armchair, bathroom-ish accents */
  teal: '#63837C',
  /** mid blue: bed throw, TV glow */
  blue: '#688399',
  /** light sky blue: window glass, pillows */
  sky: '#A8D8F0',
  /** soft lavender: shadows/AO tint */
  lavender: '#C9A7EB',
} as const

export type PaletteKey = keyof typeof PALETTE

/** Room shell colors. */
export const SHELL = {
  wall: PALETTE.cream,
  floor: '#EAC493',
  doorLeaf: '#C98B5E',
  glass: '#BFE3FF',
} as const

/** Wall paint uses the same six-digit hex format as the native colour picker. */
export const isWallColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

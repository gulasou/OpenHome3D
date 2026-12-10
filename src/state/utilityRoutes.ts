import type { HomeDef } from './home'

export type UtilityRouteKind = 'water' | 'electric'
export const ROUTE_LABEL_LIMIT = 32
/** World X/Z in metres, optionally followed by height above this level's floor. */
export type UtilityRoutePoint = [x: number, z: number, height?: number]
export interface UtilityRoute {
  id: string
  kind: UtilityRouteKind
  levelId: string
  label?: string
  points: UtilityRoutePoint[]
}

/** Anchor annotations on the longest run, including vertical risers. */
export function routeLabelPoint(points: UtilityRoutePoint[]): UtilityRoutePoint {
  let longest = 0, anchor = points[0]
  for (let i = 1; i < points.length; i++) {
    const [x, z, h = 0] = points[i], [px, pz, ph = 0] = points[i - 1]
    const length = Math.hypot(x - px, z - pz, h - ph)
    if (length > longest) {
      longest = length
      anchor = [(x + px) / 2, (z + pz) / 2, (h + ph) / 2]
    }
  }
  return anchor
}

export function sameUtilityRoutePoint(a: UtilityRoutePoint, b: UtilityRoutePoint) {
  return a[0] === b[0] && a[1] === b[1] && (a[2] ?? 0) === (b[2] ?? 0)
}

/** Join a floor run to a wall run at the foot of the wall. */
export function utilityFloorBend(from: UtilityRoutePoint | undefined, to: UtilityRoutePoint): [number, number] | undefined {
  if (!from || (from[0] === to[0] && from[1] === to[1])) return
  const fromWall = (from[2] ?? 0) > 0, toWall = (to[2] ?? 0) > 0
  if (fromWall === toWall) return
  const wall = fromWall ? from : to
  return [wall[0], wall[1]]
}

function validPoint(point: unknown): point is UtilityRoutePoint {
  return Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    (point.length === 2 || (point.length === 3 && Number.isFinite(point[2]) && point[2] >= 0))
}

export function hasRouteLevel(home: HomeDef, levelId: string) {
  return home.architecture ? home.architecture.levels.some(level => level.id === levelId) : levelId === 'base'
}

export function validUtilityRoutes(value: unknown, home: HomeDef): value is UtilityRoute[] {
  if (!Array.isArray(value)) return false
  const ids = new Set<string>()
  for (const route of value) {
    if (!route || typeof route.id !== 'string' || !route.id.trim() || ids.has(route.id) ||
      (route.kind !== 'water' && route.kind !== 'electric') || !hasRouteLevel(home, route.levelId) ||
      (route.label !== undefined && (typeof route.label !== 'string' || route.label.length > ROUTE_LABEL_LIMIT || /[\r\n]/.test(route.label))) ||
      !Array.isArray(route.points) || route.points.length < 2) return false
    ids.add(route.id)
    let previous: UtilityRoutePoint | undefined
    for (const point of route.points) {
      if (!validPoint(point) || (previous && sameUtilityRoutePoint(previous, point))) return false
      previous = point
    }
  }
  return true
}

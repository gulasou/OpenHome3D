import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { generateLayout } from '../gen/layout'
import { getRoomType, typeDefaults } from '../gen/roomTypes'
import { buildHome } from '../gen/templates'
import { boxAt, clamp, clampToRoom, fitsInRoom, quantize } from '../lib/geom'
import { randomSeed, rngFrom, uid } from '../lib/prng'
import {
  doorZonesFor,
  materializeShell,
  roomById,
  roomsOverlap,
  fitOpening,
  reconcileOpenings,
  type HomeDef,
  type Opening,
  type RoomDef,
} from './home'
import {
  allModels,
  defaultParams,
  footprintOf,
  getModel,
  registerUpload,
  removeUpload as unregisterUpload,
  type FurnitureInstance,
  type ModelDef,
  type WallMount,
} from '../models/registry'
import { deletePlanImage, loadPlanImage, PLAN_IMAGE_KEY, savePlanImage } from '../lib/planImage'
import { createHistory } from './history'
import { isWallColor, SHELL } from '../models/palette'
import { validWallTexture, type WallTextureRef } from '../lib/wallTexture'
import type { ArchitecturalPlan } from './architecture'
import { validateArchitecture } from '../gen/importArchitecture'
import { architecturalFurnitureFits, canonicalArchitecturalHome, findArchitecturalPosition, generateArchitecturalRoom, importArchitecturalFurniture, validateFurnitureDraft } from '../gen/architecturalFurniture'
import { canWallMount, furnitureSize, furnitureOverlaps, mountPose, mountSurfaces, mountAt, resolveWallFurniture, roomPolygon } from '../gen/wallMount'
import { architecturalFloorPieces, footprintPolygon, polygonArea, polygonContainsPolygon } from '../gen/architectureGeometry'
import { useWallMountDraft } from './wallMountDraft'
import { resolveFurnitureSupports, supportOffsetAt, withoutSupport } from '../gen/furnitureSupport'
import { validateRoomFinishes, finishColors, isWallSurface, type WallSurface, type RoomFinishes, type RoomFinish } from './roomFinishes'
import { WALL_T } from '../gen/walls'
import { supportsLampLight, validLampLight } from '../models/lampLight'
import { currentDesigns, designScene, type DesignVariant } from './designs'
import { hasRouteLevel, sameUtilityRoutePoint, validUtilityRoutes, type UtilityRoute, type UtilityRouteKind } from './utilityRoutes'
import { migrateUploadWallMount, validUploadWallMount, type UploadWallMount } from '../models/registry'
import { validFurnitureDimensions } from '../models/registry'

export type PlanTab = 'home' | 'room'
export type Projection = 'isometric' | 'perspective'
export type FurnitureAlignment = 'left' | 'centerX' | 'right' | 'top' | 'centerZ' | 'bottom'

/** Global shell settings updatable via setStructure (partition height is per-room now). */
export interface StructureSettings {
  wallMaterial: WallSurface
  wallHeight: number
  wallColor: string
  floorColor: string
  cutawayWalls: boolean
  floorSlab: boolean
  windows: boolean
  doorLeaves: boolean
  showFurniture: boolean
}

/**
 * Multi-room home state: `home{rooms,openings}` (rectangular rooms in a shared
 * coordinate system; walls are derived, never stored), home-level `seed`, and
 * furniture instances positioned room-locally (room center = [0,0]).
 * `planTab`/`activeRoomId`/`selectedOpeningId`/`lastSwapId` are session-only
 * (activeRoomId falls back to rooms[0] on rehydrate).
 */
export interface CompleteProjectState extends StructureSettings {
  utilityRoutes?: UtilityRoute[]
  designs?: DesignVariant[]
  activeDesignId?: string | null
  roomFinishes?: RoomFinishes
  ceilingTexture: WallTextureRef | null
  floorTexture: WallTextureRef | null
  wallTexture: WallTextureRef | null
  home: HomeDef
  seed: string
  extras: number
  furniture: FurnitureInstance[]
  uploads: ModelDef[]
  planImageUrl: string | null
  moveGrid: number
  projection: Projection
}

export interface HGState extends StructureSettings {
  utilityRoutes: UtilityRoute[]
  addUtilityRoute: (kind: UtilityRouteKind, levelId: string, points: UtilityRoute['points']) => string | null
  updateUtilityRoute: (id: string, points: UtilityRoute['points'], label?: string) => boolean
  removeUtilityRoute: (id: string) => void
  designs: DesignVariant[]
  activeDesignId: string | null
  duplicateDesign: () => void
  selectDesign: (id: string) => void
  renameDesign: (id: string, name: string) => void
  removeDesign: (id: string) => void
  roomFinishes: RoomFinishes
  setRoomFinish: (roomId: string, patch: RoomFinish) => void
  resetRoomFinish: (roomId: string, surface: 'wall' | 'floor' | 'ceiling') => void
  ceilingTexture: WallTextureRef | null
  floorTexture: WallTextureRef | null
  setCeilingTexture: (texture: WallTextureRef | null) => void
  setFloorTexture: (texture: WallTextureRef | null) => void
  wallTexture: WallTextureRef | null
  setWallTexture: (texture: WallTextureRef | null) => void
  planTab: PlanTab
  home: HomeDef
  seed: string
  /** room the Room tab edits and new furniture lands in; NOT persisted */
  activeRoomId: string
  extras: number // 0–100
  moveGrid: number
  projection: Projection
  furniture: FurnitureInstance[]
  selectedId: string | null
  /** opening selected in the HomeEditor canvas / Home tab list; NOT persisted */
  selectedOpeningId: string | null
  uploads: ModelDef[]
  lastSwapId: string | null
  structureNotice: string | null
  dismissStructureNotice: () => void
  restoreCompleteProject: (project: CompleteProjectState) => void
  /**
   * idb-keyval key of the latest imported floor-plan image (bytes live in
   * IndexedDB, see src/lib/planImage.ts); null = no image. Persisted.
   */
  planImageKey: string | null
  /** Reactive image bytes for this session; never written to localStorage. */
  planImageUrl: string | null
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
  beginEdit: () => void
  endEdit: () => void
  /** Rehydrate image bytes and any snapshots captured while IndexedDB was loading. */
  restorePlanImage: () => Promise<void>

  setArchitecture: (plan: ArchitecturalPlan) => void
  setPlanTab: (tab: PlanTab) => void
  setRoomType: (type: string) => void
  setRoomRect: (roomId: string, rect: RoomDef['rect']) => void
  setRoomPartition: (height: number) => void
  setSeed: (seed: string) => void
  randomizeSeed: () => void
  newRoom: () => void
  newHome: (templateId: string) => void
  importHome: (home: HomeDef, imageUrl?: string, furniture?: FurnitureInstance[]) => void
  /** Save the imported plan image (dataURL) to IndexedDB and mark it present. */
  setPlanImage: (dataUrl: string) => void
  /** Drop the imported plan image (IndexedDB + flag). */
  clearPlanImage: () => void
  rebuild: () => void
  reshuffleFurniture: () => void
  addRoom: (type?: string) => void
  removeRoom: (roomId: string) => void
  selectRoom: (roomId: string) => void
  selectOpening: (id: string | null) => void
  addOpening: (o: Omit<Opening, 'id'>) => void
  removeOpening: (id: string) => void
  updateOpening: (id: string, partial: Partial<Omit<Opening, 'id'>>) => void
  setStructure: (partial: Partial<StructureSettings>) => void
  repairFloor: () => void
  setExtras: (n: number) => void
  setMoveGrid: (n: number) => void
  setProjection: (p: Projection) => void
  addFurniture: (modelId: string, at?: [number, number], dimensions?: [number, number, number]) => boolean
  placeOnFurniture: (id: string, supportId: string | null) => boolean
  removeFurniture: (id: string) => void
  duplicateFurniture: (id: string) => void
  mountFurniture: (id: string, mount: WallMount, copy?: boolean) => boolean
  unmountFurniture: (id: string) => boolean
  swapModel: (id: string, newModelId: string) => void
  moveFurniture: (id: string, x: number, z: number) => void
  alignFurniture: (id: string, targetId: string | null, alignment: FurnitureAlignment) => void
  rotateFurniture: (id: string, rotationY: number) => void
  nudgeFurniture: (id: string, dx: number, dz: number) => void
  setFurnitureLocked: (id: string, locked: boolean) => void
  setScale: (id: string, scale: number) => void
  setFurnitureDimensions: (id: string, dimensions: [number, number, number]) => void
  setLampLight: (id: string, light: NonNullable<FurnitureInstance['light']>) => void
  setParam: (id: string, key: string, value: number | boolean) => void
  resetShape: (id: string) => void
  select: (id: string | null) => void
  addUpload: (def: ModelDef) => void
  setUploadWallMount: (id: string, config: UploadWallMount | null) => boolean
  removeUpload: (id: string) => void
  exportProject: () => string
  importProject: (json: string) => string | null // null = ok; bilingual error otherwise
}

/**
 * Deterministic layout for one room. Instances get a room-prefixed id and
 * their roomId; positions stay room-local (engine math unchanged). Door
 * zones come from `s.home` — pass the next home when the calling action is
 * changing rooms/openings.
 */
function layoutForRoom(
  s: { seed: string; extras: number; home: HomeDef },
  room: RoomDef,
  preserved: FurnitureInstance[] = [],
  decorOnly = false,
): FurnitureInstance[] {
  if (s.home.architecture) return generateArchitecturalRoom(s.home, room, s.seed, s.extras, preserved, decorOnly)
  return generateLayout({
    roomType: room.type,
    seed: `${s.seed}@${room.id}`,
    salt: room.salt,
    width: room.rect.w,
    depth: room.rect.d,
    extras: s.extras,
    models: allModels(),
    preserved,
    decorOnly,
    doors: doorZonesFor(room, s.home),
  }).map((inst) => ({ ...inst, id: `${room.id}:${inst.id}`, roomId: room.id }))
}

/** User/legacy work survives regeneration. Only untouched automatic pieces are replaceable. */
function isPreserved(f: FurnitureInstance): boolean {
  return !!f.wallMount || f.source !== 'generated' || !!f.locked
}

function regenRoom(s: HGState, room: RoomDef, home: HomeDef = s.home): FurnitureInstance[] {
  const preserved = s.furniture.filter((f) => f.roomId === room.id && isPreserved(f))
  return [
    ...s.furniture.filter((f) => f.roomId !== room.id),
    ...preserved,
    ...layoutForRoom({ seed: s.seed, extras: s.extras, home }, room, preserved),
  ]
}

/** Fresh layouts for every room (order follows rooms). */
function regenAll(
  s: { seed: string; extras: number; home: HomeDef },
  rooms: RoomDef[],
): FurnitureInstance[] {
  return rooms.flatMap((r) => layoutForRoom(s, r))
}

const round5cm = (v: number) => Math.round(v * 20) / 20
const clampDim = (v: number) => Math.min(12, Math.max(1.5, round5cm(v)))

/** Clamp an instance's position so its footprint stays inside a room of roomW×roomD. */
function clampedPosition(
  inst: FurnitureInstance,
  x: number,
  z: number,
  roomW: number,
  roomD: number,
): [number, number] {
  const def = getModel(inst.modelId)
  const [w, d] = def ? footprintOf(def, inst.params, inst.scale, inst.dimensions) : ([0.5, 0.5] as [number, number])
  const box = boxAt(x, z, w, d, inst.rotationY)
  return clampToRoom(box.x, box.z, box.w, box.d, roomW, roomD)
}

/** Keep an instance's current position inside its room after its geometry changes. */
function reclampInstance(inst: FurnitureInstance, home: HomeDef): FurnitureInstance {
  const room = roomById(home, inst.roomId)
  if (!room || home.architecture || inst.wallMount) return inst
  return {
    ...inst,
    position: clampedPosition(
      inst,
      inst.position[0],
      inst.position[1],
      room.rect.w,
      room.rect.d,
    ),
  }
}

/** First legal spot for a newly added piece, nearest to the room center; a 90° turn is tried when it is the only way in. With `clear` it must also miss every existing piece. */
function addPosition(
  home: HomeDef,
  room: RoomDef,
  inst: FurnitureInstance,
  all: FurnitureInstance[],
  height: number,
  clear: boolean,
): { position: [number, number]; rotationY: number } | null {
  const def = getModel(inst.modelId)
  if (!def) return null
  const [w, d] = footprintOf(def, inst.params, inst.scale, inst.dimensions)
  const siblings = clear ? all.filter((item) => item.roomId === room.id) : []
  const step = Math.max(0.1, Math.min(room.rect.w, room.rect.d) / 40)
  const points: [number, number][] = [[0, 0]]
  for (let z = -room.rect.d / 2 + step / 2; z < room.rect.d / 2; z += step)
    for (let x = -room.rect.w / 2 + step / 2; x < room.rect.w / 2; x += step) points.push([quantize(x), quantize(z)])
  points.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]))
  for (const rotationY of [0, Math.PI / 2]) {
    const size = boxAt(0, 0, w, d, rotationY)
    if (size.w > room.rect.w || size.d > room.rect.d) continue
    const candidate = { ...inst, rotationY }
    for (const [x, z] of points) {
      const placed = { ...candidate, position: [x, z] as [number, number] }
      if (!(home.architecture
        ? architecturalFurnitureFits(home, placed)
        : fitsInRoom(boxAt(x, z, w, d, rotationY), room.rect.w, room.rect.d))) continue
      if (siblings.some((other) => furnitureOverlaps(home, placed, other, all, height))) continue
      return { position: [x, z], rotationY }
    }
  }
  return null
}

/** Largest add scale (≤1) that still reaches a legal spot; an imported model larger than the room is fitted in rather than rejected. */
function fitAddScale(
  home: HomeDef,
  room: RoomDef,
  inst: FurnitureInstance,
  all: FurnitureInstance[],
  height: number,
): { scale: number; position: [number, number]; rotationY: number } | null {
  let best: { scale: number; position: [number, number]; rotationY: number } | null = null
  const attempt = (scale: number) => {
    const spot = addPosition(home, room, { ...inst, scale }, all, height, true)
      ?? addPosition(home, room, { ...inst, scale }, all, height, false)
    if (spot) best = { scale, ...spot }
    return !!spot
  }
  if (!attempt(0.1)) return null
  let lo = 0.1, hi = 1
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2
    if (attempt(mid)) lo = mid; else hi = mid
  }
  return best
}

/** Lightweight project-file schema version (see exportProject/importProject). */
const PROJECT_FILE_VERSION = 1

function structurePatch(home: HomeDef, selectedOpeningId: string | null): Partial<HGState> {
  if (home.architecture) return { home, selectedOpeningId: null, structureNotice: home.architecture.warnings.length ? `${home.architecture.warnings.length} 项提示见专业结构面板 Review notes in the structure panel` : null }
  const result = reconcileOpenings(home)
  return {
    home: result.home,
    selectedOpeningId: result.home.openings.some((o) => o.id === selectedOpeningId) ? selectedOpeningId : null,
    structureNotice: result.removed || result.adjusted
      ? `门窗已随墙体更新：移除 ${result.removed}，调整 ${result.adjusted}。Openings updated: ${result.removed} removed, ${result.adjusted} adjusted.`
      : null,
  }
}

function initialLayoutState() {
  const seed = randomSeed()
  const rng = rngFrom(`${seed}:room:living`)
  const d = typeDefaults('living', rng)
  const room: RoomDef = {
    id: 'r1',
    type: 'living',
    name: getRoomType('living').label,
    rect: { x: 0, z: 0, w: d.width, d: d.depth },
    salt: 0,
    partitionHeight: d.partitionHeight,
  }
  const home: HomeDef = { rooms: [room], openings: materializeShell(room, getRoomType('living')) }
  return {
    seed,
    wallHeight: d.wallHeight,
    home,
    furniture: layoutForRoom({ seed, extras: 85, home }, room),
  }
}

const init = initialLayoutState()

/** Persisted slice (partialize result). */
type Persisted = {
  utilityRoutes?: UtilityRoute[]
  wallMaterial: WallSurface
  designs?: DesignVariant[]
  activeDesignId?: string | null
  roomFinishes?: RoomFinishes
  ceilingTexture: WallTextureRef | null
  floorTexture: WallTextureRef | null
  wallTexture: WallTextureRef | null
  home: HomeDef
  seed: string
  wallHeight: number
  wallColor: string
  floorColor: string
  cutawayWalls: boolean
  floorSlab: boolean
  windows: boolean
  doorLeaves: boolean
  showFurniture: boolean
  extras: number
  moveGrid: number
  projection: Projection
  furniture: FurnitureInstance[]
  uploads: ModelDef[]
  planImageKey: string | null
}

const EDIT_KEYS = [
  'designs', 'activeDesignId',
  'roomFinishes', 'wallMaterial', 'utilityRoutes',
  'home', 'seed', 'furniture', 'extras', 'wallHeight', 'wallColor', 'floorColor', 'wallTexture', 'floorTexture', 'ceilingTexture', 'cutawayWalls',
  'floorSlab', 'windows', 'doorLeaves', 'showFurniture', 'planImageUrl', 'planImageKey',
] as const
const SNAPSHOT_KEYS = [...EDIT_KEYS, 'activeRoomId', 'selectedId', 'selectedOpeningId'] as const
type SceneSnapshot = Pick<HGState, typeof SNAPSHOT_KEYS[number]>
type EditSnapshot = SceneSnapshot & {
  uploadMounts: Record<string, UploadWallMount | null>
  /** Only project replacement restores these; ordinary editing leaves the user's view alone. */
  importSettings?: Pick<HGState, 'projection' | 'moveGrid'>
}
function snapshot(state: HGState, includeView = false): EditSnapshot {
  const scene = Object.fromEntries(SNAPSHOT_KEYS.map((key) => [key, state[key]])) as SceneSnapshot
  const uploadMounts = Object.fromEntries(state.uploads.map(def => [def.id, def.wallMountConfig ?? null]))
  return { ...scene, uploadMounts, ...(includeView ? { importSettings: { projection: state.projection, moveGrid: state.moveGrid } } : {}) }
}

function persistPlanImage(before: HGState, after: HGState) {
  if (before.planImageUrl === after.planImageUrl && before.planImageKey === after.planImageKey) return
  // A present key with no URL means hydration is still pending, not deletion.
  if (after.planImageKey && !after.planImageUrl) return
  const saving = after.planImageUrl ? savePlanImage(after.planImageUrl) : deletePlanImage()
  saving.catch(() => {})
}

export const useStore = create<HGState>()(
  persist(
    (rawSet, get) => {
      const history = createHistory<EditSnapshot>()
      const set = (patch: Partial<HGState>, includeView = false) => {
        const before = get()
        // Replacing a project starts a new comparison set; ordinary structure edits stay in this variant.
        if (patch.home && 'planImageKey' in patch && patch.designs === undefined) {
          patch.designs = []; patch.activeDesignId = null
          patch.utilityRoutes ??= []
        }
        const nextHome = patch.home ?? before.home
        if (patch.home && !patch.roomFinishes) {
          const kept = Object.entries(before.roomFinishes).filter(([id]) => nextHome.rooms.some(r => r.id === id))
          if (kept.length !== Object.keys(before.roomFinishes).length) patch.roomFinishes = Object.fromEntries(kept)
        }
        if (patch.home || patch.furniture || patch.wallHeight !== undefined) {
          try {
            const source = resolveFurnitureSupports(patch.furniture ?? before.furniture, nextHome)
            const furniture = resolveWallFurniture(nextHome, source, patch.wallHeight ?? before.wallHeight, [], before.furniture)
            if (furniture !== (patch.furniture ?? before.furniture)) patch = { ...patch, furniture }
          } catch (error) {
            rawSet({ structureNotice: error instanceof Error ? error.message : '壁挂家具位置无效' })
            return false
          }
        }
        if (nextHome.architecture && patch.furniture) {
          let rejected = 0
          const furniture = patch.furniture.flatMap(item => {
            if (architecturalFurnitureFits(nextHome, item)) return [item]
            rejected++
            const previous = before.furniture.find(f => f.id === item.id)
            return previous && architecturalFurnitureFits(nextHome, previous) ? [previous] : []
          })
          patch = { ...patch, furniture: furniture.length === before.furniture.length && furniture.every((f, i) => f === before.furniture[i]) ? before.furniture : furniture }
          if (rejected) patch.structureNotice = '家具不能进入墙体、门区、挑空、楼梯或房间外部 Furniture must remain on usable floor'
          const selectedId = patch.selectedId === undefined ? before.selectedId : patch.selectedId
          if (selectedId && !furniture.some(f => f.id === selectedId)) patch.selectedId = null
        }
        const after = { ...before, ...patch }
        if (EDIT_KEYS.some((key) => before[key] !== after[key]) ||
          (before.uploads !== after.uploads && before.uploads.some(def => after.uploads.some(next => next.id === def.id && JSON.stringify(next.wallMountConfig) !== JSON.stringify(def.wallMountConfig)))) ||
          (includeView && (before.projection !== after.projection || before.moveGrid !== after.moveGrid))) {
          history.record(snapshot(before, includeView))
        }
        patch.uploads?.forEach(registerUpload)
        rawSet({ ...patch, ...history.flags() })
        persistPlanImage(before, after)
        return true
      }
      const blockRectangleEdit = () => {
        if (!get().home.architecture) return false
        rawSet({ structureNotice: '请在专业结构面板编辑真实户型 Edit this plan in the architectural structure panel' })
        return true
      }
      const restore = (direction: 'undo' | 'redo') => {
        const before = get()
        const next = history[direction](snapshot(before), (current, target) =>
          target.importSettings ? snapshot(before, true) : current)
        if (!next) return
        const { importSettings, uploadMounts, ...scene } = next
        // Restore settings only: models uploaded after this snapshot must remain available.
        const uploads = before.uploads.map(def => Object.hasOwn(uploadMounts, def.id) ? { ...def, wallMountConfig: uploadMounts[def.id] } : def)
        uploads.forEach(registerUpload)
        rawSet({ ...scene, uploads, ...importSettings, ...history.flags() })
        persistPlanImage(before, get())
      }
      return {
        utilityRoutes: [],
        addUtilityRoute: (kind, levelId, points) => {
          const route = { id: uid(), kind, levelId, points }
          const s = get()
          if (!validUtilityRoutes([route], s.home)) return null
          set({ utilityRoutes: [...s.utilityRoutes, { ...route, points: points.map(p => [...p]) }] })
          return route.id
        },
        updateUtilityRoute: (id, points, label) => {
          const { home, utilityRoutes } = get()
          const current = utilityRoutes.find(route => route.id === id)
          if (!current) return false
          const updated: UtilityRoute = { ...current, points }
          if (label !== undefined) {
            if (label.trim()) updated.label = label.trim()
            else delete updated.label
          }
          if (!validUtilityRoutes([updated], home)) return false
          if (updated.label === current.label && current.points.length === points.length && points.every((p, i) => sameUtilityRoutePoint(p, current.points[i]))) return true
          updated.points = points.map(p => [...p])
          return set({ utilityRoutes: utilityRoutes.map(route => route === current ? updated : route) })
        },
        removeUtilityRoute: (id) => {
          const routes = get().utilityRoutes
          const kept = routes.filter(route => route.id !== id)
          if (kept.length !== routes.length) set({ utilityRoutes: kept })
        },
        designs: [],
        activeDesignId: null,
        duplicateDesign: () => {
          const s = get(), scene = designScene(s)
          const designs = s.designs.length ? currentDesigns(s) : [{ id: uid(), name: '方案 A', scene }]
          let n = 2, name = '方案 B'
          while (designs.some(d => d.name === name)) { n++; name = n <= 26 ? `方案 ${String.fromCharCode(64 + n)}` : `方案 ${n}` }
          const copy = { id: uid(), name, scene }
          history.end()
          useWallMountDraft.getState().stop()
          set({ designs: [...designs, copy], activeDesignId: copy.id })
        },
        selectDesign: (id) => {
          const s = get(), design = s.designs.find(d => d.id === id)
          if (!design || id === s.activeDesignId) return
          history.end()
          useWallMountDraft.getState().stop()
          set({ ...designScene(design.scene), designs: currentDesigns(s), activeDesignId: id,
            activeRoomId: design.scene.home.rooms.some(r => r.id === s.activeRoomId) ? s.activeRoomId : design.scene.home.rooms[0].id,
            selectedId: null, selectedOpeningId: null, structureNotice: null })
        },
        renameDesign: (id, name) => {
          name = name.trim().slice(0, 40)
          const s = get(), design = s.designs.find(d => d.id === id)
          if (!name || !design || design.name === name) return
          if (s.designs.some(d => d.id !== id && d.name === name)) { rawSet({ structureNotice: '方案名称已存在，请换一个名称' }); return }
          set({ designs: s.designs.map(d => d.id === id ? { ...d, name } : d) })
        },
        removeDesign: (id) => {
          const s = get()
          if (s.designs.length < 2 || !s.designs.some(d => d.id === id)) return
          const designs = currentDesigns(s).filter(d => d.id !== id)
          history.end()
          if (id !== s.activeDesignId) { set({ designs }); return }
          useWallMountDraft.getState().stop()
          const next = designs[0]
          set({ ...designScene(next.scene), designs, activeDesignId: next.id, activeRoomId: next.scene.home.rooms[0].id,
            selectedId: null, selectedOpeningId: null, structureNotice: null })
        },
        planTab: 'room',
        home: init.home,
        roomFinishes: {},
        setRoomFinish: (roomId, patch) => {
          const s = get()
          const finish = { ...s.roomFinishes[roomId], ...patch }
          validateRoomFinishes({ [roomId]: finish }, s.home)
          if (JSON.stringify(finish) !== JSON.stringify(s.roomFinishes[roomId])) set({ roomFinishes: { ...s.roomFinishes, [roomId]: finish } })
        },
        resetRoomFinish: (roomId, surface) => {
          const s = get(), finish = { ...s.roomFinishes[roomId] }
          if (surface !== 'ceiling') delete finish[`${surface}Color`]; delete finish[`${surface}Texture`]
          if (surface === 'wall') delete finish.wallMaterial
          const roomFinishes = { ...s.roomFinishes }
          if (Object.keys(finish).length) roomFinishes[roomId] = finish
          else delete roomFinishes[roomId]
          if (JSON.stringify(roomFinishes) !== JSON.stringify(s.roomFinishes)) set({ roomFinishes })
        },
        seed: init.seed,
        activeRoomId: init.home.rooms[0].id,
        wallHeight: init.wallHeight,
        wallMaterial: 'toon',
        wallColor: SHELL.wall,
        floorColor: SHELL.floor,
        ceilingTexture: null,
        floorTexture: null,
        setCeilingTexture: (texture) => {
          if (texture !== null && !validWallTexture(texture)) return
          const previous = get().ceilingTexture
          if (previous?.key === texture?.key && previous?.widthM === texture?.widthM) return
          set({ ceilingTexture: texture ? { key: texture.key, widthM: texture.widthM } : null })
        },
        setFloorTexture: (texture) => {
          if (texture !== null && !validWallTexture(texture)) return
          const previous = get().floorTexture
          if (previous?.key === texture?.key && previous?.widthM === texture?.widthM) return
          set({ floorTexture: texture ? { key: texture.key, widthM: texture.widthM } : null })
        },
        wallTexture: null,
        setWallTexture: (texture) => {
          if (texture !== null && !validWallTexture(texture)) return
          const previous = get().wallTexture
          if (previous?.key === texture?.key && previous?.widthM === texture?.widthM) return
          set({ wallTexture: texture ? { key: texture.key, widthM: texture.widthM } : null })
        },
        cutawayWalls: true,
        floorSlab: true,
        windows: true,
        doorLeaves: true,
        showFurniture: true,
        extras: 85,
        moveGrid: 0.05,
        projection: 'isometric',
        furniture: init.furniture,
        selectedId: null,
        selectedOpeningId: null,
        uploads: [],
        lastSwapId: null,
        structureNotice: null,
        dismissStructureNotice: () => rawSet({ structureNotice: null }),
        restoreCompleteProject: (project) => {
          validateRoomFinishes(project.roomFinishes ?? {}, project.home)
          if (project.home.architecture) validateArchitecture(project.home.architecture)
          if (project.utilityRoutes !== undefined && !validUtilityRoutes(project.utilityRoutes, project.home)) throw new Error('水电线路数据无效')
          const before = get()
          history.end()
          project.uploads.forEach(registerUpload)
          const uploads = [...before.uploads.filter((u) => !project.uploads.some((next) => next.id === u.id)), ...project.uploads]
          set({
            ...project,
            utilityRoutes: project.utilityRoutes ?? [],
            designs: project.designs ?? [],
            activeDesignId: project.activeDesignId ?? null,
            wallTexture: project.wallTexture ?? null,
            roomFinishes: project.roomFinishes ?? {},
            floorColor: project.floorColor ?? SHELL.floor,
            ceilingTexture: project.ceilingTexture ?? null,
            floorTexture: project.floorTexture ?? null,
            uploads,
            ...structurePatch(project.home, null),
            activeRoomId: project.home.rooms[0].id,
            selectedId: null,
            planImageKey: project.planImageUrl ? PLAN_IMAGE_KEY : null,
          }, true)
        },
        planImageKey: null,
        planImageUrl: null,
        canUndo: false,
        canRedo: false,
        undo: () => restore('undo'),
        redo: () => restore('redo'),
        beginEdit: history.begin,
        endEdit: history.end,
        restorePlanImage: async () => {
          const url = (await loadPlanImage()) ?? null
          history.update((entry) => entry.planImageKey && entry.planImageUrl === null
            ? { ...entry, planImageUrl: url } : entry)
          if (get().planImageKey && get().planImageUrl === null) {
            rawSet({ planImageUrl: url })
            // A reset followed by undo may have cleared the slot while loading.
            if (url) await savePlanImage(url)
          }
        },

        setArchitecture: (plan) => {
          validateArchitecture(plan)
          const s = get()
          const home = canonicalArchitecturalHome({ ...s.home, architecture: plan })
          const factor = s.home.architecture ? plan.source.scale / s.home.architecture.source.scale : 1
          const furniture = s.furniture.flatMap(item => {
            const oldRoom = roomById(s.home, item.roomId), room = roomById(home, item.roomId)
            if (!oldRoom || !room) return []
            const next: FurnitureInstance = { ...item, scale: item.scale * factor, position: [(item.position[0] + oldRoom.rect.x) * factor - room.rect.x, (item.position[1] + oldRoom.rect.z) * factor - room.rect.z] }
              if (item.wallMount) return [{ ...next, wallMount: { ...item.wallMount, offset: item.wallMount.offset * factor } }]
            return architecturalFurnitureFits(home, next) ? [next] : []
          })
          const removed = s.furniture.length - furniture.length
          const utilityRoutes = s.utilityRoutes.filter(route => hasRouteLevel(home, route.levelId))
          set({ home, furniture, utilityRoutes: factor === 1 ? utilityRoutes : utilityRoutes.map(route => ({
            ...route, points: route.points.map(([x, z, ...height]) => [x * factor, z * factor, ...height]),
          })), activeRoomId: home.rooms.some(room => room.id === s.activeRoomId) ? s.activeRoomId : home.rooms[0].id,
            selectedOpeningId: null,
            structureNotice: removed ? `结构调整移除了 ${removed} 件无合法位置的家具 Removed furniture outside usable floor: ${removed}` : null })
        },

        setPlanTab: (tab) => set({ planTab: tab }),

        setRoomType: (type) => {
          if (blockRectangleEdit()) return
          const s = get()
          const room = roomById(s.home, s.activeRoomId)
          if (!room || room.type === type) return
          const spec = getRoomType(type)
          const next: RoomDef = { ...room, type, name: spec.label }
          const rooms = s.home.rooms.map((r) => (r.id === room.id ? next : r))
          set({ home: { ...s.home, rooms } })
        },

        setRoomRect: (roomId, rect) => {
          if (blockRectangleEdit()) return
          const s = get()
          const room = roomById(s.home, roomId)
          if (!room) return
          const nextRect = {
            x: round5cm(rect.x),
            z: round5cm(rect.z),
            w: clampDim(rect.w),
            d: clampDim(rect.d),
          }
          if (Object.entries(nextRect).every(([key, value]) => room.rect[key as keyof RoomDef['rect']] === value)) return
          const candidate: RoomDef = { ...room, rect: nextRect }
          // never overlap another room (a shared edge is fine)
          if (s.home.rooms.some((r) => r.id !== roomId && roomsOverlap(candidate, r))) return
          const rooms = s.home.rooms.map((r) => (r.id === roomId ? candidate : r))
          const dimsChanged = nextRect.w !== room.rect.w || nextRect.d !== room.rect.d
          const home: HomeDef = { ...s.home, rooms }
          set({
            ...structurePatch(home, s.selectedOpeningId),
            ...(dimsChanged ? { furniture: s.furniture.map((f) => f.roomId === roomId ? reclampInstance(f, home) : f) } : {}),
          })
        },

        setRoomPartition: (height) => {
          if (blockRectangleEdit()) return
          const s = get()
          const room = roomById(s.home, s.activeRoomId)
          if (!room) return
          const h = Math.max(0, round5cm(height))
          if (room.partitionHeight === h) return
          const rooms = s.home.rooms.map((r) =>
            r.id === room.id ? { ...r, partitionHeight: h } : r,
          )
          set({ home: { ...s.home, rooms } })
        },

        setSeed: (seed) => {
          const clean = seed.trim().toUpperCase()
          if (!clean) return
          const s = get()
          const rooms = s.home.rooms.map((r) => ({ ...r, salt: 0 }))
          set({
            seed: clean,
            home: { ...s.home, rooms },
            furniture: rooms.flatMap((room) => {
              const preserved = s.furniture.filter((f) => f.roomId === room.id && isPreserved(f))
              return [...preserved, ...layoutForRoom({ seed: clean, extras: s.extras, home: { ...s.home, rooms } }, room, preserved)]
            }),
          })
        },

        randomizeSeed: () => {
          get().setSeed(randomSeed())
        },

        newRoom: () => {
          const s = get()
          const seed = randomSeed()
          const rng = rngFrom(`${seed}:room:living`)
          const d = typeDefaults('living', rng)
          const room: RoomDef = {
            id: uid(),
            type: 'living',
            name: getRoomType('living').label,
            rect: { x: 0, z: 0, w: d.width, d: d.depth },
            salt: 0,
            partitionHeight: d.partitionHeight,
          }
          const home: HomeDef = {
            rooms: [room],
            openings: materializeShell(room, getRoomType('living')),
          }
          set({
            seed,
            home,
            roomFinishes: {},
            activeRoomId: room.id,
            wallHeight: d.wallHeight,
            planImageKey: null,
            planImageUrl: null,
            furniture: layoutForRoom({ seed, extras: s.extras, home }, room),
            selectedId: null,
            selectedOpeningId: null,
          })
        },

        newHome: (templateId) => {
          const s = get()
          const seed = randomSeed()
          const home = buildHome(templateId, seed)
          set({
            seed,
            home,
            roomFinishes: {},
            activeRoomId: home.rooms[0].id,
            furniture: regenAll({ seed, extras: s.extras, home }, home.rooms),
            selectedId: null,
            selectedOpeningId: null,
            planImageKey: null,
            planImageUrl: null,
          })
        },

        /** Adopt structure and image atomically, using an exact draft when supplied. */
        importHome: (home, imageUrl, furniture) => {
          home = home.architecture ? canonicalArchitecturalHome(home) : reconcileOpenings(home).home
          const s = get()
          if (furniture !== undefined) validateFurnitureDraft(home, furniture)
          const imported = furniture === undefined && home.architecture ? importArchitecturalFurniture(home, s.seed, s.extras) : null
          if (imported && home.architecture) home = {...home,architecture:{...home.architecture,warnings:[...new Set(imported.warnings)]}}
          set({
            home,
            roomFinishes: {},
            activeRoomId: home.rooms.find(room => !home.architecture || ['room', 'balcony'].includes(home.architecture.spaces.find(space => space.id === room.id)!.kind))?.id ?? home.rooms[0].id,
            furniture: furniture?.map(item => ({ ...item, position: [...item.position], params: { ...item.params }, source: 'manual' as const })) ?? imported?.furniture ?? regenAll({ seed: s.seed, extras: s.extras, home }, home.rooms),
            structureNotice: imported?.warnings.length ? `${imported.warnings.length} 项识别/家具提示已保存在专业面板 Review ${imported.warnings.length} notes in the structure panel` : null,
            planImageKey: imageUrl ? PLAN_IMAGE_KEY : null,
            planImageUrl: imageUrl ?? null,
            selectedId: null,
            selectedOpeningId: null,
          })
        },

        setPlanImage: (dataUrl) => {
          set({ planImageKey: PLAN_IMAGE_KEY, planImageUrl: dataUrl })
        },

        clearPlanImage: () => {
          set({ planImageKey: null, planImageUrl: null })
        },

        rebuild: () => {
          const s = get()
          const room = roomById(s.home, s.activeRoomId)
          if (!room) return
          set({ furniture: regenRoom(s, room), selectedId: null })
        },

        reshuffleFurniture: () => {
          const s = get()
          const room = roomById(s.home, s.activeRoomId)
          if (!room) return
          const next: RoomDef = { ...room, salt: room.salt + 1 }
          const rooms = s.home.rooms.map((r) => (r.id === room.id ? next : r))
          set({
            home: { ...s.home, rooms },
            furniture: regenRoom(s, next, { ...s.home, rooms }),
            selectedId: null,
          })
        },

        addRoom: (type) => {
          if (blockRectangleEdit()) return
          const s = get()
          const active = roomById(s.home, s.activeRoomId) ?? s.home.rooms[0]
          if (!active) return
          const t = type ?? 'living'
          const spec = getRoomType(t)
          const d = typeDefaults(t, rngFrom(`${s.seed}:room:${t}`))
          const room: RoomDef = {
            id: uid(),
            type: t,
            name: spec.label,
            rect: {
              // east of the active room, gap 0, same depth (shared n/s edges)
              x: active.rect.x + active.rect.w / 2 + d.width / 2,
              z: active.rect.z,
              w: d.width,
              d: active.rect.d,
            },
            salt: 0,
            partitionHeight: d.partitionHeight,
          }
          // Move directly beyond every colliding room. Each step passes at least
          // one south edge, so this terminates in at most rooms.length steps.
          let blockers = s.home.rooms.filter((r) => roomsOverlap(room, r))
          while (blockers.length) {
            room.rect.z = Math.max(...blockers.map((r) => r.rect.z + r.rect.d / 2)) + room.rect.d / 2
            blockers = s.home.rooms.filter((r) => roomsOverlap(room, r))
          }
          const home: HomeDef = { rooms: [...s.home.rooms, room], openings: s.home.openings }
          // shell openings that violate placement rules (e.g. a window landing on
          // a now-shared interior wall) are dropped, same contract as addOpening
          const shell = materializeShell(room, spec).flatMap((o) => { const next = fitOpening(home, o); return next ? [next] : [] })
          const nextHome: HomeDef = { ...home, openings: [...home.openings, ...shell] }
          set({
            ...structurePatch(nextHome, s.selectedOpeningId),
            activeRoomId: room.id,
            furniture: [
              ...s.furniture,
              ...layoutForRoom({ seed: s.seed, extras: s.extras, home: nextHome }, room),
            ],
          })
        },

        removeRoom: (roomId) => {
          if (blockRectangleEdit()) return
          const s = get()
          if (s.home.rooms.length <= 1) return // keep at least one room
          if (!roomById(s.home, roomId)) return
          const rooms = s.home.rooms.filter((r) => r.id !== roomId)
          const openings = s.home.openings.filter((o) => o.a !== roomId && o.b !== roomId)
          set({
            ...structurePatch({ rooms, openings: s.home.openings }, s.selectedOpeningId),
            furniture: s.furniture.filter((f) => f.roomId !== roomId),
            activeRoomId: s.activeRoomId === roomId ? rooms[0].id : s.activeRoomId,
            selectedId: s.furniture.some((f) => f.id === s.selectedId && f.roomId === roomId)
              ? null
              : s.selectedId,
            selectedOpeningId: openings.some((o) => o.id === s.selectedOpeningId)
              ? s.selectedOpeningId
              : null,
          })
        },

        selectRoom: (roomId) => {
          if (roomById(get().home, roomId))
            set({ activeRoomId: roomId, selectedOpeningId: null, selectedId: null })
        },

        selectOpening: (id) => set({ selectedOpeningId: id }),

        addOpening: (o) => {
          if (blockRectangleEdit()) return
          const s = get()
          if (!roomById(s.home, o.a)) return
          const next = fitOpening(s.home, { ...o, id: uid() })
          if (!next) { set({ structureNotice: '该墙段无法放置门窗 No suitable wall segment for this opening' }); return }
          set({ home: { ...s.home, openings: [...s.home.openings, next] } })
        },
        removeOpening: (id) => {
          if (blockRectangleEdit()) return
          const s = get()
          if (!s.home.openings.some((o) => o.id === id)) return
          set({
            home: { ...s.home, openings: s.home.openings.filter((o) => o.id !== id) },
            selectedOpeningId: s.selectedOpeningId === id ? null : s.selectedOpeningId,
          })
        },

        updateOpening: (id, partial) => {
          if (blockRectangleEdit()) return
          const s = get()
          const cur = s.home.openings.find((o) => o.id === id)
          if (!cur) return
          const next = fitOpening(s.home, { ...cur, ...partial, id: cur.id })
          if (!next) { set({ structureNotice: '该墙段无法放置门窗 No suitable wall segment for this opening' }); return }
          if (Object.entries(next).every(([key, value]) => cur[key as keyof Opening] === value)) return
          set({
            home: { ...s.home, openings: s.home.openings.map((o) => (o.id === id ? next : o)) },
          })
        },

        repairFloor: () => {
          const s = get(), plan = s.home.architecture
          if (!plan) { rawSet({ structureNotice: '此功能用于识别户型的地板 Repair is available for traced plans' }); return }
          const levelId = plan.spaces.find(space => space.id === s.activeRoomId)?.levelId ?? plan.levels[0].id
          const level = plan.levels.find(level => level.id === levelId)!
          if (level.floorRepair) { rawSet({ structureNotice: '当前楼层已启用加强修补；剩余缺口请核对户型轮廓或洞口' }); return }
          const spaces = plan.spaces.filter(space => space.levelId === levelId), walls = plan.walls.filter(wall => wall.levelId === levelId)
          const area = (repair: boolean) => architecturalFloorPieces(spaces, walls, plan.source.scale, repair).reduce((sum, piece) => sum + polygonArea(piece), 0)
          if (area(true) - area(false) < 1e-7) { rawSet({ structureNotice: '未发现可自动修补的墙脚缝隙；请核对户型轮廓或洞口' }); return }
          set({ home: { ...s.home, architecture: { ...plan, levels: plan.levels.map(item => item.id === levelId ? { ...item, floorRepair: true } : item) } },
            structureNotice: '已加强修补当前楼层地板，可撤销 Floor repaired — Undo available' })
        },
        setStructure: (partial) => {
          if (partial.wallMaterial !== undefined && !isWallSurface(partial.wallMaterial)) return
          if (partial.wallColor !== undefined && !isWallColor(partial.wallColor)) return
          if (partial.floorColor !== undefined && !isWallColor(partial.floorColor)) return
          if (partial.wallHeight !== undefined && get().home.architecture) {
            blockRectangleEdit()
            const { wallHeight: _height, ...display } = partial
            set(display)
            return
          }
          set(partial)
        },

        // Lightweight JSON project file (idea from OpenHome3D discussion #6):
        // room, openings and registry furniture only — uploaded GLBs stay out of scope.
        exportProject: () => {
          const s = get()
          return JSON.stringify(
            {
              version: PROJECT_FILE_VERSION,
              seed: s.seed,
              extras: s.extras,
              wallMaterial: s.wallMaterial,
              wallColor: s.wallColor,
              roomFinishes: finishColors(s.roomFinishes),
              utilityRoutes: s.utilityRoutes,
              floorColor: s.floorColor,
              wallHeight: s.wallHeight,
              home: s.home,
              // uploaded GLBs stay out of the project file (their blobs live in
              // IndexedDB and can't travel), so their instances are filtered out
              furniture: resolveFurnitureSupports(s.furniture.filter((f) => !f.modelId.startsWith('upload:'))),
            },
            null,
            2,
          )
        },

        importProject: (json) => {
          let p: any
          try {
            p = JSON.parse(json)
          } catch {
            return '文件不是有效的 JSON Invalid JSON file'
          }
          if (p?.version !== PROJECT_FILE_VERSION)
            return '项目文件版本不支持 Unsupported project file version'
          if (p.wallMaterial !== undefined && !isWallSurface(p.wallMaterial)) return '墙面材质无效 Invalid wall material'
          if (p.wallColor !== undefined && !isWallColor(p.wallColor))
            return '墙体颜色无效 Invalid wall color'
          if (p.floorColor !== undefined && !isWallColor(p.floorColor))
            return '地板颜色无效 Invalid floor color'
          let architecturalHome: HomeDef | undefined
          if (p.home?.architecture !== undefined) {
            try { architecturalHome = canonicalArchitecturalHome(p.home) }
            catch (error) { return `建筑数据无效 Invalid architecture: ${error instanceof Error ? error.message : String(error)}` }
          }
          const rawRooms = architecturalHome?.rooms ?? p.home?.rooms
          if (!Array.isArray(rawRooms) || rawRooms.length === 0)
            return '项目文件没有房间 No rooms in project file'
          try { validateRoomFinishes(p.roomFinishes ?? {}, { rooms: rawRooms, openings: [] }) } catch (error) { return String(error) }
          // Keep stable IDs when possible; duplicate IDs must not couple unrelated edits.
          const ids = new Set<string>()
          const claimId = (value: unknown): string => {
            const id = typeof value === 'string' && value && !ids.has(value) ? value : uid()
            ids.add(id)
            return id
          }
          // rooms: validate rects, clamp dims, dedupe/keep ids, drop overlaps
          const idMap = new Map<string, string>() // file id → live id
          const rooms: RoomDef[] = []
          for (const r of rawRooms) {
            if (architecturalHome) {
              rooms.push(r)
              ids.add(r.id)
              idMap.set(r.id, r.id)
              continue
            }
            const rect = r?.rect
            if (!rect || ![rect.x, rect.z, rect.w, rect.d].every((v) => Number.isFinite(v))) continue
            const fileId = typeof r.id === 'string' && r.id ? r.id : ''
            const id = claimId(fileId)
            const room: RoomDef = {
              id,
              type: getRoomType(r.type).id,
              name:
                typeof r.name === 'string' && r.name
                  ? r.name
                  : getRoomType(r.type).label,
              rect: {
                x: round5cm(rect.x),
                z: round5cm(rect.z),
                w: clampDim(rect.w),
                d: clampDim(rect.d),
              },
              salt: Number.isFinite(r.salt) ? Math.max(0, Math.round(r.salt)) : 0,
              partitionHeight: Number.isFinite(r.partitionHeight)
                ? Math.max(0, round5cm(r.partitionHeight))
                : 0,
            }
            if (rooms.some((o) => roomsOverlap(room, o))) continue
            rooms.push(room)
            if (fileId && !idMap.has(fileId)) idMap.set(fileId, id)
          }
          if (rooms.length === 0) return '房间尺寸数据无效 Invalid room rect'
          const home: HomeDef = architecturalHome ?? { rooms, openings: [] }
          // openings: a/b resolved through the id map ('exterior' stays)
          for (const o of !architecturalHome && Array.isArray(p.home?.openings) ? p.home.openings : []) {
            if (!o || !['door', 'window', 'open'].includes(o.kind)) continue
            if (!['n', 's', 'e', 'w'].includes(o.side)) continue
            if (!Number.isFinite(o.offset) || !Number.isFinite(o.width)) continue
            const a = idMap.get(o.a)
            const b = o.b === 'exterior' ? 'exterior' : idMap.get(o.b)
            if (!a || !b) continue
            const next = fitOpening(home, {
              id: claimId(o.id),
              kind: o.kind,
              a,
              b,
              side: o.side,
              offset: o.offset,
              width: o.width,
              ...(o.fullHeight === true ? { fullHeight: true } : {}),
            })
            if (next) home.openings.push(next)
          }
          const fallbackRoom = rooms[0]
          let furniture: FurnitureInstance[] = []
          const furnitureIds = new Map<string, string>()
          for (const f of Array.isArray(p.furniture) ? p.furniture : []) {
            const def = f && getModel(f.modelId)
            if (!def) { if (f?.wallMount !== undefined) return '壁挂模型不存在'; continue }
            if ((architecturalHome || f.wallMount !== undefined) && !idMap.has(f.roomId)) return '家具所属空间不存在 Furniture space is missing'
            if (f.wallMount !== undefined && (!Array.isArray(f.position) || f.position.length !== 2 || !f.position.every(Number.isFinite) || !Number.isFinite(f.rotationY) || !Number.isFinite(f.scale) || f.scale <= 0)) return '壁挂家具参数无效 Invalid wall-mounted furniture'
            if (architecturalHome && (!Number.isFinite(f.scale) || f.scale <= 0)) return '家具缩放无效 Invalid furniture scale'
            const room = roomById(home, idMap.get(f.roomId) ?? '') ?? fallbackRoom
            const params = defaultParams(def)
            if (f.dimensions !== undefined && !validFurnitureDimensions(f.dimensions)) return '家具尺寸无效 Invalid furniture dimensions'
            for (const spec of def.params ?? []) {
              const value = f.params?.[spec.key]
              if (spec.kind === 'boolean' && typeof value === 'boolean') params[spec.key] = value
              if (spec.kind === 'number' && Number.isFinite(value)) {
                params[spec.key] = clamp(value, spec.min ?? -Infinity, spec.max ?? Infinity)
              }
            }
            const inst: FurnitureInstance = {
              id: claimId(f.id),
              roomId: room.id,
              modelId: def.id,
              label: def.name,
              position: [
                Number.isFinite(f.position?.[0]) ? f.position[0] : 0,
                Number.isFinite(f.position?.[1]) ? f.position[1] : 0,
              ],
              rotationY: Number.isFinite(f.rotationY) ? f.rotationY : 0,
              params,
              ...(f.dimensions ? { dimensions: f.dimensions } : {}),
              scale: architecturalHome ? f.scale : clamp(Number.isFinite(f.scale) ? f.scale : 1, 0.1, 2),
              ...(f.source === 'generated' || f.source === 'manual' ? { source: f.source } : {}),
              ...(typeof f.decor === 'boolean' ? { decor: f.decor } : {}),
              ...(typeof f.locked === 'boolean' ? { locked: f.locked } : {}),
              ...(f.light !== undefined ? { light: f.light } : {}),
              ...(f.wallMount !== undefined ? { wallMount: f.wallMount } : {}),
              ...(f.supportId !== undefined ? { supportId: f.supportId } : {}),
              ...(f.supportOffset !== undefined ? { supportOffset: f.supportOffset } : {}),
            }
            if (inst.light !== undefined && !validLampLight(inst.light)) return '灯光设置无效 Invalid lamp light'
            if (architecturalHome && inst.wallMount === undefined && !architecturalFurnitureFits(home, inst)) return '家具不在可用空间内 Furniture lies outside usable floor'
            inst.position = architecturalHome || inst.wallMount ? inst.position : clampedPosition(
              inst,
              inst.position[0],
              inst.position[1],
              room.rect.w,
              room.rect.d,
            )
            if (!furnitureIds.has(f.id)) furnitureIds.set(f.id, inst.id)
            furniture.push(inst)
          }
          if (p.wallHeight !== undefined && (!Number.isFinite(p.wallHeight) || p.wallHeight <= 0)) return '墙高无效 Invalid wall height'
          const wallHeight = p.wallHeight ?? get().wallHeight
          if (p.utilityRoutes !== undefined && !validUtilityRoutes(p.utilityRoutes, home)) return '水电线路数据无效 Invalid utility routes'
          try {
            for (const f of furniture) if (f.supportId !== undefined) {
              const host = furnitureIds.get(f.supportId)
              if (!host) return '叠放家具缺少对应台面'
              f.supportId = host
            }
            furniture = resolveFurnitureSupports(furniture, home, true)
            resolveWallFurniture(home, furniture, wallHeight)
          } catch (error) { return String(error) }
          set({
            wallHeight,
            utilityRoutes: p.utilityRoutes ?? [],
            seed: typeof p.seed === 'string' && p.seed.trim() ? p.seed.trim().toUpperCase() : randomSeed(),
            extras: Number.isFinite(p.extras) ? Math.max(0, Math.min(100, Math.round(p.extras))) : 50,
            wallMaterial: p.wallMaterial ?? 'toon',
            wallColor: p.wallColor ?? SHELL.wall,
            roomFinishes: Object.fromEntries(Object.entries(finishColors(p.roomFinishes ?? {})).flatMap(([id, f]) => idMap.has(id) ? [[idMap.get(id)!, f]] : [])),
            floorColor: p.floorColor ?? SHELL.floor,
            wallTexture: null,
            ceilingTexture: null,
            floorTexture: null,
            home,
            furniture,
            activeRoomId: rooms[0].id,
            selectedId: null,
            selectedOpeningId: null,
            structureNotice: home.architecture?.warnings.length ? `${home.architecture.warnings.length} 项提示见专业结构面板 Review notes in the structure panel` : null,
            planImageKey: null,
            planImageUrl: null,
          })
          return null
        },

        setExtras: (n) => {
          const extras = Math.max(0, Math.min(100, Math.round(n)))
          const s = get()
          if (extras === s.extras) return
          const furniture = s.home.rooms.flatMap((room) => {
            const preserved = s.furniture.filter((f) => f.roomId === room.id && (isPreserved(f) || !f.decor))
            return [...preserved, ...layoutForRoom({ seed: s.seed, extras, home: s.home }, room, preserved, true)]
          })
          set({ extras, furniture })
        },

        setMoveGrid: (n) => set({ moveGrid: Math.max(0.01, n) }),

        setProjection: (p) => set({ projection: p }),

        addFurniture: (modelId, at, dimensions) => {
          const def = getModel(modelId)
          if (!def || (dimensions && !validFurnitureDimensions(dimensions))) return false
          const s = get()
          const room = roomById(s.home, s.activeRoomId) ?? s.home.rooms[0]
          if (!room) return false
          const inst: FurnitureInstance = {
            id: uid(),
            roomId: room.id,
            modelId: def.id,
            label: def.name,
            position: [0, 0],
            rotationY: 0,
            params: defaultParams(def),
            scale: 1,
            source: 'manual',
          }
          // An explicit size is honoured exactly; only an untouched add is fitted to the room.
          if (dimensions) inst.dimensions = [...dimensions] as [number, number, number]
          if (at) {
            // An explicit drop point is honoured; everything else is placed on the first clear spot.
            inst.position = s.home.architecture ? [at[0], at[1]] : clampedPosition(inst, at[0], at[1], room.rect.w, room.rect.d)
          } else {
            let spot = addPosition(s.home, room, inst, s.furniture, s.wallHeight, true)
              ?? addPosition(s.home, room, inst, s.furniture, s.wallHeight, false)
            if (!spot && dimensions) {
              rawSet({ structureNotice: '此尺寸放不进当前房间，请调小长宽高或换一个房间 / This size does not fit this room' })
              return false
            }
            if (!spot) {
              // An oversized import is fitted into the room instead of being rejected by the floor check.
              const fitted = fitAddScale(s.home, room, inst, s.furniture, s.wallHeight)
              if (fitted) {
                inst.scale = fitted.scale
                spot = fitted
              } else if (s.home.architecture) {
                inst.position = findArchitecturalPosition(s.home, inst) ?? inst.position
              } else {
                inst.position = clampedPosition(inst, 0, 0, room.rect.w, room.rect.d)
              }
            }
            if (spot) {
              inst.position = spot.position
              inst.rotationY = spot.rotationY
            }
          }
          const patch: Partial<HGState> = { furniture: [...s.furniture, inst], selectedId: inst.id }
          if (inst.scale < 1) {
            patch.structureNotice = `模型超出可用空间，已等比缩小到 ${Math.round(inst.scale * 100)}% 放入房间（可在选中面板调整尺寸） / Scaled to ${Math.round(inst.scale * 100)}% to fit`
          }
          set(patch)
          return get().furniture.some((item) => item.id === inst.id)
        },

        placeOnFurniture: (id, supportId) => {
          const s = get(), item = s.furniture.find(f => f.id === id)
          if (!item) return false
          if ((item.supportId ?? null) === supportId) return true
          let next: FurnitureInstance = { ...withoutSupport(item), source: 'manual' }
          if (supportId === null) {
            const room = roomById(s.home, item.roomId)
            const spot = room && addPosition(s.home, room, next, s.furniture.filter(f => f !== item), s.wallHeight, true)
            if (!spot) { rawSet({ structureNotice: '房间内没有足够的空地' }); return false }
            next = { ...next, ...spot }
          } else {
            const host = s.furniture.find(f => f.id === supportId)
            if (!host) return false
            next = { ...next, supportId, position: [...host.position], rotationY: host.rotationY }
          }
          const furniture = s.furniture.map(f => f === item ? next : f.id === supportId ? { ...f, source: 'manual' as const } : f)
          try { resolveFurnitureSupports(furniture, s.home, true) } catch (error) {
            rawSet({ structureNotice: (error as Error).message }); return false
          }
          return set({ furniture, structureNotice: null })
        },

        removeFurniture: (id) => {
          const s = get()
          if (!s.furniture.some((f) => f.id === id)) return
          set({
            furniture: s.furniture.filter((f) => f.id !== id),
            selectedId: s.selectedId === id ? null : s.selectedId,
          })
        },

        duplicateFurniture: (id) => {
          const s = get()
          const src = s.furniture.find((f) => f.id === id)
          if (!src) return
          if (src.wallMount) { useWallMountDraft.getState().start(id, true); return }
          const room = roomById(s.home, src.roomId)
          if (!room) return
          const copy: FurnitureInstance = {
            ...withoutSupport(src),
            id: uid(),
            source: 'manual',
            params: { ...src.params },
            position: [src.position[0], src.position[1]],
          }
          copy.position = clampedPosition(
            copy,
            src.position[0] + 0.3,
            src.position[1] + 0.3,
            room.rect.w,
            room.rect.d,
          )
          set({ furniture: [...s.furniture, copy], selectedId: copy.id })
        },

        mountFurniture: (id, mount, copy = false) => {
          const s = get(), item = s.furniture.find(f => f.id === id)
          if (!item) return false
          const candidate = { ...withoutSupport(item), ...(copy ? { id: uid() } : {}), wallMount: mount, source: 'manual' as const }
          const pose = mountPose(s.home, candidate, s.wallHeight)
          if (!pose) { rawSet({ structureNotice: '此处不能安装，请避开门窗、墙角或调整高度' }); return false }
          if (!copy && JSON.stringify(pose) === JSON.stringify(item)) return true
          return set({ furniture: copy ? [...s.furniture, pose] : s.furniture.map(f => f.id === id ? pose : f), selectedId: pose.id })
        },

        unmountFurniture: (id) => {
          const s = get(), item = s.furniture.find(f => f.id === id), room = item && roomById(s.home, item.roomId)
          if (!item?.wallMount || !room) return false
          const { wallMount: _mount, ...candidate } = item
          const def = getModel(candidate.modelId)!, [w, d] = footprintOf(def, candidate.params, candidate.scale, candidate.dimensions)
          // Restoring a stand can increase depth; keep its back clear of the host wall.
          const outward = Math.max(0, (d - furnitureSize(item)[2]) / 2)
          candidate.position = [item.position[0] + Math.sin(item.rotationY) * outward, item.position[1] + Math.cos(item.rotationY) * outward]
          const inside = polygonContainsPolygon(roomPolygon(s.home, item.roomId), footprintPolygon([room.rect.x + candidate.position[0], room.rect.z + candidate.position[1]], w, d, candidate.rotationY))
          const all = s.furniture.map(f => f.id === id ? candidate : f)
          if (!inside || !architecturalFurnitureFits(s.home, candidate) || all.some(f => furnitureOverlaps(s.home, candidate, f, all, s.wallHeight) && !(candidate.modelId === 'builtin:tv' && f.modelId === 'builtin:tv-bench'))) {
            rawSet({ structureNotice: '当前位置无法落地，请重新选墙或移开下方家具' }); return false
          }
          return set({ furniture: all, structureNotice: null })
        },

        swapModel: (id, newModelId) => {
          const def = getModel(newModelId)
          if (!def) return
          const s = get()
          if (s.furniture.find(f => f.id === id)?.wallMount && !canWallMount(newModelId)) {
            rawSet({ structureNotice: '该模型不支持壁挂，请先取消壁挂' }); return
          }
          if (!s.furniture.some((f) => f.id === id)) return
          set({
            furniture: s.furniture.map((f) =>
              f.id === id
                ? reclampInstance(
                    { ...f, source: 'manual', modelId: def.id, label: def.name, params: defaultParams(def) },
                    s.home,
                  )
                : f,
            ),
            lastSwapId: newModelId,
          })
        },

        moveFurniture: (id, x, z) => {
          const s = get()
          const item = s.furniture.find((f) => f.id === id)
          const room = item && roomById(s.home, item.roomId)
          if (!item || !room) return
          if (item.supportId) {
            const host = s.furniture.find(f => f.id === item.supportId)
            if (!host || !Number.isFinite(x) || !Number.isFinite(z)) return
            const supportOffset = supportOffsetAt(host, x, z)
            if (supportOffset.every((v,i) => Math.abs(v - (item.supportOffset?.[i] ?? 0)) < 1e-9)) return
            set({ furniture: s.furniture.map(f => f === item ? { ...f, supportOffset, source: 'manual' } : f) })
            return
          }
          if (item.wallMount) {
            const surface = mountSurfaces(s.home, item.roomId, s.wallHeight).find(surface => {
              const mounted = mountAt(surface, item, [room.rect.x + x, item.wallMount!.bottom, room.rect.z + z], true)
              return JSON.stringify(mounted.host) === JSON.stringify(item.wallMount!.host) && surface.side === item.wallMount!.side && mounted.offset >= surface.from && mounted.offset <= surface.to
            })
            if (surface) s.mountFurniture(id, mountAt(surface, item, [room.rect.x + x, 0, room.rect.z + z], true))
            return
          }
          const position: [number, number] = s.home.architecture ? [x, z] : clampedPosition(item, x, z, room.rect.w, room.rect.d)
          if (position[0] === item.position[0] && position[1] === item.position[1]) return
          set({ furniture: s.furniture.map((f) => f.id === id ? { ...f, source: 'manual', position } : f) })
        },

        alignFurniture: (id, targetId, alignment) => {
          const s = get(), item = s.furniture.find(f => f.id === id)
          const room = item && roomById(s.home, item.roomId)
          if (!item || !room || item.wallMount || item.supportId) return
          const target = targetId === null ? undefined : s.furniture.find(f => f.id === targetId)
          if (targetId !== null && (!target || target.id === id || target.roomId !== item.roomId || target.wallMount)) return
          // Room centering uses its plan axes; irregular outlines still require a legal placement.
          if (!target && alignment !== 'centerX' && alignment !== 'centerZ') return
          const bounds = (f: FurnitureInstance) => {
            const [w, d] = footprintOf(getModel(f.modelId)!, f.params, f.scale, f.dimensions)
            return boxAt(...f.position, w, d, f.rotationY)
          }
          const own = bounds(item), reference = target ? bounds(target) : { x: 0, z: 0, w: room.rect.w, d: room.rect.d }
          const position: [number, number] = [...item.position]
          switch (alignment) {
            case 'left': position[0] = reference.x - reference.w / 2 + own.w / 2; break
            case 'centerX': position[0] = reference.x; break
            case 'right': position[0] = reference.x + reference.w / 2 - own.w / 2; break
            case 'top': position[1] = reference.z - reference.d / 2 + own.d / 2; break
            case 'centerZ': position[1] = reference.z; break
            case 'bottom': position[1] = reference.z + reference.d / 2 - own.d / 2; break
            default: return
          }
          if (position.every((v, i) => Math.abs(v - item.position[i]) < 1e-8)) return
          const candidate: FurnitureInstance = { ...item, position, source: 'manual' }
          const [w, d] = footprintOf(getModel(item.modelId)!, item.params, item.scale, item.dimensions)
          const holes = !s.home.architecture && room.partitionHeight > 0
            ? [footprintPolygon([room.rect.x - room.rect.w * .3, room.rect.z - room.rect.d * .15], room.rect.w * .4, WALL_T, 0)] : []
          if (!polygonContainsPolygon(roomPolygon(s.home, item.roomId), footprintPolygon([room.rect.x + position[0], room.rect.z + position[1]], w, d, item.rotationY), holes)
            || !architecturalFurnitureFits(s.home, candidate)) {
            rawSet({ structureNotice: '此对齐位置超出可用空间或碰到墙体、门区，请换一个参照或方向' }); return
          }
          set({ furniture: s.furniture.map(f => f.id === id ? candidate : f) })
        },

        rotateFurniture: (id, rotationY) => {
          const s = get()
          const item = s.furniture.find((f) => f.id === id)
          if (!item || item.wallMount || item.rotationY === rotationY) return
          set({
            furniture: s.furniture.map((f) => {
              if (f.supportId === id) return { ...f, rotationY: f.rotationY + rotationY - item.rotationY }
              if (f.id !== id) return f
              const room = roomById(s.home, f.roomId)
              if (!room) return f
              const next: FurnitureInstance = { ...f, source: 'manual', rotationY }
              next.position = s.home.architecture ? f.position : clampedPosition(
                next,
                f.position[0],
                f.position[1],
                room.rect.w,
                room.rect.d,
              )
              return next
            }),
          })
        },

        nudgeFurniture: (id, dx, dz) => {
          const s = get()
          const f = s.furniture.find((it) => it.id === id)
          if (!f) return
          get().moveFurniture(id, f.position[0] + dx, f.position[1] + dz)
        },

        setFurnitureLocked: (id, locked) => {
          const s = get()
          const item = s.furniture.find((f) => f.id === id)
          if (!item || item.wallMount || isPreserved(item) === locked) return
          set({ furniture: s.furniture.map((f) => f.id === id ? { ...f, locked, ...(locked ? {} : { source: 'generated' as const }) } : f) })
        },

        setLampLight: (id, light) => {
          const s = get(), item = s.furniture.find(f => f.id === id)
          if (!item || !supportsLampLight(item.modelId) || !validLampLight(light) || JSON.stringify(item.light) === JSON.stringify(light)) return
          set({ furniture: s.furniture.map(f => f.id === id ? { ...f, light: { ...light }, source: 'manual' } : f) })
        },
        setFurnitureDimensions: (id, dimensions) => {
          const s = get(), item = s.furniture.find(f => f.id === id)
          if (!item || !validFurnitureDimensions(dimensions) || JSON.stringify(item.dimensions) === JSON.stringify(dimensions)) return
          const candidate = { ...item, dimensions: [...dimensions] as [number, number, number], source: 'manual' as const }
          if (!item.wallMount) {
            const room = roomById(s.home, item.roomId)!
            const [w,d] = footprintOf(getModel(item.modelId)!, item.params, item.scale, dimensions)
            const holes = !s.home.architecture && room.partitionHeight > 0
              ? [footprintPolygon([room.rect.x-room.rect.w*.3,room.rect.z-room.rect.d*.15],room.rect.w*.4,WALL_T,0)] : []
            if (!polygonContainsPolygon(roomPolygon(s.home,item.roomId), footprintPolygon([room.rect.x+item.position[0],room.rect.z+item.position[1]],w,d,item.rotationY), holes) || !architecturalFurnitureFits(s.home,candidate)) {
              rawSet({ structureNotice: '此尺寸超出可用空间，请先移动家具或减小尺寸' }); return
            }
          }
          set({ furniture: s.furniture.map(f => f.id === id ? candidate : f) })
        },
        setScale: (id, scale) => {
          if (!Number.isFinite(scale)) return
          const s = get()
          const nextScale = clamp(scale, 0.1, 2)
          const item = s.furniture.find((f) => f.id === id)
          if (!item || item.scale === nextScale) return
          set({
            furniture: s.furniture.map((f) =>
              f.id === id ? reclampInstance({ ...f, source: 'manual', scale: nextScale }, s.home) : f,
            ),
          })
        },

        setParam: (id, key, value) => {
          const s = get()
          const item = s.furniture.find((f) => f.id === id)
          if (!item || item.params[key] === value) return
          set({
            furniture: s.furniture.map((f) =>
              f.id === id
                ? reclampInstance({ ...f, source: 'manual', params: { ...f.params, [key]: value } }, s.home)
                : f,
            ),
          })
        },

        resetShape: (id) => {
          const s = get()
          const item = s.furniture.find((f) => f.id === id)
          const def = item && getModel(item.modelId)
          if (!item || !def) return
          const params = defaultParams(def)
          if (!item.dimensions && item.scale === 1 && Object.keys(item.params).length === Object.keys(params).length &&
            Object.entries(params).every(([key, value]) => item.params[key] === value)) return
          set({
            furniture: s.furniture.map((f) => f.id === id
              ? reclampInstance({ ...f, source: 'manual', params, scale: 1, dimensions: undefined }, s.home) : f),
          })
        },

        select: (id) => set({ selectedId: id }),

        addUpload: (def) => {
          def = migrateUploadWallMount(def)
          registerUpload(def)
          const s = get()
          if (s.uploads.some((u) => u.id === def.id)) return
          set({ uploads: [...s.uploads, def] })
        },

        setUploadWallMount: (id, config) => {
          const s = get(), model = s.uploads.find(def => def.id === id)
          if (!model || !validUploadWallMount(config)) return false
          if (JSON.stringify(model.wallMountConfig ?? null) === JSON.stringify(config)) return true
          if ([...s.furniture, ...currentDesigns(s).flatMap(d => d.scene.furniture)].some(f => f.modelId === id && f.wallMount)) {
            rawSet({ structureNotice: '此模型仍有壁挂实例（含其他装修方案），请先取消壁挂再修改设置' })
            return false
          }
          history.end()
          useWallMountDraft.getState().stop()
          return set({ uploads: s.uploads.map(def => def.id === id ? { ...def, wallMountConfig: config ? { turn: config.turn, size: [...config.size] } : null } : def) })
        },

        removeUpload: (id) => {
          // Blob deletion is outside scene history: do not restore dangling models.
          const s = get()
          if (!s.uploads.some((u) => u.id === id)) return
          history.clear()
          unregisterUpload(id)
          const removedIds = new Set(
            s.furniture.filter((f) => f.modelId === id).map((f) => f.id),
          )
          rawSet({
            ...history.flags(),
            uploads: s.uploads.filter((u) => u.id !== id),
            designs: currentDesigns(s).map(d => ({ ...d, scene: { ...d.scene, furniture: resolveFurnitureSupports(d.scene.furniture.filter(f => f.modelId !== id)) } })),
            furniture: resolveFurnitureSupports(s.furniture.filter(f => f.modelId !== id)),
            selectedId: s.selectedId && removedIds.has(s.selectedId) ? null : s.selectedId,
          })
        },
      }
    },
    {
      name: 'openhome3d',
      version: 2,
      partialize: (s): Persisted => ({
        utilityRoutes: s.utilityRoutes,
        designs: currentDesigns(s),
        activeDesignId: s.activeDesignId,
        wallTexture: s.wallTexture,
        roomFinishes: s.roomFinishes,
        ceilingTexture: s.ceilingTexture,
        floorTexture: s.floorTexture,
        home: s.home,
        seed: s.seed,
        wallHeight: s.wallHeight,
        wallMaterial: s.wallMaterial,
        wallColor: s.wallColor,
        floorColor: s.floorColor,
        cutawayWalls: s.cutawayWalls,
        floorSlab: s.floorSlab,
        windows: s.windows,
        doorLeaves: s.doorLeaves,
        showFurniture: s.showFurniture,
        extras: s.extras,
        moveGrid: s.moveGrid,
        projection: s.projection,
        furniture: s.furniture,
        uploads: s.uploads,
        planImageKey: s.planImageKey,
      }),
      migrate: (persisted, version): Persisted => {
        // v1 → v2: same HomeDef shape (single room in an array); the only new
        // persisted field is planImageKey. Pure pass-through.
        if (version < 2) return { ...((persisted ?? {}) as Persisted), planImageKey: null }
        return persisted as Persisted
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          if (!validUtilityRoutes(state.utilityRoutes, state.home)) state.utilityRoutes = []
          for (const design of state.designs) {
            if (!validUtilityRoutes(design.scene.utilityRoutes, design.scene.home)) design.scene.utilityRoutes = []
          }
          try { validateRoomFinishes(state.roomFinishes ?? {}, state.home) } catch { state.roomFinishes = {} }
          state.roomFinishes ??= {}
        }
        if (state && !validWallTexture(state.wallTexture)) state.wallTexture = null
        if (state && !validWallTexture(state.ceilingTexture)) state.ceilingTexture = null
        if (state && !validWallTexture(state.floorTexture)) state.floorTexture = null
        if (state && !isWallSurface(state.wallMaterial)) state.wallMaterial = 'toon'
        if (state && !isWallColor(state.wallColor)) state.wallColor = SHELL.wall
        if (state && !isWallColor(state.floorColor)) state.floorColor = SHELL.floor
        // restored uploads are metadata-only in storage; re-register them in the live registry
        if (state) state.uploads = state.uploads.map(migrateUploadWallMount)
        state?.uploads.forEach((u) => registerUpload(u))
        if (state?.planImageKey) void state.restorePlanImage().catch(() => {})
        if (state) state.home = state.home.architecture ? canonicalArchitecturalHome(state.home) : reconcileOpenings(state.home).home
        // activeRoomId is not persisted: fall back to the first room
        if (state && !state.home.rooms.some((r) => r.id === state.activeRoomId)) {
          state.activeRoomId = state.home.rooms[0]?.id ?? ''
        }
      },
    },
  ),
)

export type { FurnitureInstance, ModelDef } from '../models/registry'

// dev-only debug handle (used by scripts/smoke-ui.mjs to drive deterministic states)
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __store: typeof useStore }).__store = useStore
}

import { get, keys, setMany } from 'idb-keyval'
import { getModel, migrateUploadWallMount, validUploadWallMount, validFurnitureDimensions, type ModelDef } from '../models/registry'
import { useStore, type CompleteProjectState } from '../state/store'
import { roomsOverlap, validateOpening } from '../state/home'
import { ROOM_TYPES } from '../gen/roomTypes'
import { MODEL_BLOB_KEY } from '../three/runtime'
import { loadPlanImage } from './planImage'
import { uid } from './prng'
import { isWallColor, SHELL } from '../models/palette'
import { loadWallTexture, readWallTextureImage, rememberWallTexture, validTextureWidth, WALL_TEXTURE_PREFIX, type WallTextureImage } from './wallTexture'
import { architecturalFurnitureFits, canonicalArchitecturalHome } from '../gen/architecturalFurniture'
import { resolveWallFurniture } from '../gen/wallMount'
import { resolveFurnitureSupports } from '../gen/furnitureSupport'
import { validateRoomFinishes, finishColors, isWallSurface, type RoomFinish, type RoomFinishes } from '../state/roomFinishes'
import { currentDesigns, designScene, type DesignVariant } from '../state/designs'
import { validUtilityRoutes } from '../state/utilityRoutes'
import { validLampLight } from '../models/lampLight'

const FORMAT = 'home3d-cartoon'
const VERSION = 1
interface PackedModel { def: ModelDef; data: string }
interface PackedPhoto { owner: 'instance' | 'model'; id: string; index: number; data: string }
interface ProjectPackage {
  format: typeof FORMAT
  version: typeof VERSION
  scene: Omit<CompleteProjectState, 'uploads' | 'wallTexture' | 'floorTexture' | 'ceilingTexture'>
  ceilingTexture?: { image: string; widthM: number } | null
  floorTexture?: { image: string; widthM: number } | null
  wallTexture?: { image: string; widthM: number } | null
  roomFinishes?: Record<string, Omit<RoomFinish, 'wallTexture' | 'floorTexture' | 'ceilingTexture'> & {
    wallTexture?: { image: string; widthM: number } | null
    ceilingTexture?: { image: string; widthM: number } | null
    floorTexture?: { image: string; widthM: number } | null
  }>
  models: PackedModel[]
  photos: PackedPhoto[]
  designs?: { activeId: string; items: (PackedDesign & { id: string; name: string })[] }
}
type PackedDesign = Pick<ProjectPackage, 'scene' | 'wallTexture' | 'floorTexture' | 'ceilingTexture' | 'roomFinishes'>

function requireValue(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(`工程包无效 Invalid project package: ${message}`)
}
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const imageUrl = (value: unknown): value is string => typeof value === 'string' && /^data:image\/([a-zA-Z0-9.+-]+);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)

function blobData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('无法读取项目资源 Cannot read project asset'))
    reader.readAsDataURL(blob)
  })
}

function dataBlob(data: string): Blob {
  const match = /^data:([^;,]*);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data)
  requireValue(match, 'asset encoding')
  const bytes = Uint8Array.from(atob(match[2]), character => character.charCodeAt(0))
  return new Blob([bytes], { type: match[1] || 'application/octet-stream' })
}

/** Select file fields explicitly so input JSON cannot overwrite store actions. */
function sceneFields(s: ProjectPackage['scene']) {
  return {
    home: s.home, seed: s.seed, furniture: s.furniture, extras: s.extras,
    wallHeight: s.wallHeight, cutawayWalls: s.cutawayWalls, floorSlab: s.floorSlab,
    wallMaterial: s.wallMaterial ?? 'toon',
    wallColor: s.wallColor ?? SHELL.wall,
    floorColor: s.floorColor ?? SHELL.floor,
    roomFinishes: finishColors(s.roomFinishes ?? {}),
    utilityRoutes: s.utilityRoutes ?? [],
    windows: s.windows, doorLeaves: s.doorLeaves, showFurniture: s.showFurniture,
    projection: s.projection, moveGrid: s.moveGrid, planImageUrl: s.planImageUrl,
  }
}

/** Snapshot only resources actually referenced by this scene, not the whole browser library. */
export async function exportCompleteProject(): Promise<string> {
  const s = useStore.getState()
  const variants = currentDesigns(s)
  const allFurniture = [...s.furniture, ...variants.flatMap(d => d.scene.furniture)]
  const usedModels = new Set(allFurniture.map(f => f.modelId))
  const usedInstances = new Set(allFurniture.map(f => f.id))
  const uploads = s.uploads.filter(def => usedModels.has(def.id))
  const models = await Promise.all(uploads.map(async def => {
    const blob = await get<Blob>(MODEL_BLOB_KEY(def.id))
    requireValue(blob instanceof Blob, `模型资源缺失 Missing model: ${def.name}`)
    return { def, data: await blobData(blob) }
  }))
  for (const id of usedModels) {
    requireValue(!id.startsWith('upload:') || uploads.some(def => def.id === id), `model metadata: ${id}`)
  }
  const photos: PackedPhoto[] = []
  for (const key of await keys()) {
    if (typeof key !== 'string' || !key.startsWith('refphoto:')) continue
    const match = /^refphoto:(.+):(\d+)$/.exec(key)
    if (!match) continue
    const id = match[1]
    const owner = usedInstances.has(id) ? 'instance' : usedModels.has(id) ? 'model' : null
    if (!owner) continue
    const blob = await get<Blob>(key)
    requireValue(blob instanceof Blob, `参考照片缺失 Missing reference: ${key}`)
    photos.push({ owner, id, index: Number(match[2]), data: await blobData(blob) })
  }
  const planImageUrl = s.planImageKey ? s.planImageUrl ?? await loadPlanImage() ?? null : null
  requireValue(!s.planImageKey || planImageUrl, '户型原图缺失 Missing floor-plan image')
  const current = await packDesign({ ...s, planImageUrl })
  const designs = s.activeDesignId && variants.length ? { activeId: s.activeDesignId,
    items: await Promise.all(variants.map(async d => ({ id: d.id, name: d.name,
      ...await packDesign({ ...s, ...d.scene, planImageUrl: null }) }))) } : undefined
  return JSON.stringify({ format: FORMAT, version: VERSION, ...current, models, photos, ...(designs ? { designs } : {}) } satisfies ProjectPackage)
}

async function packDesign(s: CompleteProjectState): Promise<PackedDesign> {
  const scene = sceneFields(s)
  const wallTexture = s.wallTexture ? { image: (await loadWallTexture(s.wallTexture.key)).data, widthM: s.wallTexture.widthM } : null
  const ceilingTexture = s.ceilingTexture ? { image: (await loadWallTexture(s.ceilingTexture.key)).data, widthM: s.ceilingTexture.widthM } : null
  const floorTexture = s.floorTexture ? { image: (await loadWallTexture(s.floorTexture.key)).data, widthM: s.floorTexture.widthM } : null
  const roomFinishes: ProjectPackage['roomFinishes'] = {}
  for (const [id, f] of Object.entries(s.roomFinishes ?? {})) {
    const packed: NonNullable<ProjectPackage['roomFinishes']>[string] = { ...finishColors({ [id]: f })[id] }
    for (const field of ['wallTexture', 'floorTexture', 'ceilingTexture'] as const) {
      const ref = f[field]
      if (ref !== undefined) packed[field] = ref ? { image: (await loadWallTexture(ref.key)).data, widthM: ref.widthM } : null
    }
    roomFinishes[id] = packed
  }
  return { scene, wallTexture, floorTexture, ceilingTexture, roomFinishes }
}

/** Reject incomplete packages before writing any assets or replacing the current scene. */
function parsePackage(p: ProjectPackage): ProjectPackage {
  requireValue(p?.format === FORMAT && p.version === VERSION, 'unsupported format/version')
  requireValue(p.ceilingTexture == null || typeof p.ceilingTexture === 'object' && validTextureWidth(p.ceilingTexture.widthM) && typeof p.ceilingTexture.image === 'string', 'ceiling texture')
  requireValue(p.floorTexture == null || typeof p.floorTexture === 'object' && validTextureWidth(p.floorTexture.widthM) && typeof p.floorTexture.image === 'string', 'floor texture')
  requireValue(p.wallTexture == null || typeof p.wallTexture === 'object' && validTextureWidth(p.wallTexture.widthM) && typeof p.wallTexture.image === 'string', 'wall texture')
  const s = p.scene
  requireValue(s && text(s.seed) && finite(s.extras) && s.extras >= 0 && s.extras <= 100, 'scene settings')
  requireValue(positive(s.wallHeight) && positive(s.moveGrid) && ['isometric', 'perspective'].includes(s.projection), 'shell/camera settings')
  requireValue(s.wallMaterial === undefined || isWallSurface(s.wallMaterial), 'wall material')
  requireValue(s.wallColor === undefined || isWallColor(s.wallColor), 'wall color')
  requireValue(s.floorColor === undefined || isWallColor(s.floorColor), 'floor color')
  requireValue(['cutawayWalls', 'floorSlab', 'windows', 'doorLeaves', 'showFurniture'].every(key => typeof s[key as keyof typeof s] === 'boolean'), 'display settings')
  requireValue(s.planImageUrl === null || imageUrl(s.planImageUrl), 'floor-plan image')
  if (s.home?.architecture !== undefined) s.home = canonicalArchitecturalHome(s.home)
  requireValue(Array.isArray(s.home?.rooms) && s.home.rooms.length && Array.isArray(s.home.openings) && Array.isArray(s.furniture), 'scene collections')
  requireValue(s.utilityRoutes === undefined || validUtilityRoutes(s.utilityRoutes, s.home), 'utility routes')
  const roomIds = new Set<string>()
  for (const room of s.home.rooms) {
    requireValue(room && text(room.id) && !roomIds.has(room.id) && text(room.name) && ROOM_TYPES.some(type => type.id === room.type), 'room identity/type')
    requireValue(room.rect && finite(room.rect.x) && finite(room.rect.z) && positive(room.rect.w) && positive(room.rect.d) && finite(room.salt) && finite(room.partitionHeight) && room.partitionHeight >= 0, 'room geometry')
    requireValue(s.home.architecture || !s.home.rooms.some(other => other !== room && roomsOverlap(room, other)), 'overlapping rooms')
    roomIds.add(room.id)
  }
  const openingIds = new Set<string>()
  for (const opening of s.home.openings) {
    requireValue(opening && text(opening.id) && !openingIds.has(opening.id) && ['door', 'window', 'open'].includes(opening.kind) && ['n', 's', 'e', 'w'].includes(opening.side), 'opening identity/type')
    requireValue(finite(opening.offset) && positive(opening.width) && validateOpening(s.home, opening), 'opening wall connection')
    openingIds.add(opening.id)
  }
  requireValue(Array.isArray(p.models) && Array.isArray(p.photos), 'asset collections')
  const modelIds = new Set<string>()
  for (const model of p.models) {
    const def = model?.def
    requireValue(def && text(def.id) && def.id.startsWith('upload:') && !modelIds.has(def.id) && def.kind === 'upload' && def.brand === 'MY UPLOADS' && text(def.name), 'upload metadata')
    requireValue(['BEDS', 'SEATING', 'LIGHTING', 'TABLES', 'STORAGE', 'KITCHEN', 'BATHROOM', 'DECOR', 'OTHER'].includes(def.type), 'upload type')
    requireValue(Array.isArray(def.footprint) && def.footprint.length === 2 && def.footprint.every(positive) && (def.height === undefined || positive(def.height)), 'upload dimensions')
    requireValue(def.mount === undefined || ['floor', 'wall', 'ceiling'].includes(def.mount), 'upload mount')
    requireValue(def.wallMountConfig === undefined || validUploadWallMount(def.wallMountConfig), 'upload wall mount configuration')
    model.def = migrateUploadWallMount(def)
    requireValue(text(model.data), 'model data')
    modelIds.add(def.id)
  }
  const instanceIds = new Set<string>()
  const usedModels = new Set<string>()
  for (const f of s.furniture) {
    requireValue(f?.dimensions === undefined || validFurnitureDimensions(f.dimensions), 'furniture dimensions')
    requireValue(f?.light === undefined || validLampLight(f.light), 'lamp light settings')
    requireValue(f && text(f.id) && !instanceIds.has(f.id) && roomIds.has(f.roomId) && text(f.label) && (modelIds.has(f.modelId) || getModel(f.modelId)?.kind !== 'upload' && getModel(f.modelId)), 'furniture references')
    requireValue(Array.isArray(f.position) && f.position.length === 2 && f.position.every(finite) && finite(f.rotationY) && positive(f.scale), 'furniture pose')
    requireValue(f.params && typeof f.params === 'object' && !Array.isArray(f.params) && Object.values(f.params).every(value => typeof value === 'boolean' || finite(value)), 'furniture parameters')
    requireValue(f.source === undefined || ['manual', 'generated'].includes(f.source), 'furniture source')
    requireValue((f.locked === undefined || typeof f.locked === 'boolean') && (f.decor === undefined || typeof f.decor === 'boolean'), 'furniture flags')
    requireValue(f.wallMount !== undefined || architecturalFurnitureFits(s.home, f, p.models.find(model => model.def.id === f.modelId)?.def ?? getModel(f.modelId)), 'furniture outside usable floor')
    instanceIds.add(f.id)
    usedModels.add(f.modelId)
  }
  const photoIds = new Set<string>()
  const models = p.models.map(m => m.def)
  s.furniture = resolveFurnitureSupports(s.furniture, s.home, true, models)
  s.furniture = resolveWallFurniture(s.home, s.furniture, s.wallHeight, models)
  if (p.designs !== undefined) {
    requireValue(p.designs && Array.isArray(p.designs.items) && p.designs.items.length > 0 && text(p.designs.activeId), 'design collection')
    const ids = new Set<string>(), names = new Set<string>()
    for (const design of p.designs.items) {
      requireValue(design && text(design.id) && !ids.has(design.id) && typeof design.name === 'string' && design.name.trim().length > 0 && design.name.length <= 40 && !names.has(design.name), 'design identity/name')
      ids.add(design.id); names.add(design.name)
      // Reuse the same scene validation; variants cannot recursively contain more variants.
      const validated = parsePackage({ format: FORMAT, version: VERSION, scene: design.scene, wallTexture: design.wallTexture,
        ceilingTexture: design.ceilingTexture, floorTexture: design.floorTexture, roomFinishes: design.roomFinishes, models: p.models, photos: [] })
      design.scene = validated.scene
      for (const f of design.scene.furniture) { instanceIds.add(f.id); usedModels.add(f.modelId) }
    }
    requireValue(ids.has(p.designs.activeId), 'active design')
  }
  for (const photo of p.photos) {
    requireValue(photo && (photo.owner === 'instance' ? instanceIds.has(photo.id) : photo.owner === 'model' && usedModels.has(photo.id)) && Number.isInteger(photo.index) && photo.index >= 0 && imageUrl(photo.data), 'reference photo')
    const key = `${photo.owner}:${photo.id}:${photo.index}`
    requireValue(!photoIds.has(key), 'duplicate reference photo')
    photoIds.add(key)
  }
  return p
}

/** New asset/instance IDs keep existing browser resources and undo snapshots intact. */
export async function importCompleteProject(json: string): Promise<void> {
  const p = parsePackage(JSON.parse(json))
  const allFurniture = [...p.scene.furniture, ...(p.designs?.items.flatMap(d => d.scene.furniture) ?? [])]
  const modelIds = new Map(p.models.map(model => [model.def.id, `upload:${uid()}`]))
  const instanceIds = new Map([...new Set(allFurniture.map(f => f.id))].map(id => [id, uid()]))
  const entries: [IDBValidKey, Blob | string][] = []
  const images = new Map<string, WallTextureImage>()
  const unpackDesign = async (packed: PackedDesign) => {
    const { wallTexture, floorTexture, ceilingTexture, roomFinishes } = await unpackFinishes(packed, entries, images)
    return { ...sceneFields(packed.scene), roomFinishes, wallTexture, floorTexture, ceilingTexture,
      furniture: packed.scene.furniture.map(f => ({ ...f, id: instanceIds.get(f.id)!, modelId: modelIds.get(f.modelId) ?? f.modelId,
        ...(f.supportId ? { supportId: instanceIds.get(f.supportId)! } : {}) })) }
  }
  const current = await unpackDesign(p)
  const designs: DesignVariant[] = []
  for (const d of p.designs?.items ?? []) designs.push({ id: d.id, name: d.name, scene: designScene(await unpackDesign(d)) })
  const uploads: ModelDef[] = []
  for (const model of p.models) {
    const id = modelIds.get(model.def.id)!
    const blob = dataBlob(model.data)
    const header = new DataView(await blob.slice(0, 12).arrayBuffer())
    requireValue(header.byteLength === 12 && header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 && header.getUint32(8, true) === blob.size, 'GLB header')
    uploads.push({ id, name: model.def.name, kind: 'upload', brand: 'MY UPLOADS', type: model.def.type, footprint: model.def.footprint, height: model.def.height, mount: model.def.mount, wallMountConfig: model.def.wallMountConfig })
    entries.push([MODEL_BLOB_KEY(id), blob])
  }
  // One remap across all variants preserves shared instance/model reference photos.
  for (const photo of p.photos) {
    const blob = dataBlob(photo.data)
    if (photo.owner === 'model' && modelIds.has(photo.id)) {
      entries.push([`refphoto:${modelIds.get(photo.id)!}:${photo.index}`, blob])
      continue
    }
    const owners = photo.owner === 'instance' ? [photo.id] : [...new Set(allFurniture.filter(f => f.modelId === photo.id).map(f => f.id))]
    for (const owner of owners) {
      const prefix = `refphoto:${instanceIds.get(owner)!}:`
      let index = photo.index
      while (entries.some(([key]) => key === `${prefix}${index}`)) index++
      entries.push([`${prefix}${index}`, blob])
    }
  }
  await setMany(entries)
  images.forEach((image, key) => rememberWallTexture(key, image))
  useStore.getState().restoreCompleteProject({ ...current, designs, activeDesignId: p.designs?.activeId ?? null, uploads })
}

async function unpackFinishes(p: PackedDesign, entries: [IDBValidKey, Blob | string][], images: Map<string, WallTextureImage>) {
  const textureImage = p.wallTexture ? await readWallTextureImage(p.wallTexture.image) : null
  const ceilingImage = p.ceilingTexture ? await readWallTextureImage(p.ceilingTexture.image) : null
  const ceilingTexture = p.ceilingTexture ? { key: `${WALL_TEXTURE_PREFIX}${uid()}`, widthM: p.ceilingTexture.widthM } : null
  const floorImage = p.floorTexture ? await readWallTextureImage(p.floorTexture.image) : null
  const floorTexture = p.floorTexture ? { key: `${WALL_TEXTURE_PREFIX}${uid()}`, widthM: p.floorTexture.widthM } : null
  const wallTexture = p.wallTexture ? { key: `${WALL_TEXTURE_PREFIX}${uid()}`, widthM: p.wallTexture.widthM } : null
  const roomFinishes: RoomFinishes = {}
  requireValue(p.roomFinishes === undefined || p.roomFinishes && typeof p.roomFinishes === 'object' && !Array.isArray(p.roomFinishes), 'room finishes')
  for (const [id, packed] of Object.entries(p.roomFinishes ?? {})) {
    requireValue(packed && typeof packed === 'object' && !Array.isArray(packed), 'room finish')
    const finish = { ...packed } as RoomFinish
    for (const field of ['wallTexture', 'floorTexture', 'ceilingTexture'] as const) {
      const ref = packed[field]
      if (ref != null) {
        requireValue(validTextureWidth(ref.widthM), 'room texture width')
        const image = await readWallTextureImage(ref.image), key = `${WALL_TEXTURE_PREFIX}${uid()}`
        entries.push([key, image.data]); images.set(key, image); finish[field] = { key, widthM: ref.widthM }
      }
    }
    roomFinishes[id] = finish
  }
  validateRoomFinishes(roomFinishes, p.scene.home)
  if (ceilingTexture && ceilingImage) { entries.push([ceilingTexture.key, ceilingImage.data]); images.set(ceilingTexture.key, ceilingImage) }
  if (floorTexture && floorImage) { entries.push([floorTexture.key, floorImage.data]); images.set(floorTexture.key, floorImage) }
  if (wallTexture && textureImage) { entries.push([wallTexture.key, textureImage.data]); images.set(wallTexture.key, textureImage) }
  return { roomFinishes, wallTexture, floorTexture, ceilingTexture }
}

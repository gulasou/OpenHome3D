import * as React from 'react'
import type { FurnitureInstance, ModelDef } from '../models/registry'

const LABELS = {
  bed: '床', sofa: '沙发', armchair: '扶手椅', chair: '椅子', stool: '凳子',
  table: '桌几', roundTable: '圆桌', desk: '书桌', cabinet: '柜体', shelf: '置物架',
  sink: '水槽', toilet: '马桶', bathtub: '浴缸', shower: '淋浴', stove: '灶台',
  fridge: '冰箱', washer: '洗衣机', lamp: '灯具', plant: '植物', rug: '地毯', tv: '电视', generic: '通用图例',
}
type SymbolKind = keyof typeof LABELS
const BUILTINS: Record<string, SymbolKind> = {
  sofa: 'sofa', armchair: 'armchair', chair: 'chair', stool: 'stool', bed: 'bed',
  'coffee-table': 'table', 'side-table': 'table', 'dining-table': 'table', desk: 'desk',
  wardrobe: 'cabinet', 'tv-bench': 'cabinet', shelf: 'shelf', tv: 'tv',
  'floor-lamp': 'lamp', 'table-lamp': 'lamp', pendant: 'lamp', plant: 'plant', rug: 'rug',
}

/** Category gates keep names such as "Cabinet Bed" from becoming beds. */
export function planSymbolFor(model: ModelDef): SymbolKind {
  if (model.id.startsWith('builtin:') && BUILTINS[model.id.slice(8)]) return BUILTINS[model.id.slice(8)]
  const name = `${model.name} ${model.kind === 'upload' ? '' : model.id}`.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_:]/g, ' ').toLowerCase()
  // Some source manifests label bedside cabinets as BEDS; specific object names take precedence.
  if (/cabinet|wardrobe|dresser|cupboard|nightstand|柜/.test(name) && !/sink|basin|水槽|面盆/.test(name)) return 'cabinet'
  if (model.type === 'BEDS') return 'bed'
  if (model.type === 'STORAGE') return /shelf|bookcase|书架|置物架/.test(name) ? 'shelf' : 'cabinet'
  if (model.type === 'SEATING') {
    if (/sofa|couch|沙发/.test(name)) return 'sofa'
    if (/arm ?chair|扶手椅/.test(name)) return 'armchair'
    if (/stool|凳/.test(name)) return 'stool'
    if (/chair|椅/.test(name)) return 'chair'
  }
  if (model.type === 'TABLES') {
    if (/desk|书桌|办公桌/.test(name)) return 'desk'
    if (/round|circular|圆/.test(name)) return 'roundTable'
    return 'table'
  }
  if (model.type === 'KITCHEN' || model.type === 'BATHROOM') {
    for (const [pattern, kind] of [
      [/sink|basin|水槽|洗手|面盆/, 'sink'], [/toilet|马桶|坐便/, 'toilet'],
      [/bathtub|bath tub|浴缸/, 'bathtub'], [/shower|淋浴/, 'shower'],
      [/stove|cooktop|hob|灶/, 'stove'], [/fridge|refrigerator|冰箱/, 'fridge'],
      [/washer|washing|洗衣/, 'washer'], [/cabinet|counter|cupboard|柜|台面/, 'cabinet'],
    ] as [RegExp, SymbolKind][]) if (pattern.test(name)) return kind
  }
  if (model.type === 'LIGHTING') return 'lamp'
  if (model.type === 'DECOR') {
    if (/plant|cactus|盆栽|植物/.test(name)) return 'plant'
    if (/rug|carpet|地毯/.test(name)) return 'rug'
    if (/\btv\b|television|电视/.test(name)) return 'tv'
  }
  return 'generic'
}

export function planSymbolLabel(model: ModelDef): string { return LABELS[planSymbolFor(model)] }

/** A normalized plan symbol; its viewport is the exact footprint used by the 3D instance. */
export default function PlanFurnitureSymbol({ model, width, depth, params }: {
  model: ModelDef; width: number; depth: number; params?: FurnitureInstance['params']
}) {
  const kind = planSymbolFor(model)
  const border = <rect x="1" y="1" width="98" height="98" rx="3"/>
  let shape: React.ReactNode
  switch (kind) {
    case 'bed': {
      const pillows = (typeof params?.Width === 'number' ? params.Width : model.footprint[0]) >= 1.4 ? 2 : 1
      shape = <>{border}{params?.Headboard !== false && <path d="M1 9H99"/>}<rect x="6" y="12" width="88" height="81" rx="3"/>
        {Array.from({ length: pillows }, (_, i) => <rect key={i} x={12 + i * 43} y="17" width={pillows === 2 ? 33 : 76} height="20" rx="4"/>)}
        <path d="M6 44H94M6 51H94"/></>
      break
    }
    case 'sofa': case 'armchair': {
      const seats = kind === 'armchair' ? 1 : typeof params?.Seats === 'number' ? Math.max(1, Math.min(5, Math.round(params.Seats))) : 3
      const inset = params?.Arms === false ? 3 : 13
      shape = <>{border}<rect x="3" y="3" width="94" height="23" rx="4"/>
        {params?.Arms !== false && <><rect x="2" y="24" width="10" height="73" rx="3"/><rect x="88" y="24" width="10" height="73" rx="3"/></>}
        {Array.from({ length: seats }, (_, i) => <rect key={i} x={inset + i * (100 - 2 * inset) / seats} y="29" width={(100 - 2 * inset) / seats - 2} height="63" rx="4"/>)}</>
      break
    }
    case 'chair': shape = <><rect x="4" y="1" width="92" height="20" rx="3"/><rect x="8" y="25" width="84" height="70" rx="8"/><path d="M8 21V25M92 21V25"/></>; break
    case 'stool': shape = <><ellipse cx="50" cy="50" rx="48" ry="48"/><ellipse cx="50" cy="50" rx="39" ry="39"/></>; break
    case 'roundTable': shape = <><ellipse cx="50" cy="50" rx="49" ry="49"/><ellipse cx="50" cy="50" rx="44" ry="44"/></>; break
    case 'table': shape = <>{border}<rect x="6" y="6" width="88" height="88" rx="2"/></>; break
    case 'desk': shape = <>{border}<path d="M1 85H99M74 1V85M74 42H99"/><path d="M81 21H92M81 62H92"/></>; break
    case 'cabinet': shape = <>{border}<path d="M1 88H99M50 1V99M42 91V96M58 91V96"/></>; break
    case 'shelf': shape = <>{border}<path d="M5 25H95M5 50H95M5 75H95M28 1V99M70 1V99"/></>; break
    case 'sink': shape = <>{border}<rect x="13" y="24" width="74" height="65" rx="16"/><path d="M50 6V32M39 12H61"/><ellipse cx="50" cy="60" rx="5" ry="6"/></>; break
    case 'toilet': shape = <><rect x="8" y="1" width="84" height="25" rx="3"/><path d="M20 26H80V64C80 108 20 108 20 64Z"/><ellipse cx="50" cy="62" rx="21" ry="27"/><path d="M69 11H80"/></>; break
    case 'bathtub': shape = <>{border}<rect x="9" y="9" width="82" height="82" rx="26"/><ellipse cx="50" cy="22" rx="4" ry="3"/></>; break
    case 'shower': shape = <>{border}<path d="M1 1L99 99M99 1L1 99"/><ellipse cx="50" cy="50" rx="7" ry="7"/><path d="M40 8H60M50 8V22"/></>; break
    case 'stove': shape = <>{border}{[25, 75].flatMap(x => [25, 70].map(y => <ellipse key={`${x}-${y}`} cx={x} cy={y} rx="16" ry="16"/>))}<path d="M20 92H80"/></>; break
    case 'fridge': shape = <>{border}<path d="M1 70H99M8 82H33M92 20V58"/></>; break
    case 'washer': shape = <>{border}<path d="M1 18H99M8 10H27"/><ellipse cx="50" cy="58" rx="33" ry="33"/><ellipse cx="50" cy="58" rx="26" ry="26"/></>; break
    case 'lamp': shape = <><ellipse cx="50" cy="50" rx="48" ry="48"/><path d="M16 16L84 84M84 16L16 84"/><ellipse cx="50" cy="50" rx="9" ry="9"/></>; break
    case 'plant': shape = <><ellipse cx="50" cy="50" rx="47" ry="47"/>{[0, 60, 120].map(angle => <ellipse key={angle} cx="50" cy="50" rx="14" ry="42" transform={`rotate(${angle} 50 50)`} fill="none"/>)}</>; break
    case 'rug': shape = <>{border}<rect x="7" y="7" width="86" height="86" strokeDasharray="4 3"/></>; break
    case 'tv': shape = <><rect x="1" y="10" width="98" height="35" rx="2"/><path d="M40 45V73H22V90H78V73H60V45"/></>; break
    default: shape = <>{border}<path d="M1 1L99 99M99 1L1 99" strokeDasharray="5 4"/></>
  }
  return <svg className="plan-furniture-symbol" data-plan-symbol={kind} x={-width / 2} y={-depth / 2}
    width={width} height={depth} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    {shape}
  </svg>
}

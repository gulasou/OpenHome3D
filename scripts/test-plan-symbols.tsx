import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { allModels, defaultParams, footprintOf, getModel, type ModelDef } from '../src/models/registry'
import PlanFurnitureSymbol, { planSymbolFor, planSymbolLabel } from '../src/ui/PlanFurnitureSymbol'

const model = (name: string, type: ModelDef['type']): ModelDef => ({ id: 'upload:unknown', name, type, brand: 'MY UPLOADS', kind: 'upload', footprint: [1, 1] })
const cases: [ModelDef, string][] = [
  [getModel('builtin:bed')!, 'bed'], [getModel('builtin:sofa')!, 'sofa'],
  [getModel('builtin:armchair')!, 'armchair'], [getModel('builtin:tv-bench')!, 'cabinet'],
  [getModel('kenney:cabinet-bed')!, 'cabinet'],
  [model('Cabinet Bed', 'STORAGE'), 'cabinet'], [model('Bedside table', 'TABLES'), 'table'],
  [model('沙发', 'SEATING'), 'sofa'], [model('扶手椅', 'SEATING'), 'armchair'],
  [model('Dining Chair', 'SEATING'), 'chair'], [model('Stool', 'SEATING'), 'stool'],
  [model('Round Table', 'TABLES'), 'roundTable'], [model('Desk', 'TABLES'), 'desk'],
  [model('Bookcase', 'STORAGE'), 'shelf'], [model('Kitchen sink', 'KITCHEN'), 'sink'],
  [model('Toilet', 'BATHROOM'), 'toilet'], [model('Bathtub', 'BATHROOM'), 'bathtub'],
  [model('Shower', 'BATHROOM'), 'shower'], [model('Stove', 'KITCHEN'), 'stove'],
  [model('Fridge', 'KITCHEN'), 'fridge'], [model('Washer', 'BATHROOM'), 'washer'],
  [model('Lamp', 'LIGHTING'), 'lamp'], [model('Potted Plant', 'DECOR'), 'plant'],
  [model('Rug', 'DECOR'), 'rug'], [model('TV', 'DECOR'), 'tv'],
  [model('未知物件', 'SEATING'), 'generic'], [model('Special object', 'OTHER'), 'generic'],
]
for (const [def, kind] of cases) {
  assert.equal(planSymbolFor(def), kind, def.name)
  const markup = renderToStaticMarkup(<PlanFurnitureSymbol model={def} width={2.4} depth={1.2} params={defaultParams(def)}/>)
  assert.ok(markup.includes(`data-plan-symbol="${kind}"`))
  assert.ok(markup.includes('width="2.4"') && markup.includes('height="1.2"') && markup.includes('x="-1.2"') && markup.includes('y="-0.6"'), 'symbol occupies exact centered footprint')
  assert.ok(markup.includes('preserveAspectRatio="none"'), 'symbol follows width/depth changes')
  assert.match(markup, /<(rect|ellipse|path) /)
  assert.ok(!markup.includes('<image') && !markup.includes('<canvas'), 'vector symbol does not load thumbnail assets')
}
for (const def of allModels()) {
  const params = defaultParams(def), [width, depth] = footprintOf(def, params)
  assert.ok(renderToStaticMarkup(<PlanFurnitureSymbol model={def} params={params} width={width} depth={depth}/>))
  if (def.kind === 'parametric') assert.notEqual(planSymbolFor(def), 'generic', def.id)
}
const sofa = getModel('builtin:sofa')!, params = defaultParams(sofa)
const sofaMarkup = (seats: number, arms: boolean) => renderToStaticMarkup(<PlanFurnitureSymbol model={sofa} width={2} depth={1} params={{ ...params, Seats: seats, Arms: arms }}/>)
assert.notEqual(sofaMarkup(1, true), sofaMarkup(3, true), 'seat count changes the symbol')
assert.notEqual(sofaMarkup(3, true), sofaMarkup(3, false), 'arm setting changes the symbol')
assert.equal(planSymbolLabel(model('未知物件', 'OTHER')), '通用图例')
console.log(`Plan symbols: ${cases.length} classification cases, ${allModels().length} model renderings, footprint and parameter checks passed`)

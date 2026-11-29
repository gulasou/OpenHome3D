import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { UtilityRouteKind, UtilityRoutePoint } from './utilityRoutes'

interface Drawing {
  kind: UtilityRouteKind
  points: UtilityRoutePoint[]
  selectedId?: string
  editingId?: string
  onPoint: (point: UtilityRoutePoint) => void
}

// The tools and the Three canvas have separate React roots and share one live draft.
export const useDrawing = create<Drawing | null>(() => null)

export function useHardscapeDrawing({ kind, points, selectedId, editingId, onPoint }: Drawing) {
  useLayoutEffect(() => { useDrawing.setState({ kind, points, selectedId, editingId, onPoint }, true) }, [kind, points, selectedId, editingId, onPoint])
  useLayoutEffect(() => () => { useDrawing.setState(null, true) }, [])
}

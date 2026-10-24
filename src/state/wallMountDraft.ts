import { create } from 'zustand'

/** Placement is a preview until a valid wall is clicked; it never enters project history. */
export const useWallMountDraft = create<{
  target: { id: string; copy: boolean } | null
  start: (id: string, copy?: boolean) => void
  stop: () => void
}>(set => ({ target: null, start: (id, copy = false) => set({ target: { id, copy } }), stop: () => set({ target: null }) }))

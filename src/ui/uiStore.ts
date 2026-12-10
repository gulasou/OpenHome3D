import { create } from 'zustand'
import type { Brand } from '../models/registry'

/** Which modal is currently on top. `swap`/`add` = model browser, `upload` nests above it. */
export type ActiveModal = { kind: 'swap' | 'add' } | { kind: 'upload' } | { kind: 'ai' } | { kind: 'tour' | 'walk' }

export interface Toast {
  id: number
  text: string
  leaving?: boolean
}

export const DEFAULT_LIGHTING = {
  ambient: 1.35, intensity: 2.2, direction: 0, height: 9, color: '#FFF2DF', shadows: true,
}
type Lighting = typeof DEFAULT_LIGHTING

interface UIState {
  activeModal: ActiveModal | null
  supportPicker: string | null
  /** Browser kind to reopen beneath/after the upload modal. */
  returnTo: 'swap' | 'add' | null
  /** Brand chip to force-active when the browser reopens after an upload. */
  forcedBrand: Brand | null
  /** Sidebar collapsed (hamburger in TopBar). */
  collapsed: boolean
  /** Pan mode: drag pans the camera instead of orbiting (TopBar toggle; session-only). */
  panMode: boolean
  hardscape: false | '3d' | 'plan'
  /** Collapsible Section open state, keyed by section title; session-only. */
  sectionOpen: Record<string, boolean>
  toasts: Toast[]
  lighting: Lighting
  setLighting: (patch: Partial<Lighting>) => void
  resetLighting: () => void

  openModal: (m: ActiveModal) => void
  closeModal: () => void
  /** Open the upload modal on top of the model browser it was launched from. */
  openUpload: (from: 'swap' | 'add') => void
  /** Close the upload modal; `added` returns to the browser with MY UPLOADS active. */
  closeUpload: (added: boolean) => void
  consumeForcedBrand: () => Brand | null
  toggleCollapsed: () => void
  togglePanMode: () => void
  setHardscape: (view: UIState['hardscape']) => void
  toggleSection: (title: string) => void
  pushToast: (text: string) => void
}

let toastId = 0

export const useUI = create<UIState>()((set, get) => ({
  activeModal: null,
  supportPicker: null,
  returnTo: null,
  forcedBrand: null,
  collapsed: false,
  panMode: false,
  hardscape: false,
  sectionOpen: {},
  toasts: [],
  lighting: { ...DEFAULT_LIGHTING },
  setLighting: (patch) => set(s => ({ lighting: { ...s.lighting, ...patch } })),
  resetLighting: () => set({ lighting: { ...DEFAULT_LIGHTING } }),

  openModal: (m) =>
    set(m.kind === 'upload' ? { activeModal: m } : { activeModal: m, returnTo: null, forcedBrand: null }),

  closeModal: () => set({ activeModal: null, returnTo: null, forcedBrand: null }),

  openUpload: (from) => set({ activeModal: { kind: 'upload' }, returnTo: from }),

  closeUpload: (added) =>
    set((s) => ({
      activeModal: s.returnTo ? { kind: s.returnTo } : null,
      returnTo: null,
      forcedBrand: added ? 'MY UPLOADS' : null,
    })),

  consumeForcedBrand: () => {
    const b = get().forcedBrand
    if (b) set({ forcedBrand: null })
    return b
  },

  toggleCollapsed: () => set((s) => ({ collapsed: !s.collapsed })),

  togglePanMode: () => set((s) => ({ panMode: !s.panMode })),
  setHardscape: (hardscape) => set({ hardscape }),

  toggleSection: (title) =>
    set((s) => ({ sectionOpen: { ...s.sectionOpen, [title]: !(s.sectionOpen[title] ?? true) } })),

  pushToast: (text) => {
    if (get().toasts.some(toast => toast.text === text)) return
    const id = ++toastId
    set((s) => ({ toasts: [...s.toasts, { id, text }] }))
    // auto-expire: fade out after 3s, remove after the exit animation
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t)) }))
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
      }, 280)
    }, 3000)
  },
}))

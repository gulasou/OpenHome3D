import { create } from 'zustand'
import type { PanoramaTour } from '../lib/panorama'

/** Session-only images; export a tour file to keep them after refresh. */
export const usePanoramaTour = create<{ tour: PanoramaTour | null; setTour: (tour: PanoramaTour) => void }>(set => ({
  tour: null, setTour: tour => set({ tour }),
}))

import { createContext, useContext } from 'react'
import { create } from 'zustand'

export const WalkthroughLook = createContext(false)
export const useWalkthroughLook = () => useContext(WalkthroughLook)

/** Render-only override; never persisted to the project or its undo history. */
export const usePanoramaCapture = create<{ levelId: string | null; error: string | null; walking: boolean }>(() => ({ levelId: null, error: null, walking: false }))

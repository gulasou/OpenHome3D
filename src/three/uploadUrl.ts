import { useEffect, useState } from 'react'
import { get } from 'idb-keyval'
import { MODEL_BLOB_KEY } from './runtime'

// Upload blobs → object URLs (cached for the session; never revoked)
const objectUrlCache = new Map<string, string>()

/** Object URL for an uploaded GLB, or null until its IndexedDB blob is read. */
export function useUploadUrl(modelId: string): string | null {
  const [url, setUrl] = useState(() => objectUrlCache.get(modelId) ?? null)
  useEffect(() => {
    if (objectUrlCache.has(modelId)) return
    let alive = true
    get(MODEL_BLOB_KEY(modelId)).then((blob) => {
      if (!alive || !(blob instanceof Blob)) return
      const u = URL.createObjectURL(blob)
      objectUrlCache.set(modelId, u)
      setUrl(u)
    })
    return () => {
      alive = false
    }
  }, [modelId])
  return url
}

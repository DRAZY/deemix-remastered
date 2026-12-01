import { ref, computed, type Ref } from 'vue'
import { useDownloadStore } from '../stores/downloadStore'

/**
 * Which Deezer tracks on a page have a hi-res (24-bit) FLAC, for the Hi-Res badge shown before download.
 * Asks the local server once per page load; signed out, or on any error, the map stays empty and no badge shows.
 */
export function useDeezerHiRes(tracks: Ref<Array<{ id: number | string; source?: string }>>) {
  const downloadStore = useDownloadStore()
  const hiRes = ref<Record<string, boolean>>({})

  async function load() {
    const ids = tracks.value.filter((t) => t.source !== 'qobuz').map((t) => t.id)
    if (ids.length === 0) return
    try {
      const port = window.electronAPI ? await window.electronAPI.getServerPort() : (downloadStore.serverPort || 6595)
      const resp = await fetch(`http://127.0.0.1:${port}/api/deezer/hires`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids })
      })
      if (!resp.ok) return
      const data = await resp.json()
      hiRes.value = data?.hires && typeof data.hires === 'object' ? data.hires : {}
    } catch {
      // No badge is the safe answer.
    }
  }

  const isHiRes = (id: number | string) => hiRes.value[String(id)] === true
  const hiResCount = computed(() => tracks.value.filter((t) => isHiRes(t.id)).length)

  return { hiRes, load, isHiRes, hiResCount }
}

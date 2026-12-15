import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import i18n from '../i18n'
import { isDeezerUrl, isSpotifyUrl, isQobuzUrl, isYouTubeMusicUrl } from '../utils/urlHost'

// Link Analyzer state and its long-running work (analyze, Spotify/YT Music match,
// batch run). It lives here rather than in LinkAnalyzerView so a job keeps running,
// keeps its result, and is still there when the user comes back to the tab (#185).
export const useLinkAnalyzerStore = defineStore('linkAnalyzer', () => {
  const t = i18n.global.t

  const linkInput = ref('')
  const isAnalyzing = ref(false)
  const error = ref('')
  const result = ref<any>(null)
  const serverPort = ref(6595)

  // Spotify / YouTube Music conversion state
  const isSpotifyLink = ref(false)
  const spotifyResult = ref<any>(null)
  const isYTMusicLink = ref(false)
  const ytmusicResult = ref<any>(null)
  const isConverting = ref(false)
  const conversionResult = ref<any>(null)
  const conversionProgress = ref({ current: 0, total: 0 })
  // 2.4: which service the Link Analyzer resolves a Spotify/YTM link against.
  // 'both' runs the cross-service availability matrix.
  const targetService = ref<'deezer' | 'qobuz' | 'both'>('deezer')
  // Set once the view has picked a default target from what's connected, so a
  // choice the user made survives leaving the tab and coming back.
  const targetDefaulted = ref(false)
  // In 'both' mode, the default service to download from when a track is on both.
  const bothPreference = ref<'deezer' | 'qobuz'>('qobuz')
  // Per-track service overrides in 'both' mode, keyed by source track id.
  const trackOverrides = ref<Record<string, 'deezer' | 'qobuz'>>({})

  // Qobuz-specific state
  const qobuzResult = ref<any>(null)

  // ---- Multi-link batch (#142) ----------------------------------------------
  // Paste more than one link and the analyzer works through them one at a time,
  // keeping a row per link. The detail view below the list still shows exactly
  // one result, driven by the same refs as before: selecting a row restores that
  // link's saved state into them, so every existing render block and button keeps
  // working unchanged. Spotify & YouTube Music links are converted as part of the
  // run so a row is download-ready when it turns green.
  type BatchKind = 'deezer' | 'spotify' | 'qobuz' | 'ytmusic'
  interface BatchSnapshot {
    result: any
    spotifyResult: any
    ytmusicResult: any
    qobuzResult: any
    conversionResult: any
    isSpotifyLink: boolean
    isYTMusicLink: boolean
  }
  interface BatchRow {
    url: string
    kind: BatchKind
    status: 'pending' | 'analyzing' | 'ready' | 'failed'
    type?: string
    title?: string
    subtitle?: string
    error?: string
    snapshot?: BatchSnapshot
  }
  const batch = ref<BatchRow[]>([])
  const batchRunning = ref(false)
  const batchSelected = ref(-1)
  const batchReady = computed(() => batch.value.filter(r => r.status === 'ready').length)
  const batchDone = computed(() => batch.value.filter(r => r.status === 'ready' || r.status === 'failed').length)
  const batchDownloading = ref(false)

  // Pull every supported link out of whatever was typed or pasted, in order,
  // without duplicates. Separators are whitespace, commas and semicolons; a
  // text input collapses pasted newlines into spaces, so that case is covered.
  function extractLinks(text: string): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of text.split(/[\s,;]+/)) {
      const u = raw.trim().replace(/^<|>$/g, '')
      if (!u || seen.has(u)) continue
      if (isDeezerUrl(u) || isSpotifyUrl(u) || isQobuzUrl(u) || isYouTubeMusicUrl(u)) {
        seen.add(u)
        out.push(u)
      }
    }
    return out
  }

  function kindOf(url: string): BatchKind {
    if (isSpotifyUrl(url)) return 'spotify'
    if (isYouTubeMusicUrl(url)) return 'ytmusic'
    if (isQobuzUrl(url)) return 'qobuz'
    return 'deezer'
  }

  function takeSnapshot(): BatchSnapshot {
    return {
      result: result.value,
      spotifyResult: spotifyResult.value,
      ytmusicResult: ytmusicResult.value,
      qobuzResult: qobuzResult.value,
      conversionResult: conversionResult.value,
      isSpotifyLink: isSpotifyLink.value,
      isYTMusicLink: isYTMusicLink.value,
    }
  }
  function restoreSnapshot(sn: BatchSnapshot) {
    result.value = sn.result
    spotifyResult.value = sn.spotifyResult
    ytmusicResult.value = sn.ytmusicResult
    qobuzResult.value = sn.qobuzResult
    conversionResult.value = sn.conversionResult
    isSpotifyLink.value = sn.isSpotifyLink
    isYTMusicLink.value = sn.isYTMusicLink
    error.value = ''
  }

  // Summary line for a row, read off whichever result the link produced.
  function describeRow(row: BatchRow) {
    if (row.kind === 'spotify' && spotifyResult.value) {
      const d = spotifyResult.value.data || {}
      row.type = spotifyResult.value.type
      row.title = d.name || d.title || row.url
      row.subtitle = d.artists?.[0]?.name || d.owner?.display_name || ''
      const m = conversionResult.value?.matched?.length
      if (typeof m === 'number') row.subtitle = [row.subtitle, `${m} matched`].filter(Boolean).join(' · ')
    } else if (row.kind === 'ytmusic' && ytmusicResult.value) {
      const d = ytmusicResult.value.data || {}
      row.type = ytmusicResult.value.type
      row.title = d.name || d.title || row.url
      row.subtitle = d.artists?.[0]?.name || d.owner?.display_name || ''
      const m = conversionResult.value?.matched?.length
      if (typeof m === 'number') row.subtitle = [row.subtitle, `${m} matched`].filter(Boolean).join(' · ')
    } else if (row.kind === 'qobuz' && qobuzResult.value) {
      const q = qobuzResult.value
      row.type = q.type
      row.title = q.data?.title || q.data?.name || row.url
      row.subtitle = q.data?.artist?.name || q.data?.owner?.name || ''
    } else if (result.value) {
      const d = result.value.data || {}
      row.type = result.value.type
      row.title = d.title || d.name || row.url
      row.subtitle = result.value.type === 'playlist' ? (result.value.creator || d.creator?.name || '') : (d.artist?.name || '')
    }
  }

  // Sequential on purpose: Deezer rate-limits, and this view already has to cope
  // with quota errors on a single link. One failure marks its row and the run
  // carries on with the next.
  async function runBatch(links: string[]) {
    batch.value = links.map(url => ({ url, kind: kindOf(url), status: 'pending' as const }))
    batchSelected.value = -1
    batchRunning.value = true
    try {
      for (let i = 0; i < batch.value.length; i++) {
        const row = batch.value[i]
        row.status = 'analyzing'
        await analyzeOne(row.url)
        if (!error.value && isSpotifyLink.value && spotifyResult.value) {
          await convertSpotifyToDeezer()
        } else if (!error.value && isYTMusicLink.value && ytmusicResult.value) {
          await convertYTMusicToDeezer()
        }
        if (error.value) {
          row.status = 'failed'
          row.error = error.value
        } else {
          describeRow(row)
          row.snapshot = takeSnapshot()
          row.status = 'ready'
        }
      }
    } finally {
      batchRunning.value = false
      error.value = ''
      const first = batch.value.findIndex(r => r.status === 'ready')
      if (first >= 0) selectBatchRow(first)
    }
  }

  function selectBatchRow(i: number) {
    const row = batch.value[i]
    if (!row) return
    batchSelected.value = i
    if (row.snapshot) restoreSnapshot(row.snapshot)
    else {
      result.value = null
      spotifyResult.value = null
      ytmusicResult.value = null
      qobuzResult.value = null
      conversionResult.value = null
      isSpotifyLink.value = false
      isYTMusicLink.value = false
      error.value = row.error || ''
    }
  }

  function clearBatch() {
    batch.value = []
    batchSelected.value = -1
    result.value = null
    spotifyResult.value = null
    ytmusicResult.value = null
    qobuzResult.value = null
    conversionResult.value = null
    isSpotifyLink.value = false
    isYTMusicLink.value = false
    error.value = ''
  }

  async function analyzeLink() {
    const raw = linkInput.value.trim()
    if (!raw) {
      error.value = t('analyzer.errors.enterLink')
      return
    }
    const links = extractLinks(raw)
    // More than one supported link in the box: run them as a batch (#142).
    if (links.length > 1) {
      await runBatch(links)
      return
    }
    if (batch.value.length) clearBatch()
    await analyzeOne(links[0] || raw)
  }

  async function analyzeOne(url: string) {
    isAnalyzing.value = true
    error.value = ''
    result.value = null
    spotifyResult.value = null
    ytmusicResult.value = null
    conversionResult.value = null
    qobuzResult.value = null
    isSpotifyLink.value = false
    isYTMusicLink.value = false

    try {
      // Ensure we have the correct server port
      if (window.electronAPI) {
        serverPort.value = await window.electronAPI.getServerPort()
      }

      if (isSpotifyUrl(url)) {
        isSpotifyLink.value = true
        await analyzeSpotifyLink(url)
      } else if (isYouTubeMusicUrl(url)) {
        isYTMusicLink.value = true
        await analyzeYTMusicLink(url)
      } else if (isQobuzUrl(url)) {
        await analyzeQobuzLink(url)
      } else if (isDeezerUrl(url)) {
        await analyzeDeezerLink(url)
      } else {
        error.value = t('analyzer.errors.invalidLink')
      }
    } catch (err: any) {
      console.error('[LinkAnalyzer] Error:', err)
      error.value = t('analyzer.errors.serverConnect', { port: serverPort.value, message: err.message || '' })
    } finally {
      isAnalyzing.value = false
    }
  }

  async function analyzeQobuzLink(url: string) {
    const resp = await fetch(`http://localhost:${serverPort.value}/api/qobuz/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    const data = await resp.json()
    if (!resp.ok) {
      error.value = data.error === 'Qobuz not connected'
        ? t('qobuz.connectFirst')
        : data.error || t('analyzer.errors.qobuzAnalyzeFailed')
      return
    }
    qobuzResult.value = data
  }

  async function analyzeDeezerLink(url: string) {
    const apiUrl = `http://localhost:${serverPort.value}/api/analyze?url=${encodeURIComponent(url)}`
    console.log('[LinkAnalyzer] Fetching Deezer:', apiUrl)

    const response = await fetch(apiUrl)
    const data = await response.json()

    console.log('[LinkAnalyzer] Deezer Response:', response.status, data)

    if (!response.ok) {
      error.value = data.error || t('analyzer.errors.analyzeFailed')
      return
    }

    result.value = data
  }

  async function analyzeSpotifyLink(url: string) {
    const apiUrl = `http://localhost:${serverPort.value}/api/spotify/analyze`
    console.log('[LinkAnalyzer] Fetching Spotify:', apiUrl)

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    })
    const data = await response.json()

    console.log('[LinkAnalyzer] Spotify Response:', response.status, data)

    if (!response.ok) {
      error.value = data.error || t('analyzer.errors.spotifyAnalyzeFailed')
      return
    }

    spotifyResult.value = data
  }

  async function analyzeYTMusicLink(url: string) {
    const apiUrl = `http://localhost:${serverPort.value}/api/ytmusic/analyze`
    console.log('[LinkAnalyzer] Fetching YouTube Music:', apiUrl)

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    })
    const data = await response.json()

    console.log('[LinkAnalyzer] YouTube Music Response:', response.status, data)

    if (!response.ok) {
      error.value = data.error || t('analyzer.errors.ytmusicAnalyzeFailed')
      return
    }

    ytmusicResult.value = data
  }

  async function convertSpotifyToDeezer() {
    if (!spotifyResult.value) return

    isConverting.value = true
    conversionResult.value = null
    conversionProgress.value = { current: 0, total: 0 }
    trackOverrides.value = {}

    // Poll the server's live per-track progress on a side channel so a long match
    // shows real "N / total" movement. Best-effort: the conversion result comes
    // back on the main request regardless of whether these polls succeed.
    const progressToken = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    let pollTimer: ReturnType<typeof setInterval> | null = null
    const pollProgress = async () => {
      try {
        const r = await fetch(`http://localhost:${serverPort.value}/api/spotify/convert-progress?token=${progressToken}`)
        if (!r.ok) return
        const p = await r.json()
        if (p && typeof p.total === 'number' && p.total > 0) {
          conversionProgress.value = { current: p.current || 0, total: p.total }
        }
      } catch { /* progress is cosmetic; ignore transient poll failures */ }
    }
    pollTimer = setInterval(pollProgress, 400)

    try {
      const apiUrl = `http://localhost:${serverPort.value}/api/spotify/convert`
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: spotifyResult.value.type,
          id: spotifyResult.value.id,
          targetService: targetService.value,
          progressToken
        })
      })

      const data = await response.json()

      if (!response.ok) {
        error.value = data.error || t('analyzer.errors.spotifyConvertFailed')
        return
      }

      conversionResult.value = data
    } catch (err: any) {
      console.error('[LinkAnalyzer] Conversion error:', err)
      error.value = t('analyzer.errors.conversionFailed', { message: err.message || '' })
    } finally {
      if (pollTimer) clearInterval(pollTimer)
      isConverting.value = false
    }
  }

  async function convertYTMusicToDeezer() {
    if (!ytmusicResult.value) return

    isConverting.value = true
    conversionResult.value = null
    conversionProgress.value = { current: 0, total: 0 }
    trackOverrides.value = {}

    const progressToken = `conv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    let pollTimer: ReturnType<typeof setInterval> | null = null
    const pollProgress = async () => {
      try {
        const r = await fetch(`http://localhost:${serverPort.value}/api/ytmusic/convert-progress?token=${progressToken}`)
        if (!r.ok) return
        const p = await r.json()
        if (p && typeof p.total === 'number' && p.total > 0) {
          conversionProgress.value = { current: p.current || 0, total: p.total }
        }
      } catch { /* progress is cosmetic; ignore transient poll failures */ }
    }
    pollTimer = setInterval(pollProgress, 400)

    try {
      const apiUrl = `http://localhost:${serverPort.value}/api/ytmusic/convert`
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: ytmusicResult.value.type,
          id: ytmusicResult.value.id,
          targetService: targetService.value,
          progressToken
        })
      })

      const data = await response.json()

      if (!response.ok) {
        error.value = data.error || t('analyzer.errors.ytmusicConvertFailed')
        return
      }

      conversionResult.value = data
    } catch (err: any) {
      console.error('[LinkAnalyzer] YouTube Music conversion error:', err)
      error.value = t('analyzer.errors.conversionFailed', { message: err.message || '' })
    } finally {
      if (pollTimer) clearInterval(pollTimer)
      isConverting.value = false
    }
  }

  return {
    linkInput, isAnalyzing, error, result, serverPort,
    isSpotifyLink, spotifyResult, isYTMusicLink, ytmusicResult,
    isConverting, conversionResult, conversionProgress,
    targetService, targetDefaulted, bothPreference, trackOverrides, qobuzResult,
    batch, batchRunning, batchSelected, batchReady, batchDone, batchDownloading,
    extractLinks, analyzeLink, analyzeOne, selectBatchRow, clearBatch,
    convertSpotifyToDeezer, convertYTMusicToDeezer
  }
})

import { test } from 'bun:test'
import { runIsolated } from './isolated'
test('album-scoped ISRC index preserves the legacy index and reads real tags', () => runIsolated('libraryAlbumScope.probe.ts', 4), 30_000)

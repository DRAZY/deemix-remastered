import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('library index downloads: nine checks with real downloader and isolated network mocks', () => runIsolated('libraryIndexDownloads.probe.ts', 9), 30_000)

import { test } from 'bun:test'
import { runIsolated } from './isolated'
test('album title filters are isolated to each artist subscription', () => runIsolated('artistTitleFilter.probe.ts', 4), 30_000)

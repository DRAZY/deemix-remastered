import { test } from 'bun:test'
import { runIsolated } from './isolated'
test('artist availability retry is opt-in and persists across syncs', () => runIsolated('artistAvailabilityRetry.probe.ts', 5), 30_000)

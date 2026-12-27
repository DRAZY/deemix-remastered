// Moving to another artist while the last one is still loading never shows the old artist's data or leaves the new
// page loading. The suite replaces real stores and services, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('artist page: a late answer for an artist the user has left changes nothing (12 checks in fixtures/artistViewRace.probe.ts)', () => runIsolated('artistViewRace.probe.ts', 12), 180_000)

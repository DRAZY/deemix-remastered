// Switching artists while the public fallback loads never shows the old artist's albums. The suite replaces real
// stores and services, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('artist page: a late answer for an artist the user has left changes nothing (3 checks in fixtures/artistViewRace.probe.ts)', () => runIsolated('artistViewRace.probe.ts', 3), 180_000)

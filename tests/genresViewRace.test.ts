// Switching Deezer genres while the last one is still loading never shows the old genre's items. The suite replaces
// real modules, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('genre page: a late answer for a genre the user has left changes nothing (8 checks in fixtures/genresViewRace.probe.ts)', () => runIsolated('genresViewRace.probe.ts', 8), 180_000)

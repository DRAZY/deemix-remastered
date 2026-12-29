// #248 album title phrases against the real artist sync engine and local server. The suite replaces a real service
// module, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('#248 album title include/exclude phrases: 18 checks in fixtures/artistTitleFiltersSync.probe.ts', () => runIsolated('artistTitleFiltersSync.probe.ts', 18), 180_000)

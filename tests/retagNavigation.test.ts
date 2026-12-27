// Leaving the Retag page mid-run keeps the run going (2.6.10 did too). The suite replaces real modules, so it runs in
// its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('Retag keeps running when the user leaves the page and shows it on return (2 checks in fixtures/retagNavigation.probe.ts)', () => runIsolated('retagNavigation.probe.ts', 2), 180_000)

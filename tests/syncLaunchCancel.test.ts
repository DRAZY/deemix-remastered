// #229 sync launch, cancel, Clear All and first sync. The suite replaces a real service module, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('#229 sync launch, cancel, Clear All and first sync: 25 checks in fixtures/syncLaunchCancel.probe.ts', () => runIsolated('syncLaunchCancel.probe.ts', 25), 180_000)

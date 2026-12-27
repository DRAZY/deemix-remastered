// #231 pause and cancel reach songs still being prepared. The suite replaces a real service module, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('#231 pause and cancel reach songs still being prepared: 13 checks in fixtures/pauseCancelPreparing.probe.ts', () => runIsolated('pauseCancelPreparing.probe.ts', 13), 180_000)

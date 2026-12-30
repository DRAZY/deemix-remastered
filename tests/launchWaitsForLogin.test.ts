// #242 "On app launch" syncs wait for the window's sign-in. The suite replaces a real service module, so it runs in its own process (see isolated.ts).
import { test } from 'bun:test'
import { runIsolated } from './isolated'

test('#242 launch syncs wait for the sign-in: 8 checks in fixtures/launchWaitsForLogin.probe.ts', () => runIsolated('launchWaitsForLogin.probe.ts', 8), 60_000)

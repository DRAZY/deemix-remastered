import { expect, test } from 'bun:test'
import { finishLoginAfterCheck } from '../electron/deezerLoginRetry'

const LOGIN = 'https://www.deezer.com/ajax/gw-light.php?method=deezer_userAuth&input=3'
const VERIFY = 'https://www.deezer.com/_sec/cp_challenge/verify?x=1'

function open() {
  let listener: any, retries = 0
  const session: any = { webRequest: { onCompleted: (...a: any[]) => { listener = a.at(-1) } } }
  const stop = finishLoginAfterCheck(session, () => { retries++ })
  return { answer: (url: string, statusCode: number) => listener?.({ url, statusCode }), retries: () => retries, stop }
}

// Deezer answers the login with 428, runs its check, and never sends the login again.
test('the login is sent again once the check has passed', () => {
  const w = open()
  w.answer(LOGIN, 428)
  expect(w.retries()).toBe(0)
  w.answer(VERIFY, 200)
  expect(w.retries()).toBe(1)
})

test('only once per window, so it can never loop', () => {
  const w = open()
  for (let i = 0; i < 3; i++) { w.answer(LOGIN, 428); w.answer(VERIFY, 200) }
  expect(w.retries()).toBe(1)
})

test('not without a held-up login, a passed check, or an open window', () => {
  const w = open()
  w.answer(VERIFY, 200)
  w.answer(LOGIN, 200)
  w.answer(VERIFY, 200)
  w.answer(LOGIN, 428)
  w.answer(VERIFY, 403)
  w.answer('https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData', 200)
  expect(w.retries()).toBe(0)
  w.stop()
  w.answer(VERIFY, 200)
  expect(w.retries()).toBe(0)
})

// One HTTP read of a JSON document, with a hard deadline that covers the whole read: connecting, the
// headers and the body. On the WinLEW host a request inside undici's fetch has been seen to outlive its
// AbortSignal by minutes (Sprint 009, 2026-10-31; again during the 2026-11-01 release build), parking a
// loop until the observer's own watchdog restarted it. So the deadline here does not depend on fetch
// honouring a signal: a plain timer settles the read, then aborts the request so its socket is released.
// Whatever the request does after that is ignored: it can no longer reach the caller or reject unhandled.

// Same names the observer already counts by (see failClass in race-service.mjs): TimeoutError → timeout,
// HttpError → http, TypeError 'fetch failed' → network, anything else (bad JSON) → invalid.
export const failure = (name, message) => Object.assign(new Error(message), { name })

export async function readJson(url, init = {}, ms = 5000, { fetch: doFetch = globalThis.fetch } = {}) {
  const ac = new AbortController()
  const { signal: callerSignal, ...rest } = init
  const onCallerAbort = () => ac.abort(callerSignal.reason)
  if (callerSignal?.aborted) onCallerAbort()
  else callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  let timer, res
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { const e = failure('TimeoutError', `no complete answer within ${ms} ms`); reject(e); ac.abort(e) }, ms)
  })
  const read = (async () => {
    res = await doFetch(url, { ...rest, signal: ac.signal })
    if (!res.ok) throw failure('HttpError', `HTTP ${res.status}`)
    return await res.json()
  })()
  read.catch(() => {})                      // the loser of the race below must never reject unhandled
  try {
    return await Promise.race([read, deadline])
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
    // An unread or half-read body keeps its socket; abort releases it (a no-op after a complete read).
    if (!ac.signal.aborted && res && !res.bodyUsed) ac.abort(failure('AbortError', 'body not read'))
  }
}

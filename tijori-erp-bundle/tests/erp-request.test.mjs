import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// Load the real browser helper without writing generated code into the repository.
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/erp-api.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2023',
  write: false,
})
const moduleUrl = `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
const { erpRequest } = await import(moduleUrl)

test('cancelling response parsing rejects with AbortError instead of an empty success payload', async context => {
  const controller = new AbortController()
  const abortError = new DOMException('The request was aborted.', 'AbortError')
  let markParsingStarted
  const parsingStarted = new Promise(resolve => { markParsingStarted = resolve })

  // This reproduces an abort after fetch resolves but before its body finishes parsing.
  context.mock.method(globalThis, 'fetch', async (_url, options) => ({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(abortError), { once: true })
      markParsingStarted()
    }),
  }))

  const pendingRequest = erpRequest('/api/reports/stock-ageing', { signal: controller.signal })
  const rejection = assert.rejects(pendingRequest, failure => failure === abortError)
  await parsingStarted
  controller.abort()
  await rejection
})

test('malformed JSON in a successful response is rejected', async context => {
  context.mock.method(globalThis, 'fetch', async () => new Response('<html>Unexpected server response</html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  }))

  await assert.rejects(erpRequest('/api/savings-schemes'), SyntaxError)
})

test('non-JSON server errors still produce an actionable HTTP status fallback', async context => {
  context.mock.method(globalThis, 'fetch', async () => new Response('<html>Service unavailable</html>', {
    status: 503,
    headers: { 'Content-Type': 'text/html' },
  }))

  await assert.rejects(erpRequest('/api/service-orders'), { message: 'Request failed (503)' })
})

test('server validation messages survive a JSON error response', async context => {
  context.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    message: 'That installment has already been paid.',
  }), { status: 409, headers: { 'Content-Type': 'application/json' } }))

  await assert.rejects(erpRequest('/api/savings-schemes/example/payments', {
    method: 'POST',
    body: JSON.stringify({ installment: 1, reference: 'RCPT-001', paidAt: '2026-10-14' }),
  }), { message: 'That installment has already been paid.' })
})

for (const { name, payload } of [
  { name: 'null JSON', payload: null },
  { name: 'non-string message', payload: { message: { detail: 'Unavailable' } } },
  { name: 'empty message', payload: { message: '' } },
]) {
  test(`${name} error payload uses the HTTP status fallback`, async context => {
    context.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(payload), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    }))

    await assert.rejects(erpRequest('/api/savings-schemes'), { message: 'Request failed (502)' })
  })
}

for (const { name, headers, expectedType } of [
  {
    name: 'Headers instance',
    headers: new Headers({ 'X-Receipt-Source': 'desktop', 'Content-Type': 'application/vnd.tijori+json' }),
    expectedType: 'application/vnd.tijori+json',
  },
  {
    name: 'tuple-array headers',
    headers: [['X-Receipt-Source', 'desktop'], ['Content-Type', 'application/vnd.tijori+json']],
    expectedType: 'application/vnd.tijori+json',
  },
  {
    name: 'plain headers without content type',
    headers: { 'X-Receipt-Source': 'desktop' },
    expectedType: 'application/json',
  },
]) {
  test(`${name} preserve custom headers and respect the content type`, async context => {
    let requestedOptions
    context.mock.method(globalThis, 'fetch', async (_url, options) => {
      requestedOptions = options
      return new Response(JSON.stringify({ saved: true }), { status: 200 })
    })

    const result = await erpRequest('/api/savings-schemes', { method: 'POST', headers, body: '{}' })

    assert.equal(new Headers(requestedOptions.headers).get('X-Receipt-Source'), 'desktop')
    assert.equal(new Headers(requestedOptions.headers).get('Content-Type'), expectedType)
    assert.equal(requestedOptions.method, 'POST')
    assert.equal(requestedOptions.body, '{}')
    assert.deepEqual(result, { saved: true })
  })
}

test('dateLabel keeps calendar and timestamp dates in India under a negative host timezone', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { dateLabel } = await import(${JSON.stringify(moduleUrl)});
    console.log(JSON.stringify({
      nativeDate: new Date('2026-10-14').toLocaleDateString('en-IN'),
      dateOnly: dateLabel('2026-10-14'),
      timestamp: dateLabel('2026-10-13T20:30:00Z'),
    }));
  `], {
    env: { ...process.env, TZ: 'America/Los_Angeles' },
    encoding: 'utf8',
    timeout: 10_000,
  })

  assert.equal(child.error, undefined)
  assert.equal(child.status, 0, child.stderr)
  const dates = JSON.parse(child.stdout)
  // First prove this host would otherwise shift midnight UTC into the previous day.
  assert.equal(dates.nativeDate, '13/10/2026')
  assert.equal(dates.dateOnly, '14/10/2026')
  assert.equal(dates.timestamp, '14/10/2026')
})

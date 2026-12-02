// node test/router.test.js — no framework, node:assert only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  loadConfig,
  classifyByRules,
  pickCandidate,
  resolveDecision,
  expandEnv,
  fetchRegistry,
  makeClassifier,
  ModelRouterPlugin,
} from '../index.js'

let passed = 0

function registry() {
  return [
    { providerID: 'p', id: 'sonnet', variants: [{ id: 'high' }, { id: 'low' }] },
    { providerID: 'p', id: 'haiku', variants: [] },
    { providerID: 'p', id: 'opus', variants: [{ id: 'high' }] },
    { providerID: 'g', id: 'flash', variants: [] },
  ]
}

function baseConfig(overrides = {}) {
  return {
    enabled: true,
    defaultCategory: 'default',
    categories: {
      code: { economy: ['p/haiku'], balanced: ['p/sonnet'], premium: ['p/opus#high'] },
      vision: { economy: ['g/flash'], balanced: ['g/flash'], premium: ['p/opus#high'] },
      default: { economy: ['p/haiku'], balanced: ['p/haiku'], premium: ['p/sonnet'] },
    },
    rules: {
      strong: { vision: ['screenshot', 'ocr'], code: ['implémente', 'refactor'] },
      weak: { code: ['bug'] },
    },
    classification: { cacheTtlMs: 300000 },
    ...overrides,
  }
}

function test(name, fn) {
  try {
    fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (err) {
    console.error(`FAIL ${name}\n  ${err.message}`)
    process.exitCode = 1
  }
}

async function testAsync(name, fn) {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (err) {
    console.error(`FAIL ${name}\n  ${err.message}`)
    process.exitCode = 1
  }
}

// 1. strong vision rule → vision/balanced
test('classifyByRules: vision keyword', () => {
  const cat = classifyByRules('Please OCR this screenshot', baseConfig().rules.strong)
  assert.equal(cat, 'vision')
})

await testAsync('resolveDecision: strong rule picks vision/balanced', async () => {
  const d = await resolveDecision({
    config: baseConfig(),
    prompt: 'look at this screenshot',
    registry: registry(),
    classify: async () => null,
  })
  assert.ok(d)
  assert.equal(d.category, 'vision')
  assert.equal(d.level, 'balanced')
  assert.equal(d.source, 'rules-strong')
  assert.equal(d.ref, 'g/flash')
})

// 2. variant absent → next candidate
test('pickCandidate: missing variant → next candidate', () => {
  const categories = { code: { balanced: ['p/sonnet#nope', 'p/haiku'] } }
  const res = pickCandidate('code', 'balanced', categories, registry())
  assert.ok(res)
  assert.equal(res.ref, 'p/haiku')
  assert.equal(res.rejected.length, 1)
  assert.match(res.rejected[0].reason, /variant nope absent/)
})

// 3. candidate outside registry → rejected, fallback to default
await testAsync('resolveDecision: not-in-registry → default fallback', async () => {
  const config = baseConfig({
    categories: {
      code: { balanced: ['p/ghost'] },
      default: { balanced: ['p/haiku'] },
    },
    rules: { strong: { code: ['implémente'] }, weak: {} },
  })
  const d = await resolveDecision({
    config,
    prompt: 'implémente ça',
    registry: registry(),
    classify: async () => null,
  })
  assert.ok(d)
  assert.equal(d.category, 'default')
  assert.equal(d.source, 'fallback')
  assert.equal(d.ref, 'p/haiku')
  assert.ok(d.rejected.some((r) => r.reason === 'not in registry'))
})

// 4. disabled config → null
await testAsync('resolveDecision: disabled config → null', async () => {
  const d = await resolveDecision({
    config: baseConfig({ enabled: false }),
    prompt: 'implémente ça',
    registry: registry(),
    classify: async () => null,
  })
  assert.equal(d, null)
})

// 5. {env:VAR} expansion
test('expandEnv: expands env refs', () => {
  process.env.TEST_ROUTER_PROVIDER = 'g'
  assert.equal(expandEnv('{env:TEST_ROUTER_PROVIDER}/flash'), 'g/flash')
})

test('pickCandidate: env-expanded ref validates', () => {
  process.env.TEST_ROUTER_PROVIDER = 'g'
  const categories = { vision: { balanced: ['{env:TEST_ROUTER_PROVIDER}/flash'] } }
  const res = pickCandidate('vision', 'balanced', categories, registry())
  assert.equal(res.ref, 'g/flash')
})

// 6. unknown variant → rejected (or next candidate); valid variant preserved
test('pickCandidate: unknown variant with no next → ref null', () => {
  const categories = { code: { balanced: ['p/sonnet#nope'] } }
  const res = pickCandidate('code', 'balanced', categories, registry())
  assert.equal(res.ref, null)
  assert.match(res.rejected[0].reason, /variant nope absent/)
})

test('pickCandidate: known variant kept in ref', () => {
  const categories = { code: { premium: ['p/opus#high'] } }
  const res = pickCandidate('code', 'premium', categories, registry())
  assert.equal(res.ref, 'p/opus#high')
})

// 7. loadConfig: env expansion inside real file
test('loadConfig: reads and expands config file', () => {
  process.env.TEST_ROUTER_MODEL = 'p/haiku'
  const file = path.join(os.tmpdir(), `router-config-${process.pid}.json`)
  fs.writeFileSync(file, JSON.stringify({ enabled: true, categories: { default: { balanced: ['{env:TEST_ROUTER_MODEL}'] } } }))
  const config = loadConfig(file)
  fs.unlinkSync(file)
  assert.equal(config.categories.default.balanced[0], 'p/haiku')
})

// 8. plugin option configPath overrides env, local, and default resolution
await testAsync('ModelRouterPlugin: options.configPath has highest precedence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-options-'))
  const optionFile = path.join(dir, 'option.json')
  const envFile = path.join(dir, 'env.json')
  fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
    categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
  })))
  fs.writeFileSync(envFile, JSON.stringify(baseConfig({
    categories: { code: { balanced: ['p/haiku'] }, default: { balanced: ['p/haiku'] } },
  })))

  const previousEnv = process.env.MODEL_ROUTER_CONFIG
  process.env.MODEL_ROUTER_CONFIG = envFile
  let beforeHook
  try {
    const ctx = {
      options: { configPath: optionFile },
      model: { list: () => registry() },
      tool: {
        hook: (_name, callback) => {
          beforeHook = callback
          return []
        },
      },
    }
    ModelRouterPlugin(ctx).next()
    const input = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(input.model, 'p/sonnet')
  } finally {
    if (previousEnv === undefined) delete process.env.MODEL_ROUTER_CONFIG
    else process.env.MODEL_ROUTER_CONFIG = previousEnv
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: options.token is used as Bearer auth', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-token-option-'))
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_TOKEN' },
    },
  })))
  const originalFetch = globalThis.fetch
  let authorization
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization
    return {
      ok: true,
      json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }),
    }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile, token: 'ready-to-use-token' },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    const input = { prompt: 'choose a code model' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(authorization, 'Bearer ready-to-use-token')
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: fallback does not inherit options.token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-fallback-auth-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-isolated.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_TOKEN' },
      fallback: {
        enabled: true, baseUrl: 'https://fallback-isolated.test', model: 'small',
        auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_FALLBACK_TOKEN' },
      },
    },
    debug: { enabled: true, path: debugPath },
  })))
  delete process.env.ROUTER_TEST_MISSING_TOKEN
  delete process.env.ROUTER_TEST_MISSING_FALLBACK_TOKEN
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, authorization: options.headers.Authorization })
    return { ok: false, status: 503, json: async () => ({}) }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile, token: 'laya-only-token' },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    const input = { prompt: 'please OCR this screenshot' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(input.model, 'g/flash')
    assert.equal(requests.length, 1, 'fallback must not be called without fallback auth')
    assert.match(requests[0].url, /^https:\/\/laya-isolated\.test/)
    assert.equal(requests[0].authorization, 'Bearer laya-only-token')
    assert.equal(requests.some((request) => request.url.startsWith('https://fallback-isolated.test')), false)
    assert.match(fs.readFileSync(debugPath, 'utf8'), /fallback skipped: no auth/)
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: fallback auth none sends no Authorization header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-fallback-none-'))
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-none.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_TOKEN' },
      fallback: {
        enabled: true, baseUrl: 'https://fallback-none.test', model: 'small',
        auth: { type: 'none' },
      },
    },
  })))
  const originalFetch = globalThis.fetch
  let fallbackCalls = 0
  let fallbackAuthorization = 'unset'
  globalThis.fetch = async (url, options) => {
    if (url.startsWith('https://laya-none.test')) {
      return { ok: false, status: 503, json: async () => ({}) }
    }
    fallbackCalls++
    fallbackAuthorization = options.headers.Authorization
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"category":"code","level":"economy"}' } }] }),
    }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile, token: 'laya-only-token' },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    const input = { prompt: 'choose a model for this unmatched request' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(fallbackCalls, 1)
    assert.equal(fallbackAuthorization, undefined)
    assert.equal(input.model, 'p/haiku')
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: options.baseUrl overrides file config', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-url-option-'))
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: { provider: 'laya', baseUrl: 'https://file.test', cacheTtlMs: 0 },
  })))
  const originalFetch = globalThis.fetch
  let calledUrl
  globalThis.fetch = async (url) => {
    calledUrl = url
    return {
      ok: true,
      json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }),
    }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile, baseUrl: 'https://option.test', token: 'secret' },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'route this' } })
    assert.equal(calledUrl, 'https://option.test/v1/systemone')
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: missing token disables Laya and applies rules', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-missing-token-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_TOKEN' },
    },
    debug: { enabled: true, path: debugPath },
  })))
  delete process.env.ROUTER_TEST_MISSING_TOKEN
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = async () => { fetchCalls++; throw new Error('must not fetch') }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    const input = { prompt: 'please OCR this screenshot' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(input.model, 'g/flash')
    assert.equal(fetchCalls, 0)
    assert.match(fs.readFileSync(debugPath, 'utf8'), /inactive: no token/)
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 9. fetchRegistry: ctx.model.list returns Effect-like (non-thenable) → data extracted
await testAsync('fetchRegistry: Effect-like list → registry entries', async () => {
  const entries = [{ providerID: 'p', id: 'sonnet' }, { providerID: 'p', id: 'haiku' }]
  const ctx = { model: { list: () => ({ location: 'test', data: entries }) } }
  const res = await fetchRegistry(ctx)
  assert.deepEqual(res, entries)
})

// 9. fetchRegistry: plain promise result still works
await testAsync('fetchRegistry: promise list → registry entries', async () => {
  const entries = [{ providerID: 'p', id: 'sonnet' }]
  const ctx = { model: { list: async () => ({ location: 'test', data: entries }) } }
  const res = await fetchRegistry(ctx)
  assert.deepEqual(res, entries)
})

// 10. Laya runs before a usable strong rule and may fail open to that rule.
await testAsync('resolveDecision: Laya runs before strong rule', async () => {
  const config = baseConfig({
    categories: {
      code: { balanced: ['p/ghost'] },
      default: { balanced: ['p/haiku'] },
    },
    rules: { strong: { code: ['implémente'] }, weak: {} },
    classification: { provider: 'laya', cacheTtlMs: 0 },
  })
  let called = 0
  const logs = []
  const d = await resolveDecision({
    config,
    prompt: 'implémente ce module',
    registry: registry(),
    classify: async () => {
      called++
      return null
    },
    log: (m) => logs.push(m),
  })
  assert.equal(called, 1, 'Laya must run before strong rules')
  assert.ok(d)
  assert.equal(d.category, 'default')
  assert.equal(d.source, 'fallback')
  assert.equal(d.ref, 'p/haiku')
  assert.ok(logs.some((m) => m.startsWith('rules-strong hit=code')))
})

// 11. strong rule usable still wins after Laya misses
await testAsync('resolveDecision: strong rule after Laya miss', async () => {
  let called = 0
  const d = await resolveDecision({
    config: baseConfig({ classification: { provider: 'laya', cacheTtlMs: 0 } }),
    prompt: 'ocr this screenshot now',
    registry: registry(),
    classify: async () => {
      called++
      return null
    },
  })
  assert.equal(called, 1)
  assert.ok(d)
  assert.equal(d.source, 'rules-strong')
  assert.equal(d.ref, 'g/flash')
})

await testAsync('resolveDecision: Laya category beats matching code rule', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      answers: {
        q1: { choice: 'vision', confidence: 0.9 },
        q2: { choice: 'balanced', answer_confidence: 0.9 },
      },
    }),
  })
  try {
    const config = baseConfig({
      classification: {
        provider: 'laya', baseUrl: 'https://laya.test', minConfidence: 0.65,
        levelMinConfidence: 0.5, cacheTtlMs: 0, fallback: { enabled: false },
      },
    })
    const d = await resolveDecision({
      config,
      prompt: 'implémente un lecteur de code',
      registry: registry(),
      classify: makeClassifier(config),
    })
    assert.ok(d)
    assert.equal(d.category, 'vision')
    assert.equal(d.source, 'laya')
    assert.equal(d.ref, 'g/flash')
  } finally {
    globalThis.fetch = originalFetch
  }
})

await testAsync('resolveDecision: Laya error falls through to keyword rule', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Laya unavailable') }
  try {
    const config = baseConfig({
      classification: {
        provider: 'laya', baseUrl: 'https://laya.test', minConfidence: 0.65,
        cacheTtlMs: 0, fallback: { enabled: false },
      },
    })
    const d = await resolveDecision({
      config,
      prompt: 'implémente ce composant',
      registry: registry(),
      classify: makeClassifier(config),
    })
    assert.ok(d)
    assert.equal(d.category, 'code')
    assert.equal(d.source, 'rules-strong')
    assert.equal(d.ref, 'p/sonnet')
  } finally {
    globalThis.fetch = originalFetch
  }
})

await testAsync('resolveDecision: cache prevents second Laya call', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return {
      ok: true,
      json: async () => ({
        answers: {
          q1: { choice: 'code', confidence: 0.9 },
          q2: { choice: 'economy', answer_confidence: 0.9 },
        },
      }),
    }
  }
  try {
    const config = baseConfig({
      classification: {
        provider: 'laya', baseUrl: 'https://laya-cache.test', minConfidence: 0.65,
        levelMinConfidence: 0.5, cacheTtlMs: 60000, fallback: { enabled: false },
      },
    })
    const args = {
      config,
      prompt: 'cache this unique delegation request',
      registry: registry(),
      classify: makeClassifier(config),
    }
    const first = await resolveDecision(args)
    const second = await resolveDecision(args)
    assert.deepEqual(second, first)
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

async function layaLevelDecision(answerConfidence) {
  const originalFetch = globalThis.fetch
  let payload = null
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body)
    return {
      ok: true,
      json: async () => ({
        answers: {
          q1: { choice: 'code', confidence: 0.9, answer_confidence: 0.9 },
          q2: { choice: 'premium', confidence: 0.1, answer_confidence: answerConfidence },
        },
      }),
    }
  }
  try {
    const config = baseConfig({
      rules: { strong: {}, weak: {} },
      classification: {
        provider: 'laya',
        baseUrl: 'https://laya.test',
        minConfidence: 0.65,
        levelMinConfidence: 0.5,
        cacheTtlMs: 0,
        fallback: { enabled: false },
      },
    })
    const decision = await resolveDecision({
      config,
      prompt: 'choisis un modèle',
      registry: registry(),
      classify: makeClassifier(config),
    })
    assert.deepEqual(payload.questions.q2.criteria, { economy: null, balanced: null, premium: null })
    return decision
  } finally {
    globalThis.fetch = originalFetch
  }
}

// 12. Laya q2 answer_confidence selects requested level
await testAsync('resolveDecision: Laya level above threshold is applied', async () => {
  const d = await layaLevelDecision(0.5575)
  assert.ok(d)
  assert.equal(d.level, 'premium')
  assert.equal(d.ref, 'p/opus#high')
  assert.equal(d.levelOrigin, 'laya:0.56')
})

// 13. Laya q2 below threshold falls back to balanced
await testAsync('resolveDecision: Laya level below threshold uses balanced', async () => {
  const d = await layaLevelDecision(0.49)
  assert.ok(d)
  assert.equal(d.level, 'balanced')
  assert.equal(d.ref, 'p/sonnet')
  assert.equal(d.levelOrigin, 'default')
})

// 14. concurrent identical classifier calls share a single HTTP request
await testAsync('makeClassifier: concurrent same prompt → one fetch', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = async () => {
      calls++
      await new Promise((r) => setTimeout(r, 25))
      return {
        ok: true,
        json: async () => ({ answers: { q1: { choice: 'code', answer_confidence: 0.9 }, q2: { choice: 'balanced', answer_confidence: 0.8 } } }),
      }
    }
    const config = baseConfig({
      classification: { provider: 'laya', baseUrl: 'https://laya.test', minConfidence: 0.65, levelMinConfidence: 0.5, cacheTtlMs: 0, auth: { type: 'none' } },
    })
    const classify = makeClassifier(config)
    const [a, b] = await Promise.all([classify('dedup identical prompt'), classify('dedup identical prompt')])
    assert.equal(calls, 1)
    assert.deepEqual(a, b)
    assert.equal(a.category, 'code')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// 15. different prompts do not share the in-flight entry
await testAsync('makeClassifier: different prompts → two fetches', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = async () => {
      calls++
      await new Promise((r) => setTimeout(r, 25))
      return {
        ok: true,
        json: async () => ({ answers: { q1: { choice: 'code', answer_confidence: 0.9 }, q2: { choice: 'balanced', answer_confidence: 0.8 } } }),
      }
    }
    const config = baseConfig({
      classification: { provider: 'laya', baseUrl: 'https://laya.test', minConfidence: 0.65, levelMinConfidence: 0.5, cacheTtlMs: 0, auth: { type: 'none' } },
    })
    const classify = makeClassifier(config)
    const [a, b] = await Promise.all([classify('dedup distinct alpha'), classify('dedup distinct beta')])
    assert.equal(calls, 2)
    assert.deepEqual(a, b)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// 16. each activation re-emits the `loaded:` summary (hot reload keeps module, new activation)
await testAsync('ModelRouterPlugin: loaded summary re-emitted per activation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-reload-'))
  const debugPath = path.join(dir, 'debug.log')
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: { provider: 'laya', baseUrl: 'https://laya.test', cacheTtlMs: 0, auth: { type: 'none' } },
    debug: { enabled: true, path: debugPath },
  })))
  const activate = () => {
    let beforeHook
    const ctx = {
      options: { configPath: configFile },
      model: { list: () => [] },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    return beforeHook
  }
  try {
    await activate()({ tool: 'subagent', input: { prompt: 'first' } })
    await activate()({ tool: 'subagent', input: { prompt: 'second' } })
    const lines = fs.readFileSync(debugPath, 'utf8').split('\n').filter((l) => l.includes('loaded:'))
    assert.equal(lines.length, 2, 'one loaded: line per activation')
    for (const line of lines) {
      assert.match(line, /baseUrl=https:\/\/laya\.test/)
      assert.match(line, /token=none/)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log(process.exitCode ? `\nFAIL (${passed} passed)` : `\nPASS (${passed} tests)`)

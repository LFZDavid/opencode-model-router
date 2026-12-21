// node test/router.test.js — no framework, node:assert only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'
import {
  loadConfig,
  classifyByRules,
  pickCandidate,
  resolveDecision,
  resolveConfigPath,
  selectConfigPath,
  userConfigPath,
  expandEnv,
  fetchRegistry,
  makeClassifier,
  ModelRouterPlugin,
  profilesDir,
  normalizeProfileName,
  profileConfigPath,
  resolveProfileConfigPath,
  listProfiles,
  activateProfile,
  showProfile,
} from '../index.js'
import * as sidebar from '../sidebar-data.js'

const TMP_BASE = path.join(os.tmpdir(), 'opencode-router-tests')
fs.mkdirSync(TMP_BASE, { recursive: true })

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

// word-boundary matching: keywords must not match inside larger words
function boundaryRules() {
  return {
    vision: ['image', 'screenshot', 'ocr', 'diagram', "capture d'écran", 'wireframe', 'mockup'],
    code: ['code', 'implement', 'refactor', 'fix', 'test', 'tests', 'bug', 'function', 'api'],
  }
}

test('classifyByRules: keyword does not match inside larger word', () => {
  const rules = boundaryRules()
  assert.notEqual(classifyByRules('latest version', rules), 'code')
  assert.notEqual(classifyByRules('prefix the file', rules), 'code')
  assert.notEqual(classifyByRules('decode base64', rules), 'code')
  assert.notEqual(classifyByRules('rapid answer', rules), 'code') // `api` inside `rapid`
})

test('classifyByRules: whole-word keywords still match', () => {
  const rules = boundaryRules()
  assert.equal(classifyByRules('fix the bug', rules), 'code')
  assert.equal(classifyByRules('run the tests', rules), 'code')
  assert.equal(classifyByRules('wireframe', rules), 'vision')
})

test('classifyByRules: multi-word keyword, only extremities bounded', () => {
  const rules = boundaryRules()
  assert.equal(classifyByRules("analyse cette capture d'écran", rules), 'vision')
})

test('classifyByRules: case-insensitive accented keyword', () => {
  const rules = { code: ['implémente'] }
  assert.equal(classifyByRules('Implémente une fonction', rules), 'code')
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

test('loadConfig: JSON null or array yields null (no crash, no routing)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-config-shape-'))
  try {
    const nullFile = path.join(dir, 'null.json')
    const arrayFile = path.join(dir, 'array.json')
    fs.writeFileSync(nullFile, 'null')
    fs.writeFileSync(arrayFile, '[]')
    assert.equal(loadConfig(nullFile), null)
    assert.equal(loadConfig(arrayFile), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function ocpScript() {
  return path.join(path.dirname(fileURLToPath(new URL('../index.js', import.meta.url))), 'scripts', 'ocp')
}

test('scripts/ocp: --server as first argument exits 64 before opencode runs', () => {
  for (const args of [['--server'], ['--server=https://x']]) {
    const run = spawnSync('bash', [ocpScript(), ...args], { encoding: 'utf8' })
    assert.equal(run.status, 64, `ocp ${args.join(' ')} must exit 64 (got ${run.status})`)
  }
})

test('scripts/ocp: --server after the profile exits 64 too', () => {
  for (const args of [['review', '--server'], ['review', '--server=https://x']]) {
    const run = spawnSync('bash', [ocpScript(), ...args], { encoding: 'utf8' })
    assert.equal(run.status, 64, `ocp ${args.join(' ')} must exit 64 (got ${run.status})`)
  }
})

test('scripts/ocp: no argument prints usage on stderr and exits 64', () => {
  const run = spawnSync('bash', [ocpScript()], { encoding: 'utf8' })
  assert.equal(run.status, 64, `ocp with no argument must exit 64 (got ${run.status})`)
  assert.ok(run.stderr.includes('Usage:'), 'usage must go to stderr')
  assert.equal(run.stdout, '', 'stdout must stay empty on usage error')
})

test('scripts/ocp: blank profile prints usage on stderr and exits 64', () => {
  const run = spawnSync('bash', [ocpScript(), '   '], { encoding: 'utf8' })
  assert.equal(run.status, 64, `ocp '' must exit 64 (got ${run.status})`)
  assert.ok(run.stderr.includes('Usage:'), 'usage must go to stderr')
})

test('scripts/ocp: -h and --help print usage on stdout and exit 0', () => {
  for (const arg of ['-h', '--help']) {
    const run = spawnSync('bash', [ocpScript(), arg], { encoding: 'utf8' })
    assert.equal(run.status, 0, `ocp ${arg} must exit 0 (got ${run.status})`)
    assert.ok(run.stdout.includes('Usage:'), 'usage must go to stdout')
    assert.equal(run.stderr, '', 'stderr must stay empty on --help')
  }
})

test('scripts/ocp: --help before --server still prints usage on stdout and exits 0', () => {
  const run = spawnSync('bash', [ocpScript(), '--help', '--server'], { encoding: 'utf8' })
  assert.equal(run.status, 0, `ocp --help --server must exit 0 (got ${run.status})`)
  assert.ok(run.stdout.includes('Usage:'), 'usage must go to stdout')
  assert.equal(run.stderr, '', 'stderr must stay empty on --help')
})

test('scripts/ocp: execs opencode --standalone with MODEL_ROUTER_PROFILE bound', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocp-stub-'))
  try {
    const out = path.join(dir, 'launch.txt')
    const stub = path.join(dir, 'opencode')
    fs.writeFileSync(stub, [
      '#!/usr/bin/env bash',
      'printf \'MODEL_ROUTER_PROFILE=%s\\n\' "$MODEL_ROUTER_PROFILE" > "$STUB_OUT"',
      'printf \'ARGC:%s\\n\' "$#" >> "$STUB_OUT"',
      'for arg in "$@"; do printf \'ARG:%s\\n\' "$arg" >> "$STUB_OUT"; done',
      'exit 0',
      '',
    ].join('\n'))
    fs.chmodSync(stub, 0o755)
    const run = spawnSync('bash', [ocpScript(), 'review', '--model', 'x/y'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, STUB_OUT: out },
    })
    assert.equal(run.status, 0, `stub launch must succeed (stderr: ${run.stderr})`)
    const lines = fs.readFileSync(out, 'utf8').split('\n')
    assert.ok(lines.includes('MODEL_ROUTER_PROFILE=review'), `profile must be bound, got: ${lines.join(' | ')}`)
    assert.ok(lines.includes('ARGC:3'), `--standalone and two args must be forwarded as 3 argv entries, got: ${lines.join(' | ')}`)
    assert.ok(lines.includes('ARG:--standalone'), '--standalone must be its own argv entry')
    assert.ok(lines.includes('ARG:--model'), '--model must be its own argv entry')
    assert.ok(lines.includes('ARG:x/y'), 'model value must be its own argv entry')
    assert.ok(!lines.some((l) => l.includes('--standalone --model')), 'args must not be joined into one entry')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 7b. extends: profile distribution inherits base infrastructure (real files in TMP_BASE)
function extendsDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_BASE, prefix))
}

test('loadConfig extends: merges base infra with profile categories', () => {
  const dir = extendsDir('router-extends-merge-')
  const base = path.join(dir, 'base.json')
  const profile = path.join(dir, 'profile.json')
  fs.writeFileSync(base, JSON.stringify({ classification: { baseUrl: 'https://base.test' }, audit: { path: 'a.log' } }))
  fs.writeFileSync(profile, JSON.stringify({ extends: './base.json', categories: { default: { balanced: ['p/haiku'] } } }))
  try {
    const config = loadConfig(profile)
    assert.equal(config.classification.baseUrl, 'https://base.test')
    assert.equal(config.audit.path, 'a.log')
    assert.deepEqual(config.categories, { default: { balanced: ['p/haiku'] } })
    assert.equal(config.extends, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: arrays are replaced, not concatenated', () => {
  const dir = extendsDir('router-extends-array-')
  const base = path.join(dir, 'base.json')
  const profile = path.join(dir, 'profile.json')
  fs.writeFileSync(base, JSON.stringify({
    categories: { default: { balanced: ['p/sonnet', 'p/opus'] } },
  }))
  fs.writeFileSync(profile, JSON.stringify({
    extends: './base.json',
    categories: { default: { balanced: ['p/haiku'] } },
  }))
  try {
    const config = loadConfig(profile)
    assert.deepEqual(config.categories.default.balanced, ['p/haiku'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: absent keeps the file unchanged', () => {
  const dir = extendsDir('router-extends-none-')
  const file = path.join(dir, 'config.json')
  fs.writeFileSync(file, JSON.stringify({
    enabled: true,
    categories: { default: { balanced: ['p/haiku'] } },
  }))
  try {
    const config = loadConfig(file)
    assert.equal(config.enabled, true)
    assert.deepEqual(config.categories.default.balanced, ['p/haiku'])
    assert.equal('extends' in config, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: cycle A→B→A is fail-open, local config kept', () => {
  const dir = extendsDir('router-extends-cycle-')
  const a = path.join(dir, 'a.json')
  const b = path.join(dir, 'b.json')
  fs.writeFileSync(a, JSON.stringify({
    extends: './b.json', marker: 'a', categories: { default: { balanced: ['p/haiku'] } },
  }))
  fs.writeFileSync(b, JSON.stringify({ extends: './a.json', markerB: 'b' }))
  try {
    const config = loadConfig(a)
    assert.equal(config.marker, 'a')
    assert.deepEqual(config.categories.default.balanced, ['p/haiku'])
    assert.equal(config.extends, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: missing base is fail-open', () => {
  const dir = extendsDir('router-extends-missing-')
  const profile = path.join(dir, 'profile.json')
  fs.writeFileSync(profile, JSON.stringify({
    extends: './does-not-exist.json',
    marker: 'profile',
    categories: { default: { balanced: ['p/haiku'] } },
  }))
  try {
    const config = loadConfig(profile)
    assert.equal(config.marker, 'profile')
    assert.deepEqual(config.categories.default.balanced, ['p/haiku'])
    assert.equal(config.extends, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: ../ resolves relative to the declaring file', () => {
  const dir = extendsDir('router-extends-rel-')
  const sub = path.join(dir, 'sub')
  fs.mkdirSync(sub)
  const base = path.join(dir, 'base.json')
  const profile = path.join(sub, 'profile.json')
  fs.writeFileSync(base, JSON.stringify({ classification: { baseUrl: 'https://up.test' } }))
  fs.writeFileSync(profile, JSON.stringify({ extends: '../base.json', marker: 'profile' }))
  try {
    const config = loadConfig(profile)
    assert.equal(config.classification.baseUrl, 'https://up.test')
    assert.equal(config.marker, 'profile')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: ../ resolves from the real path when the active config is a symlink', () => {
  const dir = extendsDir('router-extends-symlink-')
  const sub = path.join(dir, 'profiles')
  fs.mkdirSync(sub)
  const base = path.join(dir, 'base.json')
  const profile = path.join(sub, 'oc.json')
  const active = path.join(dir, 'active.json')
  fs.writeFileSync(base, JSON.stringify({
    classification: { baseUrl: 'https://symlink-base.test' },
    debug: { enabled: true, dryRun: false },
  }))
  fs.writeFileSync(profile, JSON.stringify({
    extends: '../base.json',
    categories: { default: { balanced: ['p/haiku'] } },
  }))
  fs.symlinkSync(profile, active)
  try {
    // The symlink lives in `dir`, where `../base.json` would point outside `dir`.
    // `extends` must resolve from `dir/profiles/oc.json` (the real file) instead.
    const config = loadConfig(active)
    assert.equal(config.classification.baseUrl, 'https://symlink-base.test')
    assert.equal(config.debug.enabled, true)
    assert.equal(config.debug.dryRun, false)
    assert.deepEqual(config.categories, { default: { balanced: ['p/haiku'] } })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadConfig extends: ../ direct parent dir (non-symlink) still resolves', () => {
  const dir = extendsDir('router-extends-parent-')
  const sub = path.join(dir, 'nested')
  fs.mkdirSync(sub)
  const base = path.join(dir, 'base.json')
  const profile = path.join(sub, 'profile.json')
  fs.writeFileSync(base, JSON.stringify({ audit: { path: 'parent.log' } }))
  fs.writeFileSync(profile, JSON.stringify({ extends: '../base.json', marker: 'nested' }))
  try {
    const config = loadConfig(profile)
    assert.equal(config.audit.path, 'parent.log')
    assert.equal(config.marker, 'nested')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: loaded summary reports the resolved extends path', async () => {
  const dir = extendsDir('router-extends-summary-')
  const base = path.join(dir, 'base.json')
  const profile = path.join(dir, 'profile.json')
  const debugPath = path.join(dir, 'debug.log')
  fs.writeFileSync(base, JSON.stringify({
    classification: { provider: 'laya', baseUrl: 'https://base.test', cacheTtlMs: 0, auth: { type: 'none' } },
  }))
  fs.writeFileSync(profile, JSON.stringify({
    extends: './base.json',
    categories: { default: { balanced: ['p/haiku'] } },
    debug: { enabled: true, path: debugPath },
  }))
  try {
    let beforeHook
    const ctx = {
      options: { configPath: profile },
      model: { list: () => [] },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'extends summary probe' } })
    const line = fs.readFileSync(debugPath, 'utf8').split('\n').find((l) => l.includes('loaded:'))
    assert.ok(line, 'loaded: line present')
    assert.ok(line.includes(`extends=${base}`), `summary contains extends=${base}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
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

await testAsync('ModelRouterPlugin: auth.tokenFile supplies Bearer token', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-token-file-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  const tokenPath = path.join(dir, 'laya.token')
  fs.writeFileSync(tokenPath, '  file-secret\n')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-file.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: tokenPath },
    },
    debug: { enabled: true, path: debugPath },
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
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
    assert.equal(authorization, 'Bearer file-secret')
    const log = fs.readFileSync(debugPath, 'utf8')
    assert.ok(log.includes(`token=file:${tokenPath}`), 'loaded log names the file source')
    assert.equal(log.includes('file-secret'), false, 'token value must never be logged')
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: unreadable tokenFile disables Laya and names the cause', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-token-file-missing-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  const tokenPath = path.join(dir, 'absent.token')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-file.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: tokenPath },
    },
    debug: { enabled: true, path: debugPath },
  })))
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
    assert.equal(fetchCalls, 0, 'no request without a token')
    const log = fs.readFileSync(debugPath, 'utf8')
    assert.match(log, /inactive: no token/)
    assert.ok(log.includes(`tokenFile unreadable: ${tokenPath}`), 'cause names the path')
    assert.equal(log.includes('token=none'), true)
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: token precedence options > tokenFile > tokenEnv', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-token-precedence-'))
  const configFile = path.join(dir, 'config.json')
  const tokenPath = path.join(dir, 'laya.token')
  fs.writeFileSync(tokenPath, 'file-token\n')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-order.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: tokenPath, tokenEnv: 'ROUTER_TEST_FILE_ENV_TOKEN' },
    },
  })))
  process.env.ROUTER_TEST_FILE_ENV_TOKEN = 'env-token'
  const originalFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (_url, options) => {
    seen.push(options.headers.Authorization)
    return {
      ok: true,
      json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }),
    }
  }
  async function route(options) {
    let beforeHook
    const ctx = {
      options: { configPath: configFile, ...options },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
  }
  try {
    await route({ token: 'options-token' })
    await route({})
    assert.equal(seen[0], 'Bearer options-token')
    assert.equal(seen[1], 'Bearer file-token')
  } finally {
    delete process.env.ROUTER_TEST_FILE_ENV_TOKEN
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('ModelRouterPlugin: fallback does not inherit Laya tokenFile', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-token-file-fallback-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  const tokenPath = path.join(dir, 'laya.token')
  fs.writeFileSync(tokenPath, 'laya-file-token\n')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-file-isolated.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: tokenPath },
      fallback: {
        enabled: true, baseUrl: 'https://fallback-file-isolated.test', model: 'small',
        auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_FALLBACK_TOKEN' },
      },
    },
    debug: { enabled: true, path: debugPath },
  })))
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
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    const input = { prompt: 'please OCR this screenshot' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(requests.length, 1, 'fallback must not be called without its own auth')
    assert.match(requests[0].url, /^https:\/\/laya-file-isolated\.test/)
    assert.equal(requests[0].authorization, 'Bearer laya-file-token')
    assert.equal(requests.some((request) => request.url.startsWith('https://fallback-file-isolated.test')), false)
    assert.match(fs.readFileSync(debugPath, 'utf8'), /fallback skipped: no auth/)
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Regression: an unreadable tokenFile must fall through to tokenEnv, not disable auth.
await testAsync('ModelRouterPlugin: unreadable tokenFile falls back to tokenEnv', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-tokenfile-env-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  const tokenPath = path.join(dir, 'absent.token')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-env-fallback.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: tokenPath, tokenEnv: 'ROUTER_TEST_ENV_TOKEN' },
    },
    debug: { enabled: true, path: debugPath },
  })))
  process.env.ROUTER_TEST_ENV_TOKEN = 'env-secret'
  const originalFetch = globalThis.fetch
  let authorization
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization
    return { ok: true, json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }) }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
    assert.equal(authorization, 'Bearer env-secret', 'env token used after tokenFile failure')
    const log = fs.readFileSync(debugPath, 'utf8')
    assert.ok(log.includes(`tokenFile unreadable: ${tokenPath}`), 'failure cause logged')
    assert.ok(log.includes('token=env:ROUTER_TEST_ENV_TOKEN'), 'source reports env fallback')
    assert.equal(log.includes('env-secret'), false, 'token value never logged')
  } finally {
    delete process.env.ROUTER_TEST_ENV_TOKEN
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Empty token file: explicit `tokenFile empty` cause, then tokenEnv fallback.
await testAsync('ModelRouterPlugin: empty tokenFile logs cause then uses tokenEnv', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-tokenfile-empty-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  const tokenPath = path.join(dir, 'blank.token')
  fs.writeFileSync(tokenPath, '   \n')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-empty-fallback.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: tokenPath, tokenEnv: 'ROUTER_TEST_EMPTY_ENV_TOKEN' },
    },
    debug: { enabled: true, path: debugPath },
  })))
  process.env.ROUTER_TEST_EMPTY_ENV_TOKEN = 'env-after-empty'
  const originalFetch = globalThis.fetch
  let authorization
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization
    return { ok: true, json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }) }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
    assert.equal(authorization, 'Bearer env-after-empty')
    const log = fs.readFileSync(debugPath, 'utf8')
    assert.match(log, /tokenFile empty: /)
    assert.equal(log.includes('tokenFile unreadable: \n'), false, 'no empty path reported')
  } finally {
    delete process.env.ROUTER_TEST_EMPTY_ENV_TOKEN
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// `~/` in tokenFile resolves against the home directory; loose perms warn but do not fail.
await testAsync('ModelRouterPlugin: tokenFile expands ~/ and warns on loose permissions', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-tokenfile-home-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  const tokenPath = path.join(dir, 'router-token')
  fs.writeFileSync(tokenPath, 'home-secret\n')
  fs.chmodSync(tokenPath, 0o644)
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-home.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenFile: '~/router-token' },
    },
    debug: { enabled: true, path: debugPath },
  })))
  const previousHome = process.env.HOME
  process.env.HOME = dir
  const originalFetch = globalThis.fetch
  let authorization
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization
    return { ok: true, json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }) }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
    assert.equal(authorization, 'Bearer home-secret', '~/ tokenFile resolved')
    const log = fs.readFileSync(debugPath, 'utf8')
    assert.ok(log.includes(`token=file:~/router-token`), 'source keeps the configured path')
    assert.match(log, /tokenFile permissions: .*readable by group\/other/)
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// auth without an explicit type must still resolve tokenFile (no silent unauthenticated call).
await testAsync('ModelRouterPlugin: auth without type resolves tokenFile', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-tokenfile-notype-'))
  const configFile = path.join(dir, 'config.json')
  const tokenPath = path.join(dir, 'laya.token')
  fs.writeFileSync(tokenPath, 'notype-secret\n')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-notype.test', cacheTtlMs: 0,
      auth: { tokenFile: tokenPath },
    },
  })))
  const originalFetch = globalThis.fetch
  let authorization
  globalThis.fetch = async (_url, options) => {
    authorization = options.headers.Authorization
    return { ok: true, json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }) }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
    assert.equal(authorization, 'Bearer notype-secret')
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Fallback tokenFile failure falls back to its own tokenEnv; never reuses the Laya token.
await testAsync('ModelRouterPlugin: fallback unreadable tokenFile uses its own tokenEnv', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-fallback-env-'))
  const configFile = path.join(dir, 'config.json')
  const tokenPath = path.join(dir, 'absent-fallback.token')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-fb-env.test', cacheTtlMs: 0,
      auth: { type: 'bearer', tokenEnv: 'ROUTER_TEST_MISSING_LAYA_TOKEN' },
      fallback: {
        enabled: true, baseUrl: 'https://fallback-fb-env.test', model: 'small',
        auth: { type: 'bearer', tokenFile: tokenPath, tokenEnv: 'ROUTER_TEST_FALLBACK_ENV_TOKEN' },
      },
    },
  })))
  delete process.env.ROUTER_TEST_MISSING_LAYA_TOKEN
  process.env.ROUTER_TEST_FALLBACK_ENV_TOKEN = 'fallback-env-secret'
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, authorization: options.headers.Authorization })
    if (url.startsWith('https://fallback-fb-env.test')) {
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"category":"code","level":"economy"}' } }] }) }
    }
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
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a model for this request' } })
    const fallback = requests.find((request) => request.url.startsWith('https://fallback-fb-env.test'))
    assert.ok(fallback, 'fallback called')
    assert.equal(fallback.authorization, 'Bearer fallback-env-secret')
    assert.notEqual(fallback.authorization, 'Bearer laya-only-token', 'Laya token never reused')
  } finally {
    delete process.env.ROUTER_TEST_FALLBACK_ENV_TOKEN
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Audit JSONL must never contain the token value.
await testAsync('ModelRouterPlugin: audit JSONL never contains the token', async () => {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'router-audit-token-'))
  const configFile = path.join(dir, 'config.json')
  const auditPath = path.join(dir, 'audit.jsonl')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    classification: {
      provider: 'laya', baseUrl: 'https://laya-audit.test', cacheTtlMs: 0,
      auth: { type: 'none' },
    },
    audit: { enabled: true, path: auditPath },
  })))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ answers: { q1: { choice: 'code', confidence: 0.9 } } }) })
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile, token: 'audit-secret-token' },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a code model' } })
    const lines = fs.readFileSync(auditPath, 'utf8').split('\n').filter(Boolean)
    assert.ok(lines.length >= 1, 'audit line written')
    for (const line of lines) {
      assert.equal(line.includes('audit-secret-token'), false, 'token absent from audit entry')
    }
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

// 9. config precedence: user config is the new link between local and default
test('userConfigPath: honours XDG_CONFIG_HOME', () => {
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = '/tmp/xdg-router-test'
  try {
    assert.equal(userConfigPath(), path.join('/tmp/xdg-router-test', 'opencode', 'model-router.config.json'))
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  }
})

test('selectConfigPath: user config used when local absent and user present', () => {
  const selected = selectConfigPath({
    localExists: false,
    userExists: true,
    userPath: '/home/u/.config/opencode/model-router.config.json',
    defaultPath: '/module/config.json',
  })
  assert.equal(selected, '/home/u/.config/opencode/model-router.config.json')
})

test('selectConfigPath: user config ignored when absent → module default', () => {
  const selected = selectConfigPath({
    localExists: false,
    userExists: false,
    defaultPath: '/module/config.json',
  })
  assert.equal(selected, '/module/config.json')
})

test('selectConfigPath: local beats user, env beats local, option beats everything', () => {
  const base = { localPath: '/module/config.local.json', localExists: true, userExists: true, userPath: '/u/config.json', defaultPath: '/module/config.json' }
  assert.equal(selectConfigPath(base), '/module/config.local.json')
  assert.equal(selectConfigPath({ ...base, envConfigPath: '/env/config.json' }), '/env/config.json')
  assert.equal(selectConfigPath({ ...base, envConfigPath: '/env/config.json', optionConfigPath: '/opt/config.json' }), '/opt/config.json')
})

test('resolveConfigPath: module local config still wins over any user config', () => {
  const localPath = path.join(path.dirname(fileURLToPath(new URL('../index.js', import.meta.url))), 'config.local.json')
  const previousProfile = process.env.MODEL_ROUTER_PROFILE
  const previousProfiles = process.env.MODEL_ROUTER_PROFILES
  delete process.env.MODEL_ROUTER_PROFILE
  delete process.env.MODEL_ROUTER_PROFILES
  try {
    if (fs.existsSync(localPath)) {
      assert.equal(resolveConfigPath(), localPath)
    } else {
      assert.notEqual(resolveConfigPath(), localPath, 'absent local config must not be selected')
    }
  } finally {
    if (previousProfile === undefined) delete process.env.MODEL_ROUTER_PROFILE
    else process.env.MODEL_ROUTER_PROFILE = previousProfile
    if (previousProfiles === undefined) delete process.env.MODEL_ROUTER_PROFILES
    else process.env.MODEL_ROUTER_PROFILES = previousProfiles
  }
})

async function runIntegrationFallback(credential, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-fallback-integration-'))
  const configFile = path.join(dir, 'config.json')
  const debugPath = path.join(dir, 'debug.log')
  fs.writeFileSync(configFile, JSON.stringify(baseConfig({
    rules: { strong: {}, weak: {} },
    classification: {
      provider: 'laya', baseUrl: 'https://laya-integration.test', cacheTtlMs: 0,
      auth: { type: 'none' },
      fallback: {
        enabled: true, baseUrl: 'https://fallback-integration.test', model: 'small',
        auth: { type: 'integration', integrationID: 'opencode' },
        ...extra.fallback,
      },
    },
    debug: { enabled: true, path: debugPath },
  })))
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, headers: options.headers, authorization: options.headers.Authorization })
    if (url.startsWith('https://fallback-integration.test')) {
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"category":"code","level":"economy"}' } }] }) }
    }
    return { ok: false, status: 503, json: async () => ({}) }
  }
  let beforeHook
  try {
    const ctx = {
      options: { configPath: configFile, token: extra.layaToken },
      model: { list: () => registry() },
      tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
      integration: {
        connection: {
          active: (id) => extra.active ? extra.active(id) : { id, integrationID: id },
          resolve: () => credential,
        },
      },
    }
    ModelRouterPlugin(ctx).next()
    await beforeHook({ tool: 'subagent', input: { prompt: 'choose a generic model' } })
    return {
      requests,
      fallback: requests.find((request) => request.url.startsWith('https://fallback-integration.test')),
      debug: fs.readFileSync(debugPath, 'utf8'),
    }
  } finally {
    globalThis.fetch = originalFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// auth.type "integration": key credential from the OpenCode integration → Bearer.
await testAsync('ModelRouterPlugin: fallback integration key credential is used', async () => {
  const { fallback } = await runIntegrationFallback({ type: 'key', key: 'k' })
  assert.ok(fallback, 'fallback called')
  assert.equal(fallback.authorization, 'Bearer k')
})

// auth.type "integration": oauth credential uses `access`.
await testAsync('ModelRouterPlugin: fallback integration oauth credential is used', async () => {
  const { fallback } = await runIntegrationFallback({ type: 'oauth', access: 'a' })
  assert.ok(fallback, 'fallback called')
  assert.equal(fallback.authorization, 'Bearer a')
})

// No active connection → fallback skipped, no network call, cause logged.
await testAsync('ModelRouterPlugin: fallback integration without connection is skipped', async () => {
  const { fallback, debug } = await runIntegrationFallback(null, { active: () => null })
  assert.equal(fallback, undefined, 'no fallback request')
  assert.match(debug, /integration not connected: opencode/)
})

// fallback.headers are merged without touching a non-empty Authorization.
await testAsync('ModelRouterPlugin: fallback.headers merged alongside Authorization', async () => {
  const { fallback } = await runIntegrationFallback(
    { type: 'key', key: 'k' },
    { fallback: { headers: { 'x-opencode-session': 'sess-1', 'x-empty': '' } } },
  )
  assert.ok(fallback, 'fallback called')
  assert.equal(fallback.authorization, 'Bearer k')
  assert.equal(fallback.headers['x-opencode-session'], 'sess-1')
  assert.equal('x-empty' in fallback.headers, false, 'empty custom header dropped')
})

// Fallback integration never inherits the Laya token.
await testAsync('ModelRouterPlugin: fallback integration never inherits Laya token', async () => {
  const { fallback } = await runIntegrationFallback({ type: 'key', key: 'other-key' }, { layaToken: 'laya-only-token' })
  assert.ok(fallback, 'fallback called')
  assert.equal(fallback.authorization, 'Bearer other-key')
  assert.notEqual(fallback.authorization, 'Bearer laya-only-token')
})

// fallback parse failure: valid JSON without `category` → missing category, no throw.
await testAsync('callFallback: JSON without category logs missing category + metadata', async () => {
  const originalFetch = globalThis.fetch
  const lines = []
  try {
    globalThis.fetch = async () => ({
      ok: true,
      text: async () => JSON.stringify({
        model: 'small-x',
        choices: [{ message: { content: '{"level":"economy"}' }, finish_reason: 'stop' }],
      }),
    })
    const config = baseConfig({
      classification: {
        provider: 'laya', cacheTtlMs: 0,
        fallback: { enabled: true, baseUrl: 'https://fallback-missing.test', model: 'small', auth: { type: 'none' } },
      },
      debug: { enabled: true },
    })
    const classify = makeClassifier(config, { ok: false, token: null, source: 'none' }, (m) => lines.push(m))
    const res = await classify('fallback missing category probe')
    assert.equal(res, null)
    const joined = lines.join('\n')
    assert.match(joined, /miss missing category/)
    assert.match(joined, /finish_reason=stop/)
    assert.match(joined, /model=small-x/)
    assert.match(joined, /fallback raw:.*level/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// fallback parse failure: non-JSON body → invalid json cause, no throw.
await testAsync('callFallback: non-JSON body logs invalid json', async () => {
  const originalFetch = globalThis.fetch
  const lines = []
  try {
    globalThis.fetch = async () => ({ ok: true, text: async () => 'not json at all' })
    const config = baseConfig({
      classification: {
        provider: 'laya', cacheTtlMs: 0,
        fallback: { enabled: true, baseUrl: 'https://fallback-invalid.test', model: 'small', auth: { type: 'none' } },
      },
      debug: { enabled: true },
    })
    const classify = makeClassifier(config, { ok: false, token: null, source: 'none' }, (m) => lines.push(m))
    const res = await classify('fallback invalid json probe')
    assert.equal(res, null)
    const joined = lines.join('\n')
    assert.match(joined, /miss invalid json/)
    assert.match(joined, /fallback raw: not json at all/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// fallback body: default max_tokens is 200; explicit maxTokens is forwarded.
await testAsync('callFallback: default max_tokens is 200', async () => {
  const originalFetch = globalThis.fetch
  let body
  try {
    globalThis.fetch = async (_url, options) => {
      body = JSON.parse(options.body)
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"category":"code"}' } }] }) }
    }
    const config = baseConfig({
      classification: {
        provider: 'laya', cacheTtlMs: 0,
        fallback: { enabled: true, baseUrl: 'https://fallback-maxtokens.test', model: 'small', auth: { type: 'none' } },
      },
    })
    const classify = makeClassifier(config, { ok: false, token: null, source: 'none' }, () => {})
    const res = await classify('default max tokens probe')
    assert.equal(body.max_tokens, 200)
    assert.equal(res.category, 'code')
  } finally {
    globalThis.fetch = originalFetch
  }
})

await testAsync('callFallback: explicit maxTokens is forwarded', async () => {
  const originalFetch = globalThis.fetch
  let body
  try {
    globalThis.fetch = async (_url, options) => {
      body = JSON.parse(options.body)
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"category":"code"}' } }] }) }
    }
    const config = baseConfig({
      classification: {
        provider: 'laya', cacheTtlMs: 0,
        fallback: {
          enabled: true, baseUrl: 'https://fallback-maxtokens-custom.test', model: 'small',
          maxTokens: 321, auth: { type: 'none' },
        },
      },
    })
    const classify = makeClassifier(config, { ok: false, token: null, source: 'none' }, () => {})
    const res = await classify('custom max tokens probe')
    assert.equal(body.max_tokens, 321)
    assert.equal(res.category, 'code')
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── launch-time profile selection (MODEL_ROUTER_PROFILE) ────────────────────

function saveEnv(...names) {
  return Object.fromEntries(names.map((n) => [n, process.env[n]]))
}

function restoreEnv(saved) {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

function profileCtx(configFile) {
  let beforeHook
  const ctx = {
    options: configFile ? { configPath: configFile } : {},
    model: { list: () => registry() },
    tool: { hook: (_name, callback) => { beforeHook = callback; return [] } },
  }
  ModelRouterPlugin(ctx).next()
  return beforeHook
}

function captureStderr() {
  const original = process.stderr.write
  let text = ''
  process.stderr.write = (chunk) => { text += String(chunk); return true }
  return { text: () => text, restore: () => { process.stderr.write = original } }
}

test('normalizeProfileName: accepts safe names and strips .json', () => {
  assert.equal(normalizeProfileName('review'), 'review')
  assert.equal(normalizeProfileName('  fast.json  '), 'fast')
  assert.equal(normalizeProfileName('team-a.v2'), 'team-a.v2')
  assert.equal(normalizeProfileName('UPPER_case-1'), 'UPPER_case-1')
})

test('normalizeProfileName: rejects traversal and path-like names', () => {
  for (const bad of ['../x', '/etc/passwd', '..', '.', 'a/b', 'a\\b', '', '   ', 'a b', null, 42]) {
    assert.equal(normalizeProfileName(bad), null, `expected null for ${JSON.stringify(bad)}`)
  }
})

test('profilesDir: env override, trim, ~ expansion, empty → default', () => {
  const saved = saveEnv('MODEL_ROUTER_PROFILES')
  try {
    delete process.env.MODEL_ROUTER_PROFILES
    assert.equal(profilesDir(), path.join(os.homedir(), '.config', 'opencode', 'model-router.profiles'))
    process.env.MODEL_ROUTER_PROFILES = '  /tmp/my-profiles  '
    assert.equal(profilesDir(), '/tmp/my-profiles')
    process.env.MODEL_ROUTER_PROFILES = '~/proto'
    assert.equal(profilesDir(), path.join(os.homedir(), 'proto'))
    process.env.MODEL_ROUTER_PROFILES = '   '
    assert.equal(profilesDir(), path.join(os.homedir(), '.config', 'opencode', 'model-router.profiles'))
  } finally {
    restoreEnv(saved)
  }
})

test('profileConfigPath: joins under profiles dir, rejects invalid names', () => {
  assert.equal(profileConfigPath('review', '/profiles'), path.join('/profiles', 'review.json'))
  assert.equal(profileConfigPath('review.json', '/profiles'), path.join('/profiles', 'review.json'))
  assert.equal(profileConfigPath('../x', '/profiles'), null)
  assert.equal(profileConfigPath('/etc/passwd', '/profiles'), null)
})

test('resolveProfileConfigPath: absent / invalid / missing / ok', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-status-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  try {
    delete process.env.MODEL_ROUTER_PROFILE
    assert.equal(resolveProfileConfigPath().status, 'absent')

    process.env.MODEL_ROUTER_PROFILE = '../x'
    assert.equal(resolveProfileConfigPath().status, 'invalid')

    process.env.MODEL_ROUTER_PROFILES = dir
    process.env.MODEL_ROUTER_PROFILE = 'missing'
    assert.equal(resolveProfileConfigPath().status, 'missing')

    fs.writeFileSync(path.join(dir, 'present.json'), '{}')
    process.env.MODEL_ROUTER_PROFILE = 'present'
    const ok = resolveProfileConfigPath()
    assert.equal(ok.status, 'ok')
    assert.equal(ok.file, path.join(dir, 'present.json'))
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('selectConfigPath: profile beats option, env, local and user', () => {
  const base = {
    optionConfigPath: '/opt/config.json',
    envConfigPath: '/env/config.json',
    localPath: '/module/config.local.json', localExists: true,
    userExists: true, userPath: '/u/config.json', defaultPath: '/module/config.json',
  }
  assert.equal(selectConfigPath({ ...base, profilePath: '/profiles/review.json' }), '/profiles/review.json')
  assert.equal(selectConfigPath(base), '/opt/config.json')
})

test('resolveConfigPath: validated profile beats options.configPath', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-resolve-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  try {
    const profileFile = path.join(dir, 'review.json')
    fs.writeFileSync(profileFile, '{}')
    process.env.MODEL_ROUTER_PROFILES = dir
    process.env.MODEL_ROUTER_PROFILE = 'review'
    const resolved = resolveProfileConfigPath()
    assert.equal(resolveConfigPath('/opt/config.json', resolved.file), profileFile)
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: file routes the delegation and warns once when overriding configPath', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-plugin-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  const warning = captureStderr()
  try {
    const profiles = path.join(dir, 'profiles')
    fs.mkdirSync(profiles)
    fs.writeFileSync(path.join(profiles, 'review.json'), JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/haiku'] }, default: { balanced: ['p/haiku'] } },
    })))
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))

    process.env.MODEL_ROUTER_PROFILES = profiles
    process.env.MODEL_ROUTER_PROFILE = 'review'
    const beforeHook = profileCtx(optionFile)
    const input = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    await beforeHook({ tool: 'subagent', input: { prompt: 'bug in auth' } })
    assert.equal(input.model, 'p/haiku')
    const overrides = warning.text().split('\n').filter((l) => l.includes('overrides options.configPath'))
    assert.equal(overrides.length, 1, 'override warning emitted exactly once per activation')
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: unknown profile warns once and falls back to global config', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-missing-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  const warning = captureStderr()
  try {
    const profiles = path.join(dir, 'profiles')
    fs.mkdirSync(profiles)
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = profiles
    process.env.MODEL_ROUTER_PROFILE = 'nope'

    const beforeHook = profileCtx(optionFile)
    const first = { prompt: 'refactor this module' }
    const second = { prompt: 'refactor that module' }
    await beforeHook({ tool: 'subagent', input: first })
    process.env.MODEL_ROUTER_PROFILE = ' nope'
    await beforeHook({ tool: 'subagent', input: second })
    assert.equal(first.model, 'p/sonnet', 'fallback global config still routes')
    assert.equal(second.model, 'p/sonnet')
    const warnings = warning.text().split('\n').filter((l) => l.includes('not found at'))
    assert.equal(warnings.length, 1, 'missing-profile warning emitted exactly once')
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: invalid profile name warns and never reads outside the directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-invalid-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  const warning = captureStderr()
  try {
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = dir
    process.env.MODEL_ROUTER_PROFILE = '../x'

    const beforeHook = profileCtx(optionFile)
    const input = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    // Same name with surrounding whitespace must not produce a second warning.
    process.env.MODEL_ROUTER_PROFILE = ' ../x'
    await beforeHook({ tool: 'subagent', input: { prompt: 'bug in auth' } })
    assert.equal(input.model, 'p/sonnet', 'invalid profile falls back to global config')
    const warns = warning.text().split('\n').filter((l) => l.includes('not a valid profile name'))
    assert.equal(warns.length, 1, 'repeated invalid profile (padded or not) warns once')
    assert.ok(warns[0].includes('../x'), 'warning names ../x')
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: two distinct invalid names each warn exactly once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-two-invalid-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  const warning = captureStderr()
  try {
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = dir

    const beforeHook = profileCtx(optionFile)
    process.env.MODEL_ROUTER_PROFILE = '../x'
    const first = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input: first })
    assert.equal(first.model, 'p/sonnet')

    process.env.MODEL_ROUTER_PROFILE = '../y'
    const second = { prompt: 'refactor that module' }
    await beforeHook({ tool: 'subagent', input: second })
    assert.equal(second.model, 'p/sonnet')

    const warns = warning.text().split('\n').filter((l) => l.includes('not a valid profile name'))
    assert.equal(warns.length, 2, 'two distinct invalid names each warn once')
    assert.ok(warns.some((l) => l.includes('"../x"')), 'first warning names ../x')
    assert.ok(warns.some((l) => l.includes('"../y"')), 'second warning names ../y')
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: two distinct unknown names each warn exactly once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-two-missing-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  const warning = captureStderr()
  try {
    const profiles = path.join(dir, 'profiles')
    fs.mkdirSync(profiles)
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = profiles

    const beforeHook = profileCtx(optionFile)
    for (const name of ['nope', 'other']) {
      process.env.MODEL_ROUTER_PROFILE = name
      const input = { prompt: 'refactor this module' }
      await beforeHook({ tool: 'subagent', input })
      assert.equal(input.model, 'p/sonnet', 'fallback global config still routes')
    }
    const warns = warning.text().split('\n').filter((l) => l.includes('not found at'))
    assert.equal(warns.length, 2, 'two distinct missing names each warn once')
    assert.ok(warns.some((l) => l.includes('"nope"')), 'first warning names nope')
    assert.ok(warns.some((l) => l.includes('"other"')), 'second warning names other')
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: selected config missing outside a profile warns once instead of silence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-no-config-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES', 'MODEL_ROUTER_CONFIG')
  const warning = captureStderr()
  try {
    delete process.env.MODEL_ROUTER_PROFILE
    delete process.env.MODEL_ROUTER_CONFIG
    const missing = path.join(dir, 'absent.json')
    const beforeHook = profileCtx(missing)
    const input = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    await beforeHook({ tool: 'subagent', input: { prompt: 'bug in auth' } })
    assert.equal(input.model, undefined, 'no routing without a readable config (fail-open)')
    const warns = warning.text().split('\n').filter((l) => l.includes('missing, unreadable or invalid JSON'))
    assert.equal(warns.length, 1, 'config-missing warning emitted exactly once per activation')
    assert.ok(warns[0].includes(missing), 'warning names the selected config path')
    assert.ok(warns[0].includes('routing disabled'), 'warning states routing is disabled')
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: invalid JSON fails open without routing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-badjson-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  const warning = captureStderr()
  try {
    const profiles = path.join(dir, 'profiles')
    fs.mkdirSync(profiles)
    fs.writeFileSync(path.join(profiles, 'broken.json'), '{ not json')
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = profiles
    process.env.MODEL_ROUTER_PROFILE = 'broken'

    const beforeHook = profileCtx(optionFile)
    const input = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(input.model, undefined, 'invalid JSON must not route')
    assert.ok(warning.text().includes('missing or unusable'))
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: explicit input.model still wins over the profile', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-model-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES')
  try {
    const profiles = path.join(dir, 'profiles')
    fs.mkdirSync(profiles)
    fs.writeFileSync(path.join(profiles, 'review.json'), JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/haiku'] }, default: { balanced: ['p/haiku'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = profiles
    process.env.MODEL_ROUTER_PROFILE = 'review'

    const beforeHook = profileCtx(undefined)
    const input = { model: 'caller/choice', prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(input.model, 'caller/choice')
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('profile: debug line records profile source and ignored configPath', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-debug-'))
  const saved = saveEnv('MODEL_ROUTER_PROFILE', 'MODEL_ROUTER_PROFILES', 'MODEL_ROUTER_DEBUG')
  const warning = captureStderr()
  try {
    const profiles = path.join(dir, 'profiles')
    fs.mkdirSync(profiles)
    const debugPath = path.join(dir, 'debug.log')
    fs.writeFileSync(path.join(profiles, 'review.json'), JSON.stringify(baseConfig({
      debug: { path: debugPath },
      categories: { code: { balanced: ['p/haiku'] }, default: { balanced: ['p/haiku'] } },
    })))
    const optionFile = path.join(dir, 'option.json')
    fs.writeFileSync(optionFile, JSON.stringify(baseConfig({
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/sonnet'] } },
    })))
    process.env.MODEL_ROUTER_PROFILES = profiles
    process.env.MODEL_ROUTER_PROFILE = 'review'
    process.env.MODEL_ROUTER_DEBUG = '1'

    const beforeHook = profileCtx(optionFile)
    const input = { prompt: 'refactor this module' }
    await beforeHook({ tool: 'subagent', input })
    assert.equal(input.model, 'p/haiku')
    const lines = fs.readFileSync(debugPath, 'utf8')
    assert.ok(lines.includes('profile: name=review source=MODEL_ROUTER_PROFILE'))
    assert.ok(lines.includes(`configPath-ignored=${path.resolve(optionFile)}`))
  } finally {
    warning.restore()
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('profile: two processes with distinct profiles resolve distinct paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-profile-isolation-'))
  try {
    const dirA = path.join(dir, 'a')
    const dirB = path.join(dir, 'b')
    fs.mkdirSync(dirA)
    fs.mkdirSync(dirB)
    fs.writeFileSync(path.join(dirA, 'fast.json'), '{}')
    fs.writeFileSync(path.join(dirB, 'review.json'), '{}')
    const moduleUrl = pathToFileURL(path.join(path.dirname(fileURLToPath(new URL('../index.js', import.meta.url))), 'index.js')).href
    const code = `import { resolveProfileConfigPath } from ${JSON.stringify(moduleUrl)}; const r = resolveProfileConfigPath(); process.stdout.write(r.status + ' ' + (r.file || ''))`
    const run = (profile, profiles) => execFileSync(process.execPath, ['--input-type=module', '-e', code], {
      env: { ...process.env, MODEL_ROUTER_PROFILE: profile, MODEL_ROUTER_PROFILES: profiles },
      encoding: 'utf8',
    })
    const a = run('fast', dirA)
    const b = run('review', dirB)
    assert.equal(a, `ok ${path.join(dirA, 'fast.json')}`)
    assert.equal(b, `ok ${path.join(dirB, 'review.json')}`)
    assert.notEqual(a, b)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── profile tool (model_router_profile) ────────────────────────────────────

function withProfileEnv(profiles, target, fn) {
  const prevProfiles = process.env.MODEL_ROUTER_PROFILES
  const prevConfig = process.env.MODEL_ROUTER_CONFIG
  process.env.MODEL_ROUTER_PROFILES = profiles
  process.env.MODEL_ROUTER_CONFIG = target
  try {
    return fn()
  } finally {
    if (prevProfiles === undefined) delete process.env.MODEL_ROUTER_PROFILES
    else process.env.MODEL_ROUTER_PROFILES = prevProfiles
    if (prevConfig === undefined) delete process.env.MODEL_ROUTER_CONFIG
    else process.env.MODEL_ROUTER_CONFIG = prevConfig
  }
}

function profileDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const profiles = path.join(dir, 'profiles')
  fs.mkdirSync(profiles)
  return { dir, profiles, target: path.join(dir, 'model-router.config.json') }
}

test('profilesDir: MODEL_ROUTER_PROFILES wins', () => {
  const prev = process.env.MODEL_ROUTER_PROFILES
  const profiles = path.join(TMP_BASE, 'profiles')
  process.env.MODEL_ROUTER_PROFILES = profiles
  try {
    assert.equal(profilesDir(), path.resolve(profiles))
  } finally {
    if (prev === undefined) delete process.env.MODEL_ROUTER_PROFILES
    else process.env.MODEL_ROUTER_PROFILES = prev
  }
})

test('profilesDir: defaults to ~/.config/opencode/model-router.profiles', () => {
  const prev = process.env.MODEL_ROUTER_PROFILES
  delete process.env.MODEL_ROUTER_PROFILES
  try {
    assert.equal(profilesDir(), path.join(os.homedir(), '.config', 'opencode', 'model-router.profiles'))
  } finally {
    if (prev !== undefined) process.env.MODEL_ROUTER_PROFILES = prev
  }
})

test('listProfiles: lists *.json, marks active, merges extends', () => {
  const { dir, profiles, target } = profileDir('router-ls-')
  try {
    fs.writeFileSync(path.join(profiles, 'base.json'), JSON.stringify({
      categories: { default: { balanced: ['p/haiku'] } },
      classification: { baseUrl: 'https://base.test' },
    }))
    fs.writeFileSync(path.join(profiles, 'alpha.json'), JSON.stringify({
      extends: './base.json',
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/haiku'] } },
    }))
    fs.writeFileSync(path.join(profiles, 'notes.txt'), 'ignored')
    fs.symlinkSync(path.join(profiles, 'alpha.json'), target)
    withProfileEnv(profiles, target, () => {
      const res = listProfiles(target)
      assert.equal(res.dir, profiles)
      assert.deepEqual(res.profiles.map((p) => p.name), ['alpha', 'base'])
      const alpha = res.profiles.find((p) => p.name === 'alpha')
      assert.equal(alpha.active, true)
      assert.equal(alpha.baseUrl, 'https://base.test')
      assert.equal(alpha.categories, 2)
      assert.equal(res.profiles.find((p) => p.name === 'base').active, false)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('listProfiles: empty/missing dir returns empty list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-ls-empty-'))
  const target = path.join(dir, 'cfg.json')
  try {
    withProfileEnv(path.join(dir, 'missing'), target, () => {
      assert.deepEqual(listProfiles(target).profiles, [])
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('activateProfile: points a symlink at the profile', () => {
  const { dir, profiles, target } = profileDir('router-switch-')
  try {
    fs.writeFileSync(path.join(profiles, 'alpha.json'), JSON.stringify({ classification: { baseUrl: 'https://a.test' } }))
    withProfileEnv(profiles, target, () => {
      const res = activateProfile(target, 'alpha')
      assert.equal(res.name, 'alpha')
      assert.equal(res.baseUrl, 'https://a.test')
      assert.equal(fs.realpathSync(target), fs.realpathSync(path.join(profiles, 'alpha.json')))
      assert.equal(fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), false, 'no temp symlink left behind')
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('activateProfile: unknown profile throws and leaves target untouched', () => {
  const { dir, profiles, target } = profileDir('router-switch-unknown-')
  try {
    fs.writeFileSync(target, '{"keep":true}')
    withProfileEnv(profiles, target, () => {
      assert.throws(() => activateProfile(target, 'ghost'), /profile not found/)
      assert.equal(fs.readFileSync(target, 'utf8'), '{"keep":true}')
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('activateProfile: refuses a regular file, force keeps a .bak backup', () => {
  const { dir, profiles, target } = profileDir('router-switch-force-')
  try {
    fs.writeFileSync(path.join(profiles, 'alpha.json'), '{}')
    fs.writeFileSync(target, '{"old":1}')
    withProfileEnv(profiles, target, () => {
      assert.throws(() => activateProfile(target, 'alpha'), /not a symlink/)
      assert.equal(fs.readFileSync(target, 'utf8'), '{"old":1}')
      activateProfile(target, 'alpha', { force: true })
      assert.equal(fs.lstatSync(target).isSymbolicLink(), true)
      assert.equal(fs.readFileSync(`${target}.bak`, 'utf8'), '{"old":1}')
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('activateProfile: rejects path traversal and invalid JSON', () => {
  const { dir, profiles, target } = profileDir('router-switch-bad-')
  try {
    fs.writeFileSync(path.join(profiles, 'broken.json'), '{not json')
    withProfileEnv(profiles, target, () => {
      assert.throws(() => activateProfile(target, '../evil'), /invalid profile name/)
      assert.throws(() => activateProfile(target, 'a/b'), /invalid profile name/)
      assert.throws(() => activateProfile(target, 'broken'), /invalid JSON/)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('activateProfile: rejects a profile symlink escaping the profiles dir', () => {
  const { dir, profiles, target } = profileDir('router-switch-escape-')
  try {
    const outside = path.join(dir, 'outside.json')
    fs.writeFileSync(outside, '{}')
    fs.symlinkSync(outside, path.join(profiles, 'leak.json'))
    withProfileEnv(profiles, target, () => {
      assert.throws(() => activateProfile(target, 'leak'), /outside profiles dir/)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('activateProfile: refuses a directory profile with a clear error', () => {
  const { dir, profiles, target } = profileDir('router-switch-dir-')
  try {
    fs.mkdirSync(path.join(profiles, 'dir.json'))
    withProfileEnv(profiles, target, () => {
      assert.throws(() => activateProfile(target, 'dir'), /not a regular file/)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('showProfile: whitelists fields and never leaks auth/token', () => {
  const { dir, profiles, target } = profileDir('router-show-')
  try {
    fs.writeFileSync(target, JSON.stringify({
      defaultCategory: 'code',
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/haiku'] } },
      classification: { baseUrl: 'https://show.test', auth: { type: 'token', token: 'top-secret' } },
      debug: { dryRun: true },
    }))
    withProfileEnv(profiles, target, () => {
      const res = showProfile(target)
      assert.equal(res.baseUrl, 'https://show.test')
      assert.equal(res.defaultCategory, 'code')
      assert.deepEqual(res.categories, ['code', 'default'])
      assert.equal(res.dryRun, true)
      const text = JSON.stringify(res)
      assert.equal(/auth|token|top-secret/.test(text), false, 'no secret fields in output')
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('showProfile: missing active config throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-show-missing-'))
  try {
    assert.throws(() => showProfile(path.join(dir, 'nope.json')), /no active config/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('model_router_profile: registers via ctx.tool.transform and serves ls/switch/show', async () => {
  const { dir, profiles, target } = profileDir('router-tool-')
  try {
    fs.writeFileSync(path.join(profiles, 'alpha.json'), JSON.stringify({
      defaultCategory: 'default',
      categories: { code: { balanced: ['p/sonnet'] }, default: { balanced: ['p/haiku'] } },
      classification: { baseUrl: 'https://alpha.test', auth: { type: 'token', token: 'super-secret' } },
      debug: { dryRun: true },
    }))
    withProfileEnv(profiles, target, () => {
      let added
      const ctx = {
        tool: {
          hook: () => [],
          transform: (cb) => { cb({ add: (tool) => { added = tool; return tool } }); return [] },
        },
      }
      ModelRouterPlugin(ctx).next()
      assert.ok(added, 'tool registered')
      assert.equal(added.name, 'model_router_profile')
      assert.deepEqual(added.input.properties.action.enum, ['ls', 'switch', 'show'])

      assert.match(added.execute({ action: 'ls' }).content, /alpha/)
      assert.match(added.execute({ action: 'switch', name: 'alpha' }).content, /active profile: alpha/)
      assert.equal(fs.realpathSync(target), fs.realpathSync(path.join(profiles, 'alpha.json')))

      const show = added.execute({ action: 'show' }).content
      assert.match(show, /https:\/\/alpha\.test/)
      assert.equal(/auth|super-secret/.test(show), false, 'show output has no secret')

      assert.match(added.execute({ action: 'nope' }).content, /unknown action/)
      assert.match(added.execute({ action: 'switch', name: 'ghost' }).content, /profile not found/)
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

await testAsync('model_router_profile: factory configPath option overrides MODEL_ROUTER_CONFIG', async () => {
  const base = TMP_BASE
  fs.mkdirSync(base, { recursive: true })
  const alphaDir = fs.mkdtempSync(path.join(base, 'router-factory-alpha-'))
  const betaDir = fs.mkdtempSync(path.join(base, 'router-factory-beta-'))
  const cfgDir = fs.mkdtempSync(path.join(base, 'router-factory-cfg-'))
  const alphaProfiles = path.join(alphaDir, 'profiles')
  const betaProfiles = path.join(betaDir, 'profiles')
  fs.mkdirSync(alphaProfiles)
  fs.mkdirSync(betaProfiles)
  const targetA = path.join(cfgDir, 'A.json')
  const targetB = path.join(cfgDir, 'B.json')
  try {
    fs.writeFileSync(path.join(alphaProfiles, 'alpha.json'), JSON.stringify({ categories: { default: { balanced: ['p/haiku'] } } }))
    fs.writeFileSync(path.join(betaProfiles, 'beta.json'), JSON.stringify({ categories: { default: { balanced: ['p/sonnet'] } } }))
    const prevProfiles = process.env.MODEL_ROUTER_PROFILES
    const prevConfig = process.env.MODEL_ROUTER_CONFIG
    process.env.MODEL_ROUTER_PROFILES = alphaProfiles
    process.env.MODEL_ROUTER_CONFIG = targetA
    try {
      let added
      const ctx = {
        options: { configPath: targetB },
        model: { list: () => [] },
        tool: {
          hook: () => [],
          transform: (cb) => { cb({ add: (tool) => { added = tool; return tool } }); return [] },
        },
      }
      ModelRouterPlugin(ctx).next()
      assert.ok(added, 'tool registered')
      const res = added.execute({ action: 'switch', name: 'alpha' })
      assert.match(res.content, /active profile: alpha/)
      assert.equal(fs.realpathSync(targetB), fs.realpathSync(path.join(alphaProfiles, 'alpha.json')), 'symlink created at factory configPath')
      assert.equal(fs.existsSync(targetA), false, 'MODEL_ROUTER_CONFIG target left untouched')
    } finally {
      if (prevProfiles === undefined) delete process.env.MODEL_ROUTER_PROFILES
      else process.env.MODEL_ROUTER_PROFILES = prevProfiles
      if (prevConfig === undefined) delete process.env.MODEL_ROUTER_CONFIG
      else process.env.MODEL_ROUTER_CONFIG = prevConfig
    }
  } finally {
    for (const d of [alphaDir, betaDir, cfgDir]) fs.rmSync(d, { recursive: true, force: true })
  }
})

// ── sidebar-data (TUI) ─────────────────────────────────────────────────────

test('sidebar-data: readProfileNames sorts and filters *.json profiles', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-profiles-'))
  try {
    for (const file of ['zeta.json', 'alpha.json', 'beta.json', 'bad name.json', '.json', '..json', 'notes.txt']) {
      fs.writeFileSync(path.join(dir, file), '{}')
    }
    fs.mkdirSync(path.join(dir, 'dir.json'))
    fs.symlinkSync(path.join(dir, 'missing-target.json'), path.join(dir, 'broken.json'))
    assert.deepEqual(sidebar.readProfileNames(dir), ['alpha', 'beta', 'zeta'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sidebar-data: readProfileNames includes symlinked *.json profiles', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-symlink-'))
  const target = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-symlink-target-'))
  try {
    const real = path.join(target, 'alpha.json')
    fs.writeFileSync(real, '{}')
    fs.symlinkSync(real, path.join(dir, 'linked.json'))
    assert.deepEqual(sidebar.readProfileNames(dir), ['linked'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(target, { recursive: true, force: true })
  }
})

test('sidebar-data: readProfileNames returns [] for a missing directory', () => {
  assert.deepEqual(sidebar.readProfileNames(path.join(TMP_BASE, 'sidebar-missing-dir')), [])
})

test('sidebar-data: profilesDir expands ~ in MODEL_ROUTER_PROFILES', () => {
  assert.equal(sidebar.expandHome('~'), os.homedir())
  assert.equal(sidebar.profilesDir({ MODEL_ROUTER_PROFILES: ' ~/profiles ' }), path.join(os.homedir(), 'profiles'))
  assert.equal(sidebar.expandHome('/absolute/profiles'), '/absolute/profiles')
})

test('sidebar-data: activeProfile prefers MODEL_ROUTER_PROFILE and strips .json', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-launch-'))
  try {
    fs.writeFileSync(path.join(dir, 'review.json'), '{}')
    assert.deepEqual(
      sidebar.activeProfile({ MODEL_ROUTER_PROFILE: ' review.json ', MODEL_ROUTER_PROFILES: dir }),
      { name: 'review', source: 'launch' },
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sidebar-data: activeProfile does not launch a MODEL_ROUTER_PROFILE whose file is missing', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-launch-missing-'))
  try {
    assert.deepEqual(
      sidebar.activeProfile({
        MODEL_ROUTER_PROFILE: 'missing',
        MODEL_ROUTER_PROFILES: dir,
        MODEL_ROUTER_CONFIG: path.join(dir, 'missing.json'),
      }),
      { name: '', source: 'none' },
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sidebar-data: activeProfile reports a global config symlinked into the profiles dir', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-global-'))
  try {
    const profile = path.join(dir, 'alpha.json')
    const config = path.join(dir, 'model-router.config.json')
    fs.writeFileSync(profile, '{}')
    fs.symlinkSync(profile, config)
    assert.deepEqual(
      sidebar.activeProfile({ MODEL_ROUTER_PROFILES: dir, MODEL_ROUTER_CONFIG: config }),
      { name: 'alpha', source: 'global' },
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sidebar-data: activeProfile uses XDG_CONFIG_HOME global config symlinked into the profiles dir', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-xdg-profiles-'))
  const xdg = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-xdg-config-'))
  try {
    const profile = path.join(dir, 'alpha.json')
    const configDir = path.join(xdg, 'opencode')
    fs.writeFileSync(profile, '{}')
    fs.mkdirSync(configDir, { recursive: true })
    fs.symlinkSync(profile, path.join(configDir, 'model-router.config.json'))
    assert.deepEqual(
      sidebar.activeProfile({ MODEL_ROUTER_PROFILES: dir, XDG_CONFIG_HOME: xdg }),
      { name: 'alpha', source: 'global' },
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(xdg, { recursive: true, force: true })
  }
})

test('sidebar-data: activeProfile is none without a launch profile or profiles-dir config', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-none-'))
  try {
    assert.deepEqual(
      sidebar.activeProfile({ MODEL_ROUTER_PROFILES: dir, MODEL_ROUTER_CONFIG: path.join(dir, 'missing.json') }),
      { name: '', source: 'none' },
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sidebar-data: activeProfile does not launch an invalid MODEL_ROUTER_PROFILE', () => {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'sidebar-invalid-'))
  try {
    const result = sidebar.activeProfile({
      MODEL_ROUTER_PROFILE: '../x',
      MODEL_ROUTER_PROFILES: dir,
      MODEL_ROUTER_CONFIG: path.join(dir, 'missing.json'),
    })
    assert.notEqual(result.source, 'launch')
    assert.deepEqual(result, { name: '', source: 'none' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── static per-agent assignment (roles/agents) ─────────────────────────────

function runStaticAssignment(profile, { existingAgents = [], withAgentTransform = true, withModelTransform = true, listVisibleAgents = existingAgents } = {}) {
  const dir = fs.mkdtempSync(path.join(TMP_BASE, 'static-router-'))
  const configFile = path.join(dir, 'config.json')
  fs.writeFileSync(configFile, JSON.stringify(profile))
  const agents = new Map(existingAgents.map((id) => [id, { name: id }]))
  const visibleAgents = new Set(listVisibleAgents)
  const updates = []
  const defaults = []
  let agentTransformCalls = 0
  let modelTransformCalls = 0
  let modelListCalls = 0
  const ctx = {
    options: { configPath: configFile },
    model: {
      list: () => { modelListCalls++; return [] },
      ...(withModelTransform ? {
        transform: (cb) => {
          modelTransformCalls++
          cb({ default: { set: (providerID, modelID) => defaults.push({ providerID, modelID }) } })
          return []
        },
      } : {}),
    },
    agent: {
      ...(withAgentTransform ? {
        transform: (cb) => {
          agentTransformCalls++
          cb({
            get: (id) => (visibleAgents.has(id) ? agents.get(id) : undefined),
            list: () => [...visibleAgents],
            update: (id, fn) => {
              // Real host accepts update() for custom agents not yet registered
              const agent = agents.get(id) ?? { name: id }
              if (!agents.has(id)) agents.set(id, agent)
              fn(agent)
              updates.push({ id, model: { ...(agent.model ?? {}) } })
            },
          })
          return []
        },
      } : {}),
    },
    tool: { hook: () => [] },
  }
  const savedProfile = process.env.MODEL_ROUTER_PROFILE
  delete process.env.MODEL_ROUTER_PROFILE
  try {
    ModelRouterPlugin(ctx).next()
  } finally {
    if (savedProfile === undefined) delete process.env.MODEL_ROUTER_PROFILE
    else process.env.MODEL_ROUTER_PROFILE = savedProfile
  }
  return {
    updates,
    defaults,
    agents,
    agentTransformCalls,
    modelTransformCalls,
    modelListCalls,
    debugLog: () => {
      const file = path.join(dir, 'debug.log')
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

test('static assignment: enabled:false still applies agents and root default without network', () => {
  const savedFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = (...args) => { fetchCalls++; throw new Error(`network forbidden: ${args[0]}`) }
  const run = runStaticAssignment({
    enabled: false,
    classification: { provider: 'laya', baseUrl: 'http://127.0.0.1:9/never' },
    roles: { default_high: 'opencode-go/root-model#high', small_low: 'p/haiku', code_high: 'p/sonnet#low' },
    agents: { build: 'code_high', plan: 'small_low' },
  }, { existingAgents: ['build', 'plan'] })
  try {
    assert.deepEqual(run.updates, [
      { id: 'build', model: { providerID: 'p', id: 'sonnet', variant: 'low' } },
      { id: 'plan', model: { providerID: 'p', id: 'haiku' } },
    ])
    assert.deepEqual(run.defaults, [{ providerID: 'opencode-go', modelID: 'root-model' }])
    assert.equal(fetchCalls, 0, 'no network call')
    assert.equal(run.modelListCalls, 0, 'no registry call')
  } finally {
    globalThis.fetch = savedFetch
    run.cleanup()
  }
})

test('static assignment: root default strips #variant', () => {
  const run = runStaticAssignment({
    roles: { default_high: 'opencode-go/deepseek-v4.1-flash#high' },
    agents: {},
  })
  try {
    assert.deepEqual(run.defaults, [{ providerID: 'opencode-go', modelID: 'deepseek-v4.1-flash' }])
  } finally {
    run.cleanup()
  }
})

test('static assignment: agent variants preserved including #default', () => {
  const run = runStaticAssignment({
    roles: { r_low: 'p/sonnet#low', r_default: 'p/sonnet#default', r_high: 'p/opus#high' },
    agents: { a: 'r_low', b: 'r_default', c: 'r_high' },
  }, { existingAgents: ['a', 'b', 'c'] })
  try {
    assert.deepEqual(run.updates, [
      { id: 'a', model: { providerID: 'p', id: 'sonnet', variant: 'low' } },
      { id: 'b', model: { providerID: 'p', id: 'sonnet', variant: 'default' } },
      { id: 'c', model: { providerID: 'p', id: 'opus', variant: 'high' } },
    ])
  } finally {
    run.cleanup()
  }
})

test('static assignment: ref without # has no variant key', () => {
  const run = runStaticAssignment({
    roles: { small_low: 'p/haiku' },
    agents: { a: 'small_low' },
  }, { existingAgents: ['a'] })
  try {
    assert.deepEqual(run.updates, [{ id: 'a', model: { providerID: 'p', id: 'haiku' } }])
    assert.equal(Object.hasOwn(run.updates[0].model, 'variant'), false)
  } finally {
    run.cleanup()
  }
})

test('static assignment: invalid refs and roles fail open with debug log', () => {
  const run = runStaticAssignment({
    debug: { enabled: true, path: 'debug.log' },
    roles: { default_high: 'malformed-default', small_low: 'bad-ref', ok: 'p/haiku' },
    agents: { a: 'small_low', b: 'missing_role', c: '', d: 42, e: 'ok' },
  }, { existingAgents: ['a', 'b', 'c', 'd', 'e'] })
  try {
    assert.deepEqual(run.updates, [{ id: 'e', model: { providerID: 'p', id: 'haiku' } }])
    assert.deepEqual(run.defaults, [])
    const log = run.debugLog()
    assert.match(log, /static skip agent=a role=small_low: malformed ref/)
    assert.match(log, /static skip agent=b role=missing_role: role ref missing/)
    assert.match(log, /static skip agent=c role=: role name missing/)
    assert.match(log, /static skip agent=d role=42: role name missing/)
    assert.match(log, /static agent=e model=p\/haiku/)
  } finally {
    run.cleanup()
  }
})

test('static assignment: agents absent from agents map stay untouched', () => {
  const run = runStaticAssignment({
    roles: { small_low: 'p/haiku', code_high: 'p/sonnet#low' },
    agents: { build: 'code_high' },
  }, { existingAgents: ['build', 'plan', 'review'] })
  try {
    assert.deepEqual(run.updates, [{ id: 'build', model: { providerID: 'p', id: 'sonnet', variant: 'low' } }])
    assert.deepEqual(run.agents.get('plan'), { name: 'plan' })
    assert.deepEqual(run.agents.get('review'), { name: 'review' })
  } finally {
    run.cleanup()
  }
})

test('static assignment: mapped custom agent absent from editor.get/list still gets update', () => {
  const run = runStaticAssignment({
    debug: { enabled: true, path: 'debug.log' },
    roles: { small_low: 'p/haiku' },
    agents: { build: 'small_low', custom: 'small_low' },
  }, { existingAgents: ['build'], listVisibleAgents: ['build'] })
  try {
    assert.deepEqual(run.updates, [
      { id: 'build', model: { providerID: 'p', id: 'haiku' } },
      { id: 'custom', model: { providerID: 'p', id: 'haiku' } },
    ])
    assert.deepEqual(run.agents.get('custom').model, { providerID: 'p', id: 'haiku' })
    assert.match(run.debugLog(), /static agent=custom model=p\/haiku/)
    assert.doesNotMatch(run.debugLog(), /unknown agent/)
  } finally {
    run.cleanup()
  }
})

test('static assignment: no-op when roles absent', () => {
  const run = runStaticAssignment({
    enabled: true,
    agents: { build: 'code_high' },
  }, { existingAgents: ['build'] })
  try {
    assert.deepEqual(run.updates, [])
    assert.deepEqual(run.defaults, [])
    assert.equal(run.modelTransformCalls, 0)
    assert.equal(run.agentTransformCalls, 0)
  } finally {
    run.cleanup()
  }
})

console.log(process.exitCode ? `\nFAIL (${passed} passed)` : `\nPASS (${passed} tests)`)

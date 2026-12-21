// opencode-model-router — V2 plugin: picks a model for `subagent`/`task`
// delegations from the prompt. Cache → Laya → light model → strong rules →
// weak rules → default. Fail-open: nothing here may ever block a delegation.
//
// Zero runtime deps: `effect` / `@opencode-ai/plugin` are optional imports
// (OpenCode provides them at runtime; the shims keep pure functions testable
// with plain `node`).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_CONFIG_PATH = path.join(MODULE_DIR, 'config.json')
const LOCAL_CONFIG_PATH = path.join(MODULE_DIR, 'config.local.json')
const USER_CONFIG_FILE = path.join('opencode', 'model-router.config.json')
const TARGET_TOOLS = new Set(['subagent', 'task'])
const LEVELS = ['economy', 'balanced', 'premium']
const MAX_EXTENDS_DEPTH = 3
// Non-JSON metadata slot: invisible to serialization, travels through object spread.
const EXTENDS_META = Symbol('modelRouterExtends')

let define = (plugin) => plugin
let Effect = {
  gen: (fn) => fn(),
  sync: (fn) => fn(),
  promise: (fn) => fn(),
  runPromise: async (e) => (typeof e === 'function' ? e() : e),
}
try {
  const mod = await import('@opencode-ai/plugin/v2/effect')
  if (typeof mod?.define === 'function') define = mod.define
} catch { /* outside OpenCode runtime: shim */ }
try {
  const mod = await import('effect')
  if (mod?.Effect) Effect = mod.Effect
} catch { /* outside OpenCode runtime: shim */ }

// ── pure helpers ───────────────────────────────────────────────────────────

const ENV_RE = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g

/** Recursively expand `{env:VAR}` from process.env (unset vars left as-is). */
export function expandEnv(value) {
  if (typeof value === 'string') return value.replace(ENV_RE, (m, name) => process.env[name] ?? m)
  if (Array.isArray(value)) return value.map(expandEnv)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = expandEnv(v)
    return out
  }
  return value
}

/** SHA-256 hex of the prompt; used for cache keys and log/audit hashes (never the raw prompt). */
export function hashPrompt(prompt) {
  return crypto.createHash('sha256').update(String(prompt ?? '')).digest('hex')
}

/** Default user config path: `$XDG_CONFIG_HOME/opencode/model-router.config.json` (or `~/.config/...`). */
export function userConfigPath() {
  const base = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return path.join(base, USER_CONFIG_FILE)
}

/**
 * Pure precedence selector (no filesystem access).
 * First match wins: profile → options.configPath → env config → module local → user config → module default.
 * `profilePath` is expected already validated and existing; when set it always wins.
 * @param {{profilePath?: string, optionConfigPath?: string, envConfigPath?: string, localExists?: boolean, localPath?: string, userExists?: boolean, userPath?: string, defaultPath?: string}} args
 * @returns {string} selected path.
 */
export function selectConfigPath({
  profilePath,
  optionConfigPath,
  envConfigPath,
  localExists,
  localPath = LOCAL_CONFIG_PATH,
  userExists,
  userPath = userConfigPath(),
  defaultPath = DEFAULT_CONFIG_PATH,
}) {
  if (typeof profilePath === 'string' && profilePath.trim()) {
    return path.resolve(profilePath.trim())
  }
  if (typeof optionConfigPath === 'string' && optionConfigPath.trim()) {
    return path.resolve(optionConfigPath.trim())
  }
  if (envConfigPath) return path.resolve(envConfigPath)
  if (localExists) return localPath
  if (userExists) return userPath
  return defaultPath
}

/**
 * Resolves the config file path. First match wins:
 * profile → options.configPath → MODEL_ROUTER_CONFIG → config.local.json → user config → config.json.
 * `profilePath` is only passed by `routeHook` after the profile name validates and the
 * file exists; otherwise the historical chain is used unchanged.
 * @param {string} [optionConfigPath] value of plugin option `configPath`.
 * @param {string} [profilePath] validated, existing profile file path.
 * @returns {string} absolute or resolved path to read.
 */
export function resolveConfigPath(optionConfigPath, profilePath) {
  const userPath = userConfigPath()
  return selectConfigPath({
    profilePath,
    optionConfigPath,
    envConfigPath: process.env.MODEL_ROUTER_CONFIG,
    localExists: fs.existsSync(LOCAL_CONFIG_PATH),
    userPath,
    userExists: fs.existsSync(userPath),
  })
}

/** Log an `extends` failure to stderr without ever throwing (fail-open). */
function extendsError(message) {
  try {
    process.stderr.write(`[opencode-model-router] extends error: ${message}\n`)
  } catch { /* logging never blocks */ }
}

/** Expand a leading `~/` (or sole `~`) against the home directory. */
function expandHome(p) {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

const PROFILE_NAME_RE = /^[A-Za-z0-9._-]+$/
const DEFAULT_PROFILES_DIR = path.join('opencode', 'model-router.profiles')

/**
 * Profiles directory: `MODEL_ROUTER_PROFILES` (trimmed, leading `~/` expanded) or
 * `~/.config/opencode/model-router.profiles` by default. Aligned with
 * `scripts/router-profile.sh` so both tools see the same profiles.
 * @param {object} [env] environment-like object (defaults to `process.env`).
 * @returns {string} absolute or home-relative profiles directory.
 */
export function profilesDir(env = process.env) {
  const raw = typeof env?.MODEL_ROUTER_PROFILES === 'string' ? env.MODEL_ROUTER_PROFILES.trim() : ''
  const base = raw ? expandHome(raw) : path.join(os.homedir(), '.config', DEFAULT_PROFILES_DIR)
  return base
}

/**
 * Normalize a profile name: trim, strip a trailing `.json`, then reject traversal
 * (`/`, `\`, `..`, `.`) and any character outside `[A-Za-z0-9._-]`.
 * @param {string} name raw profile name from the CLI or `MODEL_ROUTER_PROFILE`.
 * @returns {string|null} safe name without `.json`, or null when invalid.
 */
export function normalizeProfileName(name) {
  if (typeof name !== 'string') return null
  let n = name.trim()
  if (n.toLowerCase().endsWith('.json')) n = n.slice(0, -'.json'.length)
  if (!n || n === '.' || n === '..') return null
  if (n.includes('/') || n.includes('\\')) return null
  if (!PROFILE_NAME_RE.test(n)) return null
  return n
}

/**
 * Safe `<profilesDir>/<name>.json` path. Returns null when the name is invalid.
 * The name is guaranteed separator-free, so the result never escapes the directory.
 * @param {string} name raw or normalized profile name.
 * @param {string} [dir] profiles directory (defaults to `profilesDir()`).
 * @returns {string|null} absolute profile path, or null.
 */
export function profileConfigPath(name, dir = profilesDir()) {
  const normalized = normalizeProfileName(name)
  if (!normalized) return null
  return path.join(dir, `${normalized}.json`)
}

/**
 * Resolve the profile requested by `MODEL_ROUTER_PROFILE` without guessing:
 * - `absent`: variable unset/blank (behaviour identical to previous versions)
 * - `invalid`: name fails `normalizeProfileName` (traversal, absolute, `.`/`..`)
 * - `missing`: valid name but no file at `<profilesDir>/<name>.json`
 * - `ok`: valid name and file exists
 * @param {object} [env] environment-like object (defaults to `process.env`).
 * @returns {{status: string, raw?: string, normalized?: string, file?: string}}
 */
export function resolveProfileConfigPath(env = process.env) {
  const raw = env?.MODEL_ROUTER_PROFILE
  if (typeof raw !== 'string' || !raw.trim()) return { status: 'absent' }
  const normalized = normalizeProfileName(raw)
  if (!normalized) return { status: 'invalid', raw }
  const file = profileConfigPath(normalized, profilesDir(env))
  if (!file || !fs.existsSync(file)) return { status: 'missing', raw, normalized, file }
  return { status: 'ok', raw, normalized, file }
}

/**
 * Resolve an `extends` value relative to the file declaring it.
 * `{env:VAR}` is expanded first, then a leading `~/`.
 * `configPath` must be the **real** file path (symlinks already followed), so a
 * relative `extends` resolves from the profile's real directory, not the
 * symlinked active-config directory. Callers canonicalise with `fs.realpathSync`
 * before calling this (see `loadConfigInternal`).
 * @param {string} value raw `extends` string.
 * @param {string} configPath real path of the file containing `extends`.
 * @returns {string} absolute path.
 */
export function resolveExtendsPath(value, configPath) {
  const expanded = expandHome(expandEnv(String(value)))
  return path.isAbsolute(expanded) ? expanded : path.resolve(path.dirname(configPath), expanded)
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Deep-merge `override` onto `base`: objects recurse, arrays and primitives are replaced.
 * @param {object} base lower-priority object.
 * @param {object} override higher-priority object.
 * @returns {object} merged copy.
 */
export function mergeConfig(base, override) {
  if (!isPlainObject(base)) return override
  if (!isPlainObject(override)) return override
  const out = { ...base }
  for (const [key, value] of Object.entries(override)) {
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? mergeConfig(base[key], value) : value
  }
  return out
}

function loadConfigInternal(configPath, depth, seen) {
  const abs = path.resolve(configPath)
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(abs, 'utf8'))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const config = expandEnv(parsed)
  // Canonicalise to the real file path before resolving `extends`: an active
  // config reached through a symlink (e.g. ~/.config/opencode/model-router.config.json
  // pointing at model-router.profiles/oc.json) must resolve `../` from the real
  // profile location, not from the symlink's directory. Falls back to the given
  // path when realpath is unavailable (missing file, broken symlink).
  let real = abs
  try { real = fs.realpathSync(abs) } catch { /* keep abs (missing/unreadable) */ }
  const nextSeen = new Set(seen)
  nextSeen.add(real)

  if (typeof config.extends === 'string' && config.extends.trim()) {
    const resolved = resolveExtendsPath(config.extends.trim(), real)
    let baseReal = resolved
    try { baseReal = fs.realpathSync(resolved) } catch { /* missing base handled below */ }
    if (depth >= MAX_EXTENDS_DEPTH) {
      extendsError(`max depth ${MAX_EXTENDS_DEPTH} exceeded at ${abs} -> ${resolved}`)
    } else if (nextSeen.has(baseReal)) {
      extendsError(`cycle detected at ${abs} -> ${resolved}`)
    } else {
      const base = loadConfigInternal(resolved, depth + 1, nextSeen)
      if (!base) {
        extendsError(`base not found or invalid: ${resolved}`)
      } else {
        const merged = mergeConfig(base, config)
        delete merged.extends
        merged[EXTENDS_META] = { path: resolved }
        return merged
      }
    }
  }

  // No `extends`, or a failed one: keep the current file's own config only.
  const own = { ...config }
  delete own.extends
  own[EXTENDS_META] = { path: null }
  return own
}

/**
 * Reads, JSON-parses, `{env:VAR}`-expands and resolves `extends` inheritance.
 * Fail-open: a missing/invalid file or broken `extends` never throws.
 * @param {string} [configPath] file to read.
 * @returns {object|null} merged config object, or null if the file is missing/invalid JSON.
 */
export function loadConfig(configPath = resolveConfigPath()) {
  return loadConfigInternal(configPath, 0, new Set())
}

/** Overlay supported plugin options without replacing unrelated config. */
/**
 * Overlays plugin options `baseUrl`, `path`, `timeoutMs` onto `config.classification`.
 * These options apply only to Laya; fallback uses its own path and timeout settings.
 * Only these keys are replaced; the rest of the config is untouched. Returns a new object.
 * @param {object|null} config loaded config.
 * @param {{baseUrl?: string, path?: string, timeoutMs?: number}} [options] Laya plugin options.
 * @returns {object|null} config with overlay, or null when config is null.
 */
export function applyOptions(config, options = {}) {
  if (!config) return config
  const classification = { ...(config.classification || {}) }
  if (typeof options?.baseUrl === 'string') classification.baseUrl = options.baseUrl
  if (typeof options?.path === 'string') classification.path = options.path
  if (typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)) {
    classification.timeoutMs = options.timeoutMs
  }
  return { ...config, classification }
}

/** Escapes a literal string for safe use inside a RegExp. */
export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Word-boundary match of `keyword` inside lowercase `text`.
 * Bounded only at both ends, so multi-word expressions (`capture d'écran`) work.
 * Falls back to `includes` when the regex cannot be built (unexpected char).
 * @param {string} text already-lowercased haystack.
 * @param {string} keyword already-lowercased needle.
 * @returns {boolean} whether the keyword stands as a whole word.
 */
export function keywordMatches(text, keyword) {
  try {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(keyword)}(?![\\p{L}\\p{N}])`, 'u')
    return re.test(text)
  } catch {
    return text.includes(keyword)
  }
}

/** First category whose keyword list appears in the prompt, else null. */
/**
 * Returns the first category (in object key order) with a keyword found in the prompt.
 * Case-insensitive whole-word match (see `keywordMatches`).
 * @param {string} prompt delegation prompt.
 * @param {Object<string, string[]>} rules `{category: [keywords]}`.
 * @returns {string|null} category name or null.
 */
export function classifyByRules(prompt, rules) {
  if (!prompt || !rules || typeof rules !== 'object') return null
  const text = String(prompt).toLowerCase()
  for (const [category, keywords] of Object.entries(rules)) {
    if (!Array.isArray(keywords)) continue
    if (keywords.some((k) => k && keywordMatches(text, String(k).toLowerCase()))) return category
  }
  return null
}

function parseRef(ref) {
  const hash = ref.indexOf('#')
  const base = hash >= 0 ? ref.slice(0, hash) : ref
  const variant = hash >= 0 ? ref.slice(hash + 1) : ''
  const slash = base.indexOf('/')
  if (slash <= 0 || slash === base.length - 1) return null
  return { base, providerID: base.slice(0, slash), modelID: base.slice(slash + 1), variant }
}

/**
 * Normalizes `ctx.model.list()` entries to `{providerID, modelID, variants[]}`.
 * Drops entries without providerID/modelID.
 * @param {Array<object>} registry raw registry entries.
 * @returns {Array<{providerID: string, modelID: string, variants: string[]}>}
 */
export function normalizeRegistry(registry) {
  if (!Array.isArray(registry)) return []
  return registry
    .map((m) => ({
      providerID: m?.providerID,
      modelID: m?.modelID ?? m?.id,
      variants: (Array.isArray(m?.variants) ? m.variants : [])
        .map((v) => (typeof v === 'string' ? v : v?.id))
        .filter(Boolean),
    }))
    .filter((m) => m.providerID && m.modelID)
}

/**
 * First valid ref in `categories[category][level]` (balanced if level missing).
 * Validation: model present in registry, explicit variant present in its
 * variants[]. A missing variant rejects the candidate and moves on.
 * Returns { ref|null, rejected[] }; null when category/level list is absent.
 */
export function pickCandidate(category, level, categories, registry) {
  const levels = categories?.[category]
  if (!levels || typeof levels !== 'object') return null
  const list = levels[level] ?? levels.balanced ?? levels[Object.keys(levels)[0]]
  if (!Array.isArray(list)) return null
  const reg = normalizeRegistry(registry)
  const rejected = []
  for (const raw of list) {
    const ref = expandEnv(String(raw ?? ''))
    const parsed = parseRef(ref)
    if (!parsed) {
      rejected.push({ ref, reason: 'malformed ref' })
      continue
    }
    const model = reg.find((m) => m.providerID === parsed.providerID && m.modelID === parsed.modelID)
    if (!model) {
      rejected.push({ ref, reason: 'not in registry' })
      continue
    }
    if (parsed.variant && !model.variants.includes(parsed.variant)) {
      rejected.push({ ref, reason: `variant ${parsed.variant} absent (dispo: ${model.variants.join(', ') || 'aucune'})` })
      continue
    }
    return { ref, rejected }
  }
  return { ref: null, rejected }
}

/**
 * Static per-agent model assignment derived from profile `roles`/`agents`.
 * Pure: no filesystem/registry/network. References use `provider/model[#variant]`;
 * an empty/absent variant is omitted (variant `default` is preserved).
 * `agents` maps an agent id to a role name; unknown/absent agents and
 * malformed refs are skipped (fail-open per agent), never thrown.
 * No `roles` object → no-op (`{ defaultRef: null, agents: [], skipped: [] }`).
 * @param {object|null} config loaded config with `roles` and optional `agents`.
 * @returns {{defaultRef: {providerID: string, modelID: string}|null, agents: Array<{id: string, model: {providerID: string, id: string, variant?: string}}>, skipped: Array<{id: string, role: string, reason: string}>}}
 */
export function planStaticAssignment(config) {
  if (!isPlainObject(config) || !isPlainObject(config.roles)) {
    return { defaultRef: null, agents: [], skipped: [] }
  }
  const roles = config.roles
  const agentMap = isPlainObject(config.agents) ? config.agents : {}
  const skipped = []
  const parseRole = (roleName) => {
    const raw = roles[roleName]
    if (typeof raw !== 'string' || !raw.trim()) return { reason: 'role ref missing' }
    const parsed = parseRef(expandEnv(raw.trim()))
    if (!parsed) return { reason: 'malformed ref' }
    return { parsed }
  }
  const def = roles.default_high
  let defaultRef = null
  if (typeof def === 'string' && def.trim()) {
    const parsed = parseRef(expandEnv(def.trim()))
    // Root default never carries a variant (ModelEditor.default.set has no variant slot).
    if (parsed) defaultRef = { providerID: parsed.providerID, modelID: parsed.modelID }
  }
  const agents = []
  for (const [id, roleName] of Object.entries(agentMap)) {
    if (!id) continue
    if (typeof roleName !== 'string' || !roleName.trim()) {
      skipped.push({ id, role: String(roleName ?? ''), reason: 'role name missing' })
      continue
    }
    const { parsed, reason } = parseRole(roleName)
    if (!parsed) {
      skipped.push({ id, role: roleName, reason })
      continue
    }
    const model = { providerID: parsed.providerID, id: parsed.modelID }
    if (parsed.variant) model.variant = parsed.variant
    agents.push({ id, model })
  }
  return { defaultRef, agents, skipped }
}

const memCache = new Map()

// In-flight dedup shared across plugin instances (config reloads register the
// same `execute.before` hook several times, so identical classifier POSTs race).
const INFLIGHT_KEY = Symbol.for('opencode-model-router.inflight')

/** Runs `fn` once per key while a call with that key is in flight; entry cleared on settle. */
function dedupe(key, fn) {
  const inflight = (globalThis[INFLIGHT_KEY] ??= new Map())
  const existing = inflight.get(key)
  if (existing) return existing
  const promise = Promise.resolve().then(fn)
  inflight.set(key, promise)
  const clear = () => {
    if (inflight.get(key) === promise) inflight.delete(key)
  }
  promise.then(clear, clear)
  return promise
}

function classifierKey(kind, config, prompt) {
  const c = config.classification || {}
  const f = c.fallback || {}
  const relevant = kind === 'laya'
    ? { baseUrl: c.baseUrl, path: c.path, minConfidence: c.minConfidence, levelMinConfidence: c.levelMinConfidence, authType: c.auth?.type, categories: Object.keys(config.categories || {}) }
    : { baseUrl: f.baseUrl, path: f.path, model: f.model, maxTokens: f.maxTokens, temperature: f.temperature, authType: f.auth?.type, categories: Object.keys(config.categories || {}) }
  return `${kind}:${hashPrompt(`${prompt ?? ''}\u0000${JSON.stringify(relevant)}`)}`
}

/**
 * Resolve a routing decision for a prompt.
 * Chain: cache → Laya/light model → strong rules → weak rules → default.
 * Returns { ref, category, level, source, rejected[] } or null.
 * Config disabled/missing → null.
 */
/**
 * Full decision chain for one delegation (see README "How it decides").
 * @param {object} args
 * @param {object} args.config loaded config (with options overlay).
 * @param {string} args.prompt delegation prompt.
 * @param {Array<object>} args.registry live model registry.
 * @param {(prompt: string) => Promise<object|null>} [args.classify] Laya/light classifier; absent when provider != laya.
 * @param {(msg: string) => void} [args.log] debug logger.
 * @returns {Promise<{ref: string, category: string, level: string, levelOrigin: string, source: string, rejected: object[]}|null>}
 */
export async function resolveDecision({ config, prompt, registry, classify, log }) {
  if (!config || config.enabled === false) return null
  const key = hashPrompt(`${prompt ?? ''}\u0000${JSON.stringify(config)}`)
  const ttl = Number(config.classification?.cacheTtlMs ?? 300000)
  const hit = memCache.get(key)
  if (hit && Date.now() - hit.at < ttl) {
    log?.('cache hit')
    return hit.decision
  }

  const categories = config.categories || {}
  const rules = config.rules || {}
  let category = null
  let level = 'balanced'
  let levelOrigin = 'default'
  let source = null
  let rejected = []
  let provisional = null

  if (config.classification?.provider === 'laya' && typeof classify === 'function') {
    const t0 = Date.now()
    try {
      const res = await classify(prompt)
      if (res?.category) {
        category = res.category
        level = res.level || 'balanced'
        levelOrigin = res.levelOrigin || 'default'
        source = res.source || 'laya'
        if (Array.isArray(res.rejected)) rejected = res.rejected
        log?.(`${source} ${Date.now() - t0}ms -> cat=${category}/${level}`)
      } else {
        log?.(`laya ${Date.now() - t0}ms -> miss`)
      }
    } catch (err) {
      log?.(`laya ${Date.now() - t0}ms -> error: ${err?.message || err}`)
    }
  } else {
    log?.(config.classification?.provider === 'laya'
      ? 'laya skip: unavailable'
      : 'laya skip: provider != laya')
  }

  if (!category) {
    const strong = classifyByRules(prompt, rules.strong)
    if (strong) {
      const probe = pickCandidate(strong, 'balanced', categories, registry)
      if (probe?.ref) {
        category = strong
        source = 'rules-strong'
        log?.(`rules-strong hit=${strong} ref=${probe.ref}`)
      } else {
        provisional = strong
        if (probe?.rejected?.length) rejected = rejected.concat(probe.rejected)
        log?.(`rules-strong hit=${strong} unusable: ${(probe?.rejected || []).map((r) => `${r.ref} (${r.reason})`).join('; ') || 'no candidate'}`)
      }
    } else {
      log?.('rules-strong miss')
    }
  }

  if (!category) {
    const weak = classifyByRules(prompt, rules.weak)
    if (weak) {
      category = weak
      source = 'rules-weak'
      log?.(`rules-weak hit=${weak}`)
    } else {
      log?.('rules-weak miss')
    }
  }

  if (!category && provisional) {
    category = provisional
    source = 'rules-strong'
    log?.(`rules-strong restore cat=${category}`)
  }

  const defaultCategory = config.defaultCategory || 'default'
  if (!category || !categories[category]) {
    category = defaultCategory
    level = 'balanced'
    levelOrigin = 'default'
    source = 'default'
    log?.(`default cat=${category} (no usable category)`)
  }

  const hasCandidates = (list) => Array.isArray(list) && list.length > 0
  const selectedHasCandidates = hasCandidates(categories[category]?.[level])
  let picked = selectedHasCandidates
    ? pickCandidate(category, level, categories, registry)
    : null
  if (picked?.rejected?.length) rejected = rejected.concat(picked.rejected)

  if (!picked?.ref && level !== 'balanced' && hasCandidates(categories[category]?.balanced)) {
    const balanced = pickCandidate(category, 'balanced', categories, registry)
    if (balanced?.rejected?.length) rejected = rejected.concat(balanced.rejected)
    if (balanced?.ref) {
      picked = balanced
      level = 'balanced'
      levelOrigin = 'default'
      log?.(`default level=balanced cat=${category}`)
    }
  }

  if (
    (!picked || !picked.ref) &&
    category !== defaultCategory &&
    hasCandidates(categories[defaultCategory]?.balanced)
  ) {
    const fb = pickCandidate(defaultCategory, 'balanced', categories, registry)
    if (fb) {
      if (fb.rejected?.length) rejected = rejected.concat(fb.rejected)
      if (fb.ref) {
        picked = fb
        category = defaultCategory
        level = 'balanced'
        levelOrigin = 'default'
        source = 'fallback'
        log?.(`default fallback cat=${category}`)
      }
    }
  }

  if (!picked?.ref) return null
  const decision = { ref: picked.ref, category, level, levelOrigin, source, rejected }
  memCache.set(key, { at: Date.now(), decision })
  return decision
}

// ── HTTP classifiers (Laya, then OpenAI-compatible light model) ────────────

function authHeaders(auth, token) {
  if (!token) return {}
  if (auth?.type === 'header') return { [auth.headerName || 'X-API-Key']: token }
  return { Authorization: `Bearer ${token}` }
}

/** Merge `Content-Type`, auth and custom headers; empty custom values never overwrite. */
function requestHeaders(auth, token, customHeaders) {
  const headers = { 'Content-Type': 'application/json', ...authHeaders(auth, token) }
  for (const [name, value] of Object.entries(customHeaders || {})) {
    if (value == null || value === '') continue
    headers[name] = value
  }
  return headers
}

/** Await a promise/plain value or run an Effect-like value. */
async function resolveMaybeEffect(value) {
  if (value && typeof value.then === 'function') return await value
  return await Effect.runPromise(value)
}

/**
 * Resolve a credential from an OpenCode integration. Returns the secret or null.
 * Never logs the credential: only the integration id and the failure cause.
 */
async function resolveIntegrationToken(ctx, integrationID, log) {
  const id = String(integrationID ?? '').trim()
  if (!id) {
    log?.('integration skipped: no integrationID')
    return null
  }
  try {
    const connection = ctx?.integration?.connection
    if (!connection?.active || !connection?.resolve) {
      log?.(`integration unavailable: ${id}`)
      return null
    }
    const active = await resolveMaybeEffect(connection.active(id))
    if (!active) {
      log?.(`integration not connected: ${id}`)
      return null
    }
    const value = await resolveMaybeEffect(connection.resolve(active))
    const resolvedValue = value?.type === 'key' ? value.key : value?.type === 'oauth' ? value.access : ''
    const token = typeof resolvedValue === 'string' ? resolvedValue.trim() : ''
    if (!token) {
      log?.(`integration credential empty: ${id}`)
      return null
    }
    return token
  } catch (err) {
    log?.(`integration resolve failed: ${id}: ${err?.message || err}`)
    return null
  }
}

/**
 * Read a token from a file path (`~/` expanded). Trims whitespace/CR/LF.
 * Returns `{ token, error, warning }`; on any problem `token` is '' and `error`
 * names the cause (path only, never the file content). `warning` flags
 * group/other-readable permissions without failing resolution.
 */
function readTokenFile(file) {
  const raw = String(file ?? '').trim()
  if (!raw) return { token: '', error: 'tokenFile empty' }
  const resolved = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : path.resolve(raw)
  let token
  try {
    token = fs.readFileSync(resolved, 'utf8').trim()
  } catch {
    return { token: '', error: `tokenFile unreadable: ${resolved}` }
  }
  if (!token) return { token: '', error: `tokenFile empty: ${resolved}` }
  let warning = ''
  try {
    if (fs.statSync(resolved).mode & 0o077) {
      warning = `tokenFile permissions: ${resolved} is readable by group/other`
    }
  } catch { /* stat failure must not block auth */ }
  return { token, error: null, warning }
}

/** Token from the env var named by `tokenEnv` (empty when unset or unresolved `{env:...}`). */
function tokenFromEnv(name) {
  const key = name ? String(expandEnv(String(name))).trim() : ''
  return key && !key.includes('{env:') ? process.env[key] || '' : ''
}

/**
 * Resolve the Laya token. Precedence: `options.token` → `auth.tokenFile` →
 * `auth.tokenEnv` → `auth.type: "integration"` → none. A failing `tokenFile`
 * logs its cause and falls through instead of disabling auth.
 */
async function resolveLayaToken(auth, optionToken, log, ctx) {
  const direct = typeof optionToken === 'string' ? optionToken.trim() : ''
  if (direct) return { ok: true, token: direct, source: 'options' }
  // Only an explicit `type: "none"` (or no auth block) skips token resolution.
  if (!auth || auth.type === 'none') return { ok: true, token: null, source: 'none' }
  let fileError = null
  if (auth.tokenFile) {
    const file = String(expandEnv(String(auth.tokenFile))).trim()
    const { token, error, warning } = readTokenFile(file)
    if (warning) log?.(warning)
    if (token) return { ok: true, token, source: `file:${file}` }
    fileError = error || `tokenFile unreadable: ${file}`
    log?.(fileError)
  }
  const name = auth.tokenEnv ? String(expandEnv(String(auth.tokenEnv))).trim() : ''
  const token = tokenFromEnv(name)
  if (token) return { ok: true, token, source: `env:${name}` }
  if (auth.type === 'integration') {
    const id = String(expandEnv(String(auth.integrationID ?? ''))).trim()
    const integrated = await resolveIntegrationToken(ctx, id, log)
    if (integrated) return { ok: true, token: integrated, source: `integration:${id}` }
    return { ok: false, token: null, source: 'none', error: fileError || `integration unresolved: ${id || 'none'}` }
  }
  if (fileError) return { ok: false, token: null, source: 'none', error: fileError }
  return { ok: false, token: null, source: 'none' }
}

/**
 * Resolve the fallback token. Precedence: inline `token`/`value` →
 * `auth.tokenFile` → `auth.tokenEnv` → `auth.type: "integration"` → none.
 * A failing `tokenFile` falls through to the fallback's own sources; the Laya
 * token is never inherited.
 */
async function resolveFallbackToken(auth, log, ctx) {
  if (auth?.type === 'none') return { ok: true, token: null, source: 'none' }
  const directValue = auth?.token ?? auth?.value
  const direct = typeof directValue === 'string' ? directValue.trim() : ''
  if (direct) return { ok: true, token: direct, source: 'fallback-config' }
  let fileError = null
  if (auth?.tokenFile) {
    const file = String(expandEnv(String(auth.tokenFile))).trim()
    const { token, error, warning } = readTokenFile(file)
    if (warning) log?.(warning)
    if (token) return { ok: true, token, source: `file:${file}` }
    fileError = error || `tokenFile unreadable: ${file}`
    log?.(fileError)
  }
  const name = auth?.tokenEnv ? String(expandEnv(String(auth.tokenEnv))).trim() : ''
  const token = tokenFromEnv(name)
  if (token) return { ok: true, token, source: `env:${name}` }
  if (auth?.type === 'integration') {
    const id = String(expandEnv(String(auth.integrationID ?? ''))).trim()
    const integrated = await resolveIntegrationToken(ctx, id, log)
    if (integrated) return { ok: true, token: integrated, source: `integration:${id}` }
    return { ok: false, token: null, source: 'none', error: fileError || `integration unresolved: ${id || 'none'}` }
  }
  if (fileError) return { ok: false, token: null, source: 'none', error: fileError }
  return { ok: false, token: null, source: 'none' }
}

function parseJsonLoose(content) {
  if (typeof content !== 'string') return null
  const cleaned = content.replace(/```(?:json)?/gi, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return null
  }
}

/** Truncated raw snippet for fallback diagnostics: content → message → body. */
function fallbackRawSnippet(content, message, rawBody) {
  let s
  if (typeof content === 'string' && content.length) s = content
  else if (message != null) s = JSON.stringify(message)
  else s = rawBody
  if (s == null) return ''
  return String(s).replace(/\s+/g, ' ').slice(0, 300)
}

async function callLaya(config, prompt, token, log) {
  try {
    const c = config.classification || {}
    if ((c.provider || 'laya') !== 'laya') {
      log?.('laya skip: provider != laya')
      return null
    }
    const base = String(c.baseUrl || '').trim()
    if (!base) {
      log?.('laya skip: no baseUrl')
      return null
    }
    const cats = Object.keys(config.categories || {})
    if (!cats.length) {
      log?.('laya skip: no categories')
      return null
    }
    const body = {
      state: {
        user_request: String(prompt ?? '').slice(0, 1024),
        request_type: 'other',
        has_external_tool: false,
        needs_facts: false,
        is_conversation: false,
      },
      questions: {
        q1: {
          type: 'choice',
          instructions: `Réponds avec une seule catégorie parmi : ${cats.join(', ')}.`,
          criteria: cats,
        },
        q2: {
          type: 'choice',
          instructions: 'Choisis un niveau de qualité/coût : economy, balanced ou premium.',
          criteria: { economy: null, balanced: null, premium: null },
        },
      },
    }
    const t0 = Date.now()
    log?.('laya start')
    const res = await fetch(`${base.replace(/\/$/, '')}${c.path || '/v1/systemone'}`, {
      method: 'POST',
      headers: requestHeaders(c.auth, token, c.auth?.headers),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Number(c.timeoutMs ?? 5000)),
    })
    if (!res.ok) {
      log?.(`laya ${Date.now() - t0}ms miss http=${res.status}`)
      return null
    }
    const json = await res.json()
    const q1 = json?.answers?.q1 || {}
    const choice = typeof q1.choice === 'string' ? q1.choice : q1.score != null ? String(q1.score) : ''
    const confidence = Number(q1.answer_confidence ?? q1.confidence ?? 0)
    if (!cats.includes(choice) || confidence < Number(c.minConfidence ?? 0.65)) {
      log?.(`laya ${Date.now() - t0}ms miss choice=${choice || 'none'} conf=${confidence}`)
      return null
    }
    const q2 = json?.answers?.q2 || {}
    const levelChoice = typeof q2.choice === 'string' ? q2.choice : ''
    const levelConfidence = Number(q2.answer_confidence ?? 0)
    const levelAccepted = LEVELS.includes(levelChoice) && levelConfidence >= Number(c.levelMinConfidence ?? 0.5)
    const level = levelAccepted ? levelChoice : 'balanced'
    const levelOrigin = levelAccepted ? `laya:${levelConfidence.toFixed(2)}` : 'default'
    log?.(`laya ${Date.now() - t0}ms hit cat=${choice} conf=${confidence}`)
    return { category: choice, level, levelOrigin, source: 'laya' }
  } catch (err) {
    log?.(`laya error: ${err?.message || err}`)
    return null
  }
}

async function callFallback(config, prompt, log, ctx) {
  try {
    const f = config.classification?.fallback
    if (!f?.enabled) {
      log?.('fallback-model skip: disabled')
      return null
    }
    const auth = await resolveFallbackToken(f.auth, log, ctx)
    if (!auth.ok) {
      log?.('fallback skipped: no auth')
      return null
    }
    const base = String(f.baseUrl || '').trim()
    if (!base || !f.model) {
      log?.('fallback-model skip: no baseUrl or no model')
      return null
    }
    const cats = Object.keys(config.categories || {})
    if (!cats.length) {
      log?.('fallback-model skip: no categories')
      return null
    }
    const t0 = Date.now()
    log?.('fallback-model start')
    const res = await fetch(`${base.replace(/\/$/, '')}${f.path || '/v1/chat/completions'}`, {
      method: 'POST',
      headers: requestHeaders(f.auth, auth.token, f.headers),
      body: JSON.stringify({
        model: f.model,
        messages: [
          {
            role: 'system',
            content:
              `Classify the delegation request. Reply ONLY with JSON ` +
              `{"category":"<one of ${cats.join(', ')}>"}` +
              `, optionally with "level":"economy|balanced|premium".`,
          },
          { role: 'user', content: String(prompt ?? '').slice(0, 2000) },
        ],
        max_tokens: Number(f.maxTokens ?? 200),
        temperature: Number(f.temperature ?? 0),
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(Number(f.timeoutMs ?? 1500)),
    })
    if (!res.ok) {
      log?.(`fallback-model ${Date.now() - t0}ms miss http=${res.status}`)
      return null
    }
    const json = await (async () => {
      if (typeof res.text === 'function') {
        const raw = await res.text()
        try { return { json: JSON.parse(raw), raw } } catch { return { json: null, raw } }
      }
      try { return { json: await res.json(), raw: null } } catch { return { json: null, raw: null } }
    })()
    const message = json.json?.choices?.[0]?.message
    const content = message?.content
    const parsed = parseJsonLoose(content)
    const finishReason = json.json?.choices?.[0]?.finish_reason
    const model = json.json?.model
    let cause = null
    if (!parsed) {
      if (typeof content === 'string' && content.trim() !== '') cause = 'invalid json'
      else if (json.json === null && json.raw) cause = 'invalid json'
      else cause = 'no content'
    } else if (parsed.category === undefined || parsed.category === null) {
      cause = 'missing category'
    } else if (!cats.includes(parsed.category)) {
      cause = `category '${parsed.category}' not in [${cats.join(', ')}]`
    }
    if (cause) {
      log?.(`fallback-model ${Date.now() - t0}ms miss ${cause} finish_reason=${finishReason ?? 'none'} model=${model ?? 'none'}`)
      if (config.debug?.enabled === true) {
        log?.(`fallback raw: ${fallbackRawSnippet(content, message, json.raw)}`)
      }
      return null
    }
    let level = parsed.level
    if (!LEVELS.includes(level) || !config.categories[parsed.category]?.[level]) level = 'balanced'
    log?.(`fallback-model ${Date.now() - t0}ms hit cat=${parsed.category}/${level}`)
    return { category: parsed.category, level, source: 'fallback-model' }
  } catch (err) {
    log?.(`fallback-model error: ${err?.message || err}`)
    return null
  }
}

/**
 * Builds the async classifier used by resolveDecision: Laya, then the optional light model.
 * Laya and fallback auth are resolved independently; the Laya token is never passed to fallback.
 * @param {object} config loaded config (with options overlay).
 * @param {object|string} [tokenOrAuth] already-resolved Laya auth object (`{ok, token, source}`),
 *   or a raw option token (resolved here for backwards compatibility).
 * @param {(msg: string) => void} [log] debug logger.
 * @returns {(prompt: string) => Promise<object|null>}
 */
export function makeClassifier(config, tokenOrAuth, log, ctx) {
  if (config.classification?.provider !== 'laya') {
    return async () => {
      log?.('laya skip: provider != laya')
      return null
    }
  }
  const preResolved = tokenOrAuth && typeof tokenOrAuth === 'object' && 'ok' in tokenOrAuth
    ? tokenOrAuth
    : null
  let layaAuthPromise = null
  const resolveLayaAuth = () => {
    if (!layaAuthPromise) {
      layaAuthPromise = preResolved
        ? Promise.resolve(preResolved)
        : resolveLayaToken(config.classification?.auth, tokenOrAuth, log, ctx)
    }
    return layaAuthPromise
  }
  return async (prompt) => {
    const layaAuth = await resolveLayaAuth()
    let result = null
    if (layaAuth.ok) {
      result = await dedupe(
        classifierKey('laya', config, prompt),
        () => callLaya(config, prompt, layaAuth.token, log),
      )
    } else {
      log?.('laya skip: no token')
      if (layaAuth.error) log?.(layaAuth.error)
    }
    if (result) return result
    return dedupe(
      classifierKey('fallback', config, prompt),
      () => callFallback(config, prompt, log, ctx),
    )
  }
}

// ── runtime logging ────────────────────────────────────────────────────────

function isTruthyEnv(name) {
  const v = process.env[name]
  return v === '1' || v === 'true'
}

function debugOn(config) {
  return isTruthyEnv('MODEL_ROUTER_DEBUG') || config.debug?.enabled === true
}

function dryRunOn(config) {
  return isTruthyEnv('MODEL_ROUTER_DRY_RUN') || config.debug?.dryRun === true
}

function appendLine(file, line) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, line + '\n')
  } catch { /* fail-open: logging never blocks */ }
}

function resolveFrom(configPath, p) {
  return path.isAbsolute(p) ? p : path.resolve(path.dirname(configPath), p)
}

function debugLog(configPath, config, msg) {
  if (!config.debug?.path) return
  appendLine(resolveFrom(configPath, config.debug.path), `[${new Date().toISOString()}] ${msg}`)
}

/**
 * Write a profile warning to stderr at most once per activation (deduped by `key`
 * in `summaryState.warned`). Never throws: logging must not block a delegation.
 * @param {object} [summaryState] per-activation state shared across hook calls.
 * @param {string} key stable warning identifier.
 * @param {string} msg human-readable warning (no plugin prefix needed).
 */
function warnProfileOnce(summaryState, key, msg) {
  try {
    if (summaryState) {
      summaryState.warned ??= new Set()
      if (summaryState.warned.has(key)) return
      summaryState.warned.add(key)
    }
    process.stderr.write(`[opencode-model-router] ${msg}\n`)
  } catch { /* fail-open: logging never blocks */ }
}

/** Config model refs absent from registry. Null when registry unavailable. */
function unknownRefs(config, registry) {
  const reg = normalizeRegistry(registry)
  if (!reg.length) return null
  const out = []
  for (const levels of Object.values(config.categories || {})) {
    for (const list of Object.values(levels || {})) {
      if (!Array.isArray(list)) continue
      for (const raw of list) {
        const parsed = parseRef(expandEnv(String(raw ?? '')))
        if (!parsed) continue
        const ref = `${parsed.providerID}/${parsed.modelID}`
        if (out.includes(ref)) continue
        if (!reg.some((m) => m.providerID === parsed.providerID && m.modelID === parsed.modelID)) out.push(ref)
      }
    }
  }
  return out
}

function debugSummary(configPath, config, registry, tokenSource, state) {
  if (state?.done) return
  if (state) state.done = true
  const cats = Object.entries(config.categories || {})
    .map(([c, lv]) => `${c}:${Object.keys(lv || {}).join('/')}`)
    .join(', ')
  const unknown = unknownRefs(config, registry)
  const unknownPart = unknown === null
    ? ''
    : ` unknown=[${unknown.slice(0, 10).join(', ')}${unknown.length > 10 ? ` +${unknown.length - 10}` : ''}]`
  const extendsPath = config[EXTENDS_META]?.path || 'none'
  debugLog(
    configPath,
    config,
    `loaded: config=${path.resolve(configPath)} enabled=${config.enabled !== false} extends=${extendsPath} categories=[${cats}] default=${config.defaultCategory || 'default'} ` +
      `baseUrl=${config.classification?.baseUrl || '-'} token=${tokenSource || 'none'} audit=${config.audit?.path || '-'} dryRun=${dryRunOn(config)}${unknownPart}`,
  )
}

function auditDecision(configPath, config, { prompt, decision, latencyMs }) {
  if (config.audit?.enabled === false || !config.audit?.path) return
  appendLine(
    resolveFrom(configPath, config.audit.path),
    JSON.stringify({
      timestamp: new Date().toISOString(),
      promptHash: hashPrompt(prompt),
      category: decision.category,
      level: decision.level,
      source: decision.source,
      ref: decision.ref,
      latencyMs,
    }),
  )
}

function debugLine(configPath, config, hook, prompt, decision, latencyMs, dryRun) {
  const parts = [
    `tool=${hook.tool}`,
    `hash=${hashPrompt(prompt)}`,
    `-> ${decision.ref}`,
    `cat=${decision.category}/${decision.level}`,
    `level=${decision.levelOrigin || 'default'}`,
    `source=${decision.source}`,
    `${latencyMs}ms`,
  ]
  if (dryRun) parts.push('dry-run')
  if (decision.rejected?.length) {
    parts.push(`rejected=[${decision.rejected.map((r) => `${r.ref} (${r.reason})`).join('; ')}]`)
  }
  if (config.debug?.verbose) parts.push(`prompt="${String(prompt).slice(0, 200).replace(/\s+/g, ' ')}"`)
  debugLog(configPath, config, parts.join(' '))
}

// ── profile tool helpers ───────────────────────────────────────────────────
// JS port of scripts/router-profile.sh (ls/switch/show) so a `github:` install
// can switch profiles without the script, which is not shipped in the package.

/** Normalise and validate a profile name, reusing `normalizeProfileName`; throws when invalid. */
function safeProfileName(name) {
  const normalized = normalizeProfileName(name)
  if (!normalized) throw new Error(`invalid profile name: ${String(name ?? '').trim()}`)
  return normalized
}

function realpathOrNull(p) {
  try { return fs.realpathSync(p) } catch { return null }
}

/**
 * Lists `*.json` profiles in `profilesDir()`, marking the one the active config
 * resolves to. baseUrl/categories come from the effective (extends-merged) config.
 * @param {string} [configPath] active config path (default: resolved live config).
 * @returns {{dir:string, profiles:Array<{name:string,active:boolean,baseUrl:string|null,categories:number}>}}
 */
export function listProfiles(configPath = resolveConfigPath()) {
  const dir = profilesDir()
  let files
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  } catch {
    return { dir, profiles: [] }
  }
  const activeReal = realpathOrNull(path.resolve(configPath))
  const profiles = files.sort().map((file) => {
    const full = path.join(dir, file)
    const real = realpathOrNull(full) ?? full
    const merged = loadConfig(full)
    return {
      name: file.slice(0, -'.json'.length),
      active: activeReal !== null && real === activeReal,
      baseUrl: (merged && merged.classification && merged.classification.baseUrl) || null,
      categories: merged && merged.categories ? Object.keys(merged.categories).length : 0,
    }
  })
  return { dir, profiles }
}

/**
 * Atomically points `configPath` at `<profilesDir>/<name>.json`.
 * Refuses an unknown/invalid profile, a target directory, or a regular file at
 * the target unless `force` (which keeps a `.bak` backup). The symlink target is
 * constrained to the profiles directory; the link is created under a unique
 * temp name and renamed into place.
 * @param {string} configPath target config path to (re)point.
 * @param {string} name profile name (with or without `.json`).
 * @param {{force?: boolean}} [options]
 * @returns {{name:string,target:string,profile:string,baseUrl:string|null}}
 */
export function activateProfile(configPath, name, { force = false } = {}) {
  const dir = profilesDir()
  const base = safeProfileName(name)
  const file = path.join(dir, `${base}.json`)
  const realDir = realpathOrNull(dir) ?? path.resolve(dir)
  const realFile = realpathOrNull(file)
  if (realFile === null) throw new Error(`profile not found: ${file}`)
  if (!realFile.startsWith(realDir + path.sep)) {
    throw new Error(`profile resolves outside profiles dir: ${realFile}`)
  }
  if (!fs.statSync(realFile).isFile()) {
    throw new Error(`profile is not a regular file: ${base}`)
  }
  try {
    JSON.parse(fs.readFileSync(realFile, 'utf8'))
  } catch (err) {
    throw new Error(`invalid JSON: ${realFile} (${err.message})`)
  }

  const target = path.resolve(configPath)
  let stat = null
  try { stat = fs.lstatSync(target) } catch { /* missing target is fine */ }
  if (stat && !stat.isSymbolicLink()) {
    if (stat.isDirectory()) throw new Error(`target is a directory: ${target}`)
    if (!force) throw new Error(`target exists and is not a symlink: ${target} (use force:true to replace it)`)
  }

  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (stat && !stat.isSymbolicLink() && force) {
    const backup = `${target}.bak`
    fs.copyFileSync(target, backup)
    // no unlink here: renameSync below atomically replaces the regular file,
    // so the active config is never absent.
  }

  const tmp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  )
  try {
    fs.symlinkSync(realFile, tmp)
    fs.renameSync(tmp, target)
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* best effort cleanup */ }
    throw err
  }

  const merged = loadConfig(realFile)
  return {
    name: base,
    target,
    profile: realFile,
    baseUrl: (merged && merged.classification && merged.classification.baseUrl) || null,
  }
}

/**
 * Summarises the active config without ever exposing secrets: only the real
 * path, baseUrl, defaultCategory, category names and dryRun are returned.
 * `classification.auth`/tokens are deliberately excluded.
 * @param {string} [configPath] active config path (default: resolved live config).
 * @returns {{config:string,profile:string,baseUrl:string|null,defaultCategory:string|null,categories:string[],dryRun:boolean}}
 */
export function showProfile(configPath = resolveConfigPath()) {
  const target = path.resolve(configPath)
  const real = realpathOrNull(target)
  if (real === null) throw new Error(`no active config at ${target}`)
  const merged = loadConfig(target)
  if (!merged) throw new Error(`cannot read active config: ${target}`)
  const classification = merged.classification || {}
  return {
    config: target,
    profile: real,
    baseUrl: typeof classification.baseUrl === 'string' ? classification.baseUrl : null,
    defaultCategory: typeof merged.defaultCategory === 'string' ? merged.defaultCategory : null,
    categories: merged.categories && typeof merged.categories === 'object' ? Object.keys(merged.categories) : [],
    dryRun: Boolean(merged.debug && merged.debug.dryRun),
  }
}

/** Formats a `listProfiles` result for the tool/CLI. */
function formatProfiles({ dir, profiles }) {
  if (profiles.length === 0) return `no profiles in ${dir}`
  const lines = profiles.map((p) => {
    const mark = p.active ? '*' : ' '
    return `${mark} ${p.name.padEnd(20)} ${p.baseUrl || '-'}  categories=${p.categories}`
  })
  return [`profiles: ${dir}`, ...lines].join('\n')
}

/** Runs one tool action and returns its text result; throws on usage errors. */
function runProfileAction(configPath, input) {
  switch (input?.action) {
    case 'ls':
      return formatProfiles(listProfiles(configPath))
    case 'switch': {
      const res = activateProfile(configPath, input?.name, { force: input?.force === true })
      try {
        process.stderr.write(`[opencode-model-router] profile switch: ${res.name} -> ${res.profile}\n`)
      } catch { /* logging never blocks */ }
      return [`active profile: ${res.name}`, `config: ${res.target} -> ${res.profile}`, `baseUrl: ${res.baseUrl || '-'}`].join('\n')
    }
    case 'show':
      return JSON.stringify(showProfile(configPath), null, 2)
    default:
      throw new Error(`unknown action: ${input?.action ?? '(missing)'} (expected ls|switch|show)`)
  }
}

// ── hook ───────────────────────────────────────────────────────────────────

function pickPrompt(input) {
  for (const key of ['prompt', 'description', 'task']) {
    const v = input?.[key]
    if (typeof v === 'string' && v.trim()) return v
  }
  return ''
}

/**
 * Reads the live model registry from `ctx.model.list()`, accepting promise or Effect-like results.
 * Fail-open: returns [] on any error.
 * @param {object} ctx plugin context.
 * @returns {Promise<Array<object>>}
 */
export async function fetchRegistry(ctx) {
  try {
    if (!ctx?.model?.list) return []
    const raw = ctx.model.list()
    const res = (raw && typeof raw.then === 'function') ? await raw : await Effect.runPromise(raw)
    if (Array.isArray(res?.data)) return res.data
    return Array.isArray(res) ? res : []
  } catch {
    return []
  }
}

async function routeHook(ctx, hook, summaryState) {
  const started = Date.now()
  try {
    if (!TARGET_TOOLS.has(hook?.tool)) return
    const input = hook?.input
    if (!input || typeof input !== 'object') return
    // Explicit caller override always wins.
    if (typeof input.model === 'string' && input.model.trim()) return

    // Profile selection (MODEL_ROUTER_PROFILE) beats options.configPath but only
    // when the name is safe and the file exists; otherwise the historical chain
    // (options.configPath → MODEL_ROUTER_CONFIG → local → user → default) applies
    // unchanged. Warnings are emitted once per activation, deduped by status AND
    // name/path so two distinct offenders each warn once.
    const profile = resolveProfileConfigPath()
    const optionConfigPath = ctx.options?.configPath
    if (profile.status === 'invalid') {
      // JSON.stringify so a hostile value cannot inject newlines/ANSI into stderr.
      // Dedup key trims like normalizeProfileName, so " ../x" and "../x" are one offender.
      warnProfileOnce(summaryState, `profile-invalid:${String(profile.raw).trim()}`,
        `MODEL_ROUTER_PROFILE=${JSON.stringify(String(profile.raw))} is not a valid profile name; using the normal config chain`)
    } else if (profile.status === 'missing') {
      warnProfileOnce(summaryState, `profile-missing:${profile.normalized}`,
        `profile "${profile.normalized}" not found at ${JSON.stringify(String(profile.file))}; using the normal config chain`)
    } else if (profile.status === 'ok' && typeof optionConfigPath === 'string' && optionConfigPath.trim()) {
      warnProfileOnce(summaryState, `profile-overrides-option:${profile.normalized}`,
        `profile "${profile.normalized}" overrides options.configPath=${JSON.stringify(String(optionConfigPath.trim()))}`)
    }
    const configPath = resolveConfigPath(optionConfigPath, profile.status === 'ok' ? profile.file : undefined)
    const loaded = loadConfig(configPath)
    if (profile.status === 'ok' && !loaded) {
      warnProfileOnce(summaryState, `profile-invalid-json:${profile.normalized}`,
        `profile "${profile.normalized}" at ${JSON.stringify(path.resolve(configPath))} is missing or unusable; routing disabled`)
      return
    }
    if (!loaded) {
      // Config selected outside a profile: missing, unreadable or invalid JSON.
      // Fail-open (no routing) but say so once instead of returning silently.
      warnProfileOnce(summaryState, `config-unreadable:${path.resolve(configPath)}`,
        `config at ${JSON.stringify(path.resolve(configPath))} is missing, unreadable or invalid JSON; routing disabled (fail-open)`)
      return
    }
    const config = applyOptions(loaded, ctx.options)
    if (!config || config.enabled === false) return

    const debug = debugOn(config)
    const dryRun = dryRunOn(config)
    const log = debug ? (msg) => debugLog(configPath, config, msg) : undefined
    if (debug && profile.status === 'ok') {
      const ignored = typeof optionConfigPath === 'string' && optionConfigPath.trim()
        ? ` configPath-ignored=${path.resolve(optionConfigPath.trim())}`
        : ''
      debugLog(configPath, config,
        `profile: name=${profile.normalized} source=MODEL_ROUTER_PROFILE dir=${profilesDir()} config=${path.resolve(configPath)}${ignored}`)
    }
    const registry = await fetchRegistry(ctx)
    const layaEnabled = config.classification?.provider === 'laya'
    const auth = await resolveLayaToken(config.classification?.auth, ctx.options?.token, log, ctx)
    if (debug) debugSummary(configPath, config, registry, auth.source, summaryState)
    if (layaEnabled && !auth.ok && debug) {
      debugLog(configPath, config, 'inactive: no token')
      if (auth.error) debugLog(configPath, config, auth.error)
    }

    const prompt = pickPrompt(input)
    const decision = await resolveDecision({
      config,
      prompt,
      registry,
      classify: layaEnabled ? makeClassifier(config, auth, log, ctx) : undefined,
      log,
    })
    const latencyMs = Date.now() - started

    if (!decision) {
      if (debug) debugLog(configPath, config, `no candidate: tool=${hook.tool} hash=${hashPrompt(prompt)} registry=${registry.length}`)
      return
    }

    if (!dryRun) input.model = decision.ref
    auditDecision(configPath, config, { prompt, decision, latencyMs })
    if (debug) debugLine(configPath, config, hook, prompt, decision, latencyMs, dryRun)
  } catch {
    // fail-open: a router bug must never break delegation
  }
}

/**
 * Plugin entry: registers the `execute.before` hook that routes `subagent`/`task` delegations.
 * Reads `ctx.options` (`configPath`, `baseUrl`, `path`, `timeoutMs`, `token`).
 * `baseUrl`, `path`, and `timeoutMs` apply only to Laya, never to fallback.
 * @param {object} ctx OpenCode plugin context.
 * @returns {Effect} effect registering the hook.
 */
/**
 * Applies the active profile's static assignment (`roles`/`agents`): per-agent
 * models via `ctx.agent.transform`, root default via `ctx.model.transform`.
 * Independent of `enabled:false` (that flag only disables dynamic routing/Laya).
 * Fail-open: any configuration/API error is swallowed; skipped entries go to debug log.
 * Must be called inside the plugin's `Effect.gen` so `yield*` registers transforms.
 * @param {object} ctx plugin context.
 * @param {string|undefined} optionConfigPath plugin option `configPath`.
 * @returns {Generator} generator yielding transform registrations.
 */
function* applyStaticAssignmentGen(ctx, optionConfigPath) {
  let config = null
  let configPath = null
  try {
    const profile = resolveProfileConfigPath()
    configPath = resolveConfigPath(optionConfigPath, profile.status === 'ok' ? profile.file : undefined)
    config = applyOptions(loadConfig(configPath), ctx.options)
  } catch {
    return
  }
  if (!isPlainObject(config) || !isPlainObject(config.roles)) return
  const plan = planStaticAssignment(config)
  const debug = debugOn(config)
  const log = debug ? (msg) => debugLog(configPath, config, msg) : undefined
  for (const s of plan.skipped) log?.(`static skip agent=${s.id} role=${s.role}: ${s.reason}`)

  if (plan.defaultRef && typeof ctx.model?.transform === 'function') {
    const { providerID, modelID } = plan.defaultRef
    try {
      yield* ctx.model.transform((editor) => {
        try {
          editor.default.set(providerID, modelID)
          log?.(`static default=${providerID}/${modelID}`)
        } catch (err) {
          log?.(`static default skip: ${err?.message || err}`)
        }
      })
    } catch (err) {
      log?.(`static default transform error: ${err?.message || err}`)
    }
  }

  if (plan.agents.length && typeof ctx.agent?.transform === 'function') {
    try {
      yield* ctx.agent.transform((editor) => {
        for (const { id, model } of plan.agents) {
          try {
            if (typeof editor.get === 'function' && !editor.get(id)) {
              log?.(`static skip agent=${id}: unknown agent`)
              continue
            }
            editor.update(id, (agent) => { agent.model = { ...model } })
            log?.(`static agent=${id} model=${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ''}`)
          } catch (err) {
            log?.(`static skip agent=${id}: ${err?.message || err}`)
          }
        }
      })
    } catch (err) {
      log?.(`static agent transform error: ${err?.message || err}`)
    }
  }
}

export const ModelRouterPlugin = (ctx) => {
  // Per-activation state: a hot reload creates a fresh activation, so `loaded:`
  // is emitted once per activation rather than once per module.
  const summaryState = { done: false }
  // Capture the option path at factory time: tool execute receives an execution
  // context without `ctx.options`, so the switch must target the same file the
  // routeHook read (`resolveConfigPath(optionConfigPath)`).
  const optionConfigPath = ctx.options?.configPath
  return Effect.gen(function* () {
    yield* applyStaticAssignmentGen(ctx, optionConfigPath)
    yield* ctx.tool.hook('execute.before', (hook) =>
      Effect.promise(() => routeHook(ctx, hook, summaryState).catch(() => {})),
    )
    // Guard keeps older runtimes (and the fake test ctx) working: the tool is
    // registered only when the host exposes `ctx.tool.transform`.
    if (typeof ctx.tool?.transform === 'function') {
      yield* ctx.tool.transform((editor) => editor.add({
        name: 'model_router_profile',
        description: 'List, switch or show opencode-model-router configuration profiles. Dynamic routing picks up a switch immediately; static assignment (roles/agents/root default) needs an OpenCode restart/reload.',
        input: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['ls', 'switch', 'show'], description: 'ls = list profiles; switch = activate a profile; show = summarise the active profile (no secrets)' },
            name: { type: 'string', description: 'Profile name for action=switch (with or without .json)' },
            force: { type: 'boolean', description: 'action=switch: replace a regular file at the target path (a .bak backup is kept)' },
          },
          required: ['action'],
          additionalProperties: false,
        },
        execute: (input) => Effect.sync(() => {
          try {
            return { content: runProfileAction(resolveConfigPath(optionConfigPath), input) }
          } catch (err) {
            return { content: `model_router_profile: ${err.message}` }
          }
        }),
      }))
    }
  })
}

export default define({ id: 'opencode-model-router', effect: ModelRouterPlugin })

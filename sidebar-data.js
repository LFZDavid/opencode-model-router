// Sidebar data helpers: zero-dependency so the TUI slot stays cheap to load.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_PROFILES_DIR = path.join('opencode', 'model-router.profiles')
const PROFILE_NAME_RE = /^[A-Za-z0-9._-]+$/

/** Expand a leading `~/` (or sole `~`) against the home directory. */
export function expandHome(p) {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

/**
 * Profiles directory: `MODEL_ROUTER_PROFILES` (trimmed, `~` expanded) or
 * `~/.config/opencode/model-router.profiles`.
 * @param {object} [env] environment-like object (defaults to `process.env`).
 * @returns {string}
 */
export function profilesDir(env = process.env) {
  const raw = typeof env?.MODEL_ROUTER_PROFILES === 'string' ? env.MODEL_ROUTER_PROFILES.trim() : ''
  return raw ? expandHome(raw) : path.join(os.homedir(), '.config', DEFAULT_PROFILES_DIR)
}

/**
 * Names of the `*.json` profiles in a directory, sorted. Missing or unreadable
 * directory yields `[]`; names that are not `[A-Za-z0-9._-]+` are skipped.
 * @param {string} [dir] defaults to `profilesDir()`.
 * @returns {string[]}
 */
export function readProfileNames(dir = profilesDir()) {
  let entries
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return []
  }
  return entries
    .filter((file) => file.endsWith('.json'))
    .filter((file) => isFile(path.join(dir, file)))
    .map((file) => file.slice(0, -'.json'.length))
    .filter((name) => name && name !== '.' && name !== '..' && PROFILE_NAME_RE.test(name))
    .sort()
}

/** True when `p` resolves to an existing regular file (follows symlinks). */
function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/** Real path of an existing file/directory, else null. */
function realPath(p) {
  try {
    return fs.realpathSync(path.resolve(expandHome(p)))
  } catch {
    return null
  }
}

/**
 * Active profile for the current process: the launch-bound `MODEL_ROUTER_PROFILE`,
 * else the profile a symlinked global config resolves into, else none.
 * @param {object} [env] environment-like object (defaults to `process.env`).
 * @returns {{name: string, source: "launch"|"global"|"none"}}
 */
export function activeProfile(env = process.env) {
  const launch = typeof env?.MODEL_ROUTER_PROFILE === 'string' ? env.MODEL_ROUTER_PROFILE.trim() : ''
  if (launch) {
    const name = launch.toLowerCase().endsWith('.json') ? launch.slice(0, -'.json'.length) : launch
    const valid = name && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\') && PROFILE_NAME_RE.test(name)
    if (valid && isFile(path.join(profilesDir(env), `${name}.json`))) return { name, source: 'launch' }
  }

  const configured = typeof env?.MODEL_ROUTER_CONFIG === 'string' ? env.MODEL_ROUTER_CONFIG.trim() : ''
  const xdg = typeof env?.XDG_CONFIG_HOME === 'string' ? env.XDG_CONFIG_HOME.trim() : ''
  const base = xdg || path.join(os.homedir(), '.config')
  const config = realPath(configured || path.join(base, 'opencode', 'model-router.config.json'))
  const dir = realPath(profilesDir(env))
  if (config && dir && path.dirname(config) === dir) {
    const file = path.basename(config)
    if (file.endsWith('.json')) {
      const name = file.slice(0, -'.json'.length)
      if (name) return { name, source: 'global' }
    }
  }
  return { name: '', source: 'none' }
}

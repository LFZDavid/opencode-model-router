# opencode-model-router

Route automatiquement le modèle/variant des délégations `subagent` selon le prompt. Le cache (`cacheTtlMs`, clé prompt+config) court-circuite toute décision ; ordre non caché : Laya → modèle léger → règles fortes → règles faibles → défaut. Coût estimé avec Laya : ~0,6–1,1 s par décision non cachée. Fail-open : ne bloque jamais une délégation (toute erreur est avalée, `input.model` explicite gagne).

## Installation (3 méthodes)

**a) npm**

```bash
npm i -g opencode-model-router
```

```json
{ "plugins": [{ "package": "opencode-model-router" }] }
```

**b) Dossier local**

```json
{ "plugins": [{ "package": "/chemin/absolu/vers/opencode-model-router" }] }
```

⚠️ chemin de **DOSSIER** uniquement — un fichier `.js` est rejeté (`must be a directory`). `file:///...` et `./relatif` sont acceptés.

**c) Copie/symlink**

Copier ou symlinker le dossier dans `<config>/plugins/opencode-model-router/` — auto-scan + hot-reload, aucune déclaration dans `opencode.json`.

⚠️ Ne jamais déclarer deux fois (symlink + entrée `plugins`) : erreur `Duplicate plugin ID`.

## Install & update via GitHub

Déclarer une release GitHub dans `opencode.json` :

```jsonc
{"plugins": [{"package": "github:USER/opencode-model-router#v0.1.0"}]}
```

Specs acceptées : `github:user/repo#tag`, `git+https://github.com/user/repo.git#<sha40>`, dossier local absolu, `file://`, npm `pkg@1.0.0` ou `pkg` (sans auto-update). Un fichier `.js` seul est refusé : fournir un dossier.

- Upgrade : changer le tag dans `opencode.json` (rechargement auto du config), ou `opencode plugin update '<spec>'`.
- Rollback : remettre le tag précédent, ou un SHA complet pour un verrou strict.
- Cache : `~/.cache/opencode/npm/…` ; le serveur vérifie les plugins toutes les 24 h.
- Commandes utiles : `opencode plugin list|check|update`, puis `opencode service restart` si nécessaire.
- Piège : ne pas déclarer le plugin à la fois par symlink dans `<config>/plugins/` et dans `plugins` → `Duplicate plugin ID`.

## Config

`config.json` à côté de `index.js`, ou chemin alternatif via env `MODEL_ROUTER_CONFIG`. `{env:VAR}` dans les valeurs est expansé.

| Bloc | Contenu |
|------|---------|
| `categories` | `{catégorie: {level: [refs ordonnées]}}` — ref = `provider/model` ou `provider/model#variant` |
| `rules.strong` / `rules.weak` | règles de prompt → catégorie |
| `classification` | `baseUrl`, `path`, `timeoutMs`, `minConfidence`, `cacheTtlMs`, `auth`, `fallback` |
| `audit` | chemin JSONL d'audit |
| `debug` | `enabled`, `path`, `verbose`, `dryRun` |

`classification.auth` = `none|bearer|header` + `tokenEnv` ; token absent ou provider différent de `laya` → Laya et le modèle léger sont sautés, les règles s'appliquent directement sans appel réseau.

## Env

- `MODEL_ROUTER_CONFIG` — chemin alternatif du config
- `MODEL_ROUTER_DEBUG=1` — force debug (gagne sur config)
- `MODEL_ROUTER_DRY_RUN=1` — mode dry-run (gagne sur config)
- `<auth.tokenEnv>` — variable portant le token d'auth Laya

## Debug

`debug.enabled` → résumé de chargement + 1 ligne par délégation dans `debug.log` (`verbose` ajoute 200 caractères de prompt ; `dryRun` logge seulement, n'applique rien).

## Limites

- Seules valeurs de thinking contrôlables = **variantes** (`model#variant`)
- Catégorie `vision` = modèle multimodal de chat
- Modèles absents du registry live ignorés
- Aucun couplage aux agents/profils : `ctx.model.list()` uniquement

## Test

```bash
node test/router.test.js
```

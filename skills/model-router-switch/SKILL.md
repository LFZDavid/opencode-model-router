---
name: model-router-switch
description: Lister, afficher, valider ou activer un profil opencode-model-router existant (ls, show, --check, switch via symlink model-router.config.json). Utiliser quand l'utilisateur demande de "changer de profil opencode-model-router", "lister les profils", "quel est le profil actif", "activer oc-free", "valider un profil", ou "switcher model-router". Ne crée ni ne modifie aucun fichier de profil (voir skill model-router-profile).
---

# Model Router Switch

Bascule entre profils **existants** de `opencode-model-router`.

## Chemins

| Élément | Chemin |
|---|---|
| Profils (JSON) | `~/.config/opencode/model-router.profiles/<profil>.json` |
| Actif (symlink) | `~/.config/opencode/model-router.config.json` → `model-router.profiles/<profil>.json` |
| Wrapper agent | `~/.config/opencode/skills/model-router-switch/scripts/router-profile-ctl.sh` |

## Commandes agent

```bash
CTL=~/.config/opencode/skills/model-router-switch/scripts/router-profile-ctl.sh
bash "$CTL" ls            # lister profils, marque l'actif
bash "$CTL" show          # résumé du profil actif
bash "$CTL" --check       # valider refs/variantes + noms de rôles agents
bash "$CTL" <profil>      # activer <profil> (met à jour le symlink)
bash "$CTL" --help        # aide router-profile.sh
```

Le wrapper localise seul `router-profile.sh` dans le cache npm du plugin (`~/.cache/opencode/npm/git-opencode-model-router-*/<slot>/node_modules/opencode-model-router/scripts/router-profile.sh`, slot numérique le plus récent ; fallback `~/work/opencode-model-router/scripts/router-profile.sh` si cache absent). Aucun clone.

Alternative outil OpenCode (si disponible dans la session) : outil `model_router_profile` avec `action: ls | show | switch` et `name: <profil>` pour switch. Même sémantique ; préférer le wrapper si l'outil n'est pas exposé.

## Workflow changement de profil

1. **Vérifier l'existence** : `bash "$CTL" ls` → le profil cible doit y figurer. Sinon → erreur, renvoyer au skill `model-router-profile` pour le créer.
2. **Valider avant switch** (obligatoire) :
   ```bash
   MODEL_ROUTER_CONFIG="$HOME/.config/opencode/model-router.profiles/<profil>.json" \
     bash "$CTL" --check
   ```
   `--check` ne valide que le fichier pointé par `MODEL_ROUTER_CONFIG` (ou le symlink actif par défaut) — d'où l'override sur le profil ciblé. Exit 0 attendu ; sur exit 1/2 → NE PAS switcher, rapporter les lignes `INVALID`/`MISSING`/registry indisponible.
3. **Activer** : `bash "$CTL" <profil>` (met à jour le symlink `model-router.config.json`).
4. **Confirmer** : `bash "$CTL" show` (et/ou `ls`) → vérifier que `<profil>` est marqué actif.

## Après switch

- **Routage dynamique** (categories/rules) : s'applique immédiatement.
- **Assignation statique** (`roles` / `agents` / défaut racine) : lue au démarrage → **redémarrage ou reload OpenCode nécessaire**.
- Ne jamais prétendre redémarrer OpenCode soi-même : le rappeler à l'utilisateur.

## Exemples

```text
Utilisateur: active oc-free
→ bash "$CTL" ls                                   # oc-free présent
→ MODEL_ROUTER_CONFIG="$HOME/.config/opencode/model-router.profiles/oc-free.json" \
    bash "$CTL" --check
→ all refs valid
→ bash "$CTL" oc-free
→ bash "$CTL" show                                 # oc-free actif
→ "Profil oc-free actif. Redémarre/reload OpenCode pour roles/agents."
```

Sortie attendue `ls` (indicatif, `*` = profil actif) :
```text
  oc-free              https://laya.ovh.sitez-vous.com  categories=3
* oc                   https://laya.ovh.sitez-vous.com  categories=3
  oc-lite              https://laya.ovh.sitez-vous.com  categories=3
```

## Erreurs

| Cas | Symptôme | Action |
|---|---|---|
| Profil inexistant | `router-profile: profile not found: .../model-router.profiles/foo.json` (exit 1) | lister, proposer les noms valides ; création → skill `model-router-profile` |
| Plugin absent / script introuvable | `router-profile-ctl: router-profile.sh not found` (exit 127) | signaler plugin non installé, ne pas cloner |
| `--check` exit 1 | `INVALID`/`MISSING` refs, `N invalid ref(s)` | ne pas switcher, rapporter et corriger via `model-router-profile` |
| `--check` exit 2 | registry indisponible | ne pas switcher, réessayer quand OpenCode/registry disponible |
| Option inconnue | exit 64 + usage | voir `--help` |

## Sécurité

- Ce skill **n'écrit aucun fichier** hors le symlink `~/.config/opencode/model-router.config.json` (via `router-profile.sh <profil>`) ou `--force`.
- Ne jamais créer/éditer un fichier dans `model-router.profiles/` → déléguer au skill `model-router-profile`.
- Ne jamais écrire de secret, token ou clé dans un profil ou un rapport.

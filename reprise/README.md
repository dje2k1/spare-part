# Reprendre le chantier « version 4 »

Document de travail : il suffit de le lire pour reprendre, sans relire la conversation.
Le dossier `reprise/` entier est à supprimer avant la fusion dans `main`.

**En pause depuis le 28 décembre 2026.** Tout est sur la branche `claude/find-artifact-frl1xm`, au-dessus de `main`.
La version en ligne reste la 3.3 : rien de la version 4 n'est publié et aucune demande de fusion n'a été ouverte pour elle.

**La demande** : refonte complète, sans limite. Améliorer les fonctions existantes, en ajouter, rendre l'usage plus rapide
et plus beau, ajouter des effets de design, rendre l'application plus fluide. Le but : la meilleure application au monde
pour gérer des pièces détachées.

## Reprendre

```bash
git fetch origin claude/find-artifact-frl1xm && git checkout claude/find-artifact-frl1xm
npm ci && npm ci --prefix server
export REPO="$PWD" OUTILS=/chemin/du/dossier/temporaire/outils
mkdir -p "$OUTILS" && tar -xzf reprise/outils.tar.gz -C "$OUTILS"
"$OUTILS/verif.sh" rapide     # environ 10 s : 254 tests unitaires et 62 tests du serveur doivent passer
```

Ensuite, prendre le premier point de « Reste à faire ».

## Ce qui est fait

| Commit | Contenu |
|---|---|
| `720cf12` | Stockage : instantané et journal, une opération n'écrit plus toute la base |
| `ccc1356` | Moteur d'affichage : l'écran se met à jour sans être reconstruit, écrans enchaînés, feuille agrandie du pouce |
| `ebb2310` | Modèle de données v7 : réparations, fiches de montage, mouvements groupés, équivalences, comptage tournant |
| `00d1512` | Recherche universelle, réparations, fiches de montage, comptage du jour, accueil refait |
| `31d2358` | Scan « en lot », colis entre dépôts, fiche de sortie sur un seul écran |
| `d3115f1` | Journal jour par jour, tableau de bord qui se lit au doigt |
| `645e775` | Commandes et achats, préparation et réception guidées, seuils déjà cochés, « Annuler » à la place des confirmations |

**Tests le jour de la pause** : 254 unitaires et 62 côté serveur, aucun échec. De bout en bout, lancés depuis une copie neuve du
dépôt : 117 passés sur 120. Les 3 échecs viennent des tests, pas de l'application. Deux sont corrigés et repassent ;
reste « captures (design) » dans `smoke.spec.js`, qui ne ferme pas « Votre journée » à la première connexion (il ne tourne que si
`SHOTS_DIR` est défini, ce que fait `verif.sh`).

## Reste à faire, dans l'ordre

### 1. Finir les écrans

- **Réglage du comptage** : le champ `countPerDay` (0 à 100, 0 = désactivé) manque dans Administration → Données
  (`js/ui/views/admin.js`). L'opération `updateSettings` l'accepte déjà et l'écran Comptage y renvoie.
- **Inventaire** (`inventory.js`) : dernier grand écran d'avant la refonte, encore redessiné en entier à chaque geste. Le
  passer à `patchHtml`, avec la même carte que la préparation (`js/ui/checklist.js`). Garder : comptage à l'aveugle, lecture
  à la douchette (+1), brouillon, signature et PIN d'un responsable.
- **Photo** (`photo.js`), **connexion** (`login.js`), **bandeaux** (`js/ui/session.js`) : passer à `patchHtml`.
  `router.js`, `dialogs.js` et `print.js` gardent `setHtml`, c'est voulu.
- **Administration** (`admin.js`) : mêmes listes et mêmes gestes que le reste.
- **Grands écrans** (à partir de 64rem ; presque rien n'existe) : rail à gauche rempli depuis `destinations()` (`js/ui/nav.js`)
  par `updateChrome` (`js/ui/session.js`), barre du bas masquée ; feuille en panneau à droite, environ 30rem, pleine hauteur,
  qui glisse depuis la droite, sans geste de tirage ; accueil, scan (`.scan__aim`, `.scan__work`) et tableau de bord
  (`.dash__grid`, `.dash__period`) sur deux colonnes.
- **Pastille sur l'icône** de l'application (`navigator.setAppBadge`), même nombre que l'onglet Commandes. Les raccourcis
  d'application existent déjà.
- **Petits défauts** : « Toutes les familles » rogné dans Articles ; « Tout cocher » et « Tout décocher » affichés dans
  Seuils quand la liste est vide ; contenu visible sur 8 px sous le récapitulatif du scan ; hors du scan, le bouton principal
  remonte en fin de défilement.
- **Jamais regardés à l'écran** : rapports ; journal, réparations et comptage en sombre ; formulaires de réparation et de
  fiche de montage ; écarts à régler du comptage ; caméra en pause ; tout l'affichage large.
- En option : une ligne de point du jour pour les responsables à partir de `usefulElsewhere` ; « Identifier une pièce » par
  photo (lire d'abord `js/core/ai.js` et `server/ai.js`). La dictée vocale est écartée : l'audio partirait chez un tiers.

### 2. Effets signature

- À créer : le message de réussite en **ticket de métro poinçonné**.
- Déjà faits : chiffres à palettes, ligne dont les stations se remplissent, train qui part en fin de préparation et de
  réception, plaque qui voyage d'un écran à l'autre, graphiques lus au doigt.
- **Tous sont à décrire dans `DESIGN.md`**, encore en v3.2, qui exige qu'un effet y soit écrit.

### 3. Tests manquants

- Unitaires : `js/core/find.js` (pertinence, index gardé après un mouvement, `restIndex` selon le rôle), `fmtDay`, `fmtTime`,
  filtre `jobs` des mouvements.
- Bout en bout : recherche, réparations, fiches de montage, comptage du jour.
- `a11y.spec.js` : ajouter `#/search`, `#/jobs`, `#/job/<id>`, `#/kits`, `#/kit/<id>`, `#/count`, `#/pick/<id>`,
  `#/receive/<id>` et les écrans de fin (`#/scan/find` renvoie désormais à la recherche).
- `engine.spec.js`, « modification venue d'ailleurs… » : l'autre onglet ne modifie rien, le test ne prouve donc pas la mise à
  jour. Lui faire renommer un dépôt et exiger de le voir apparaître.

### 4. Vérification finale et version 4.0

- **Corriger une affirmation fausse de la 3.3** : « chaque test de sécurité vérifié en réintroduisant la faille »
  (`README.md` lignes 130 et 196, `docs/AUDIT.md` ligne 150). C'est vrai pour 8 des 14 tests de
  `tests/server/security.test.js`. Les 6 autres passent, sans cette contre-épreuve : empreinte de PIN absente de la
  connexion, les deux tests de changement de PIN, verrouillage journalisé, code d'accès trop court, configuration refusée au
  démarrage. Faire les 6 contre-épreuves, ou corriger le texte. De même « chacune avec son test » : A14 a été vérifié à la
  main et A15 est une étape de la CI.
- **Mesurer à nouveau la vitesse** (`perf/`), car journal, tableau de bord et commandes ont été réécrits depuis. Avant la
  refonte → dernière mesure, en ms, 3 000 pièces et processeur 4 fois plus lent : accueil 497 → 109, articles 559 → 115,
  journal 327 → 31, tableau de bord 447 → 55, seuils 4383 → 93. Le plan (288) et les commandes n'utilisent pas `cached()`.
- **Documentation** : `README.md` (nouvelles fonctions), `DESIGN.md`, `docs/AUDIT.md`, `docs/DEPLOIEMENT.md` (lignes 76 et
  99 : ajouter `archive-jobs.jsonl`).
- **Version** : `js/core/config.js`, `package.json`, `package-lock.json`, `README.md`, le test `smoke.spec.js` ligne 14
  (`/Version 3/`), puis `npm run sw`.
- Tout relancer (`verif.sh`), supprimer `reprise/`, pousser, puis **demander avant** d'ouvrir ou de fusionner une demande.

## Règles de travail

- Répondre en français. Pousser seulement sur la branche ci-dessus. Pas de demande de fusion sans accord explicite : un accord
  donné pour l'une ne vaut pas pour la suivante.
- Messages de commit : en français, comme les précédents, avec les lignes d'attribution données par la session.
- Un appui et « Annuler » quand l'action se rattrape (`doneWithUndo`) ; une confirmation seulement quand elle ne se rattrape pas.
- Regarder chaque écran modifié, en clair et en sombre, avant de l'enregistrer. Un test qui protège d'un défaut se contrôle
  en remettant ce défaut (`MUT=…`, voir Outils).

## Repères dans le code

L'application n'a ni étape de construction ni dépendance à l'exécution. `js/core/` est commun au mode autonome et au serveur,
`js/ui/` est l'interface.

**Opérations** — Toute modification passe par `run(op, paramètres)` et `js/core/registry.js` : ne jamais renommer une entrée.
Une opération vérifie tout avant la première écriture, refuse avec `fail()`, écrit l'historique et l'audit.

**Affichage**

| Outil | Rôle |
|---|---|
| `patchHtml(el, html)` | met à jour en place ; focus, défilement et saisie conservés. `setHtml` remplace tout |
| `data-key` | identité d'une ligne : à poser sur toute liste |
| `data-ean`, `data-id` sur un champ | un champ qui parle d'une autre pièce est un autre champ : la saisie ne suit pas |
| `data-keep` | contenu tenu par la vue (vidéo, messages) : jamais touché |
| `data-flip`, `data-flap` | liste dont les lignes glissent ; nombre dont les chiffres basculent |
| `cached(nom, fn)` | requête gardée tant que la base ne change pas ; mettre les paramètres dans le nom, ne pas modifier le résultat |
| `moreButton`, `PAGE` | listes longues, 60 lignes puis la suite |
| `refresh()` | **asynchrone** : dans un test, attendre le nouvel état avant de compter |
| `mount(root, r)` | appelé aussi à chaque mise à jour : tester `r.via === 'update'` |

**Briques communes** — `js/ui/checklist.js` (contrôle pièce par pièce), `quick.js` (gestes avec retour en arrière), `picker.js`
(scanner ou chercher), `codebar.js` (douchette, caméra), `lot.js` (scan en lot), `readout.js` (graphiques), `motion.js`
(mouvement), `components.js` (dont `terminus`, `voie`, `pageHead`), `dialogs.js`. Côté données : `js/core/work.js`,
`planning.js`, `insight.js`, `find.js`, `search.js`.

**Charte « Plaques & lignes »** (`DESIGN.md`) — Aplats d'émail à liseré blanc, lignes de métro, une police. Elle refuse
dégradés décoratifs, verre dépoli, halos, émojis et animations en boucle. Mouvements de 150 à 320 ms, jamais de boucle,
`prefers-reduced-motion` respecté, rien d'animé pour un geste fait cent fois par jour.

## Pièges

- Après tout fichier servi modifié ou ajouté : `npm run sw`, sinon `pwa.test.js` échoue.
- `lint.test.js` refuse : import inutilisé, gestionnaire ou style en ligne, attribut sans guillemets, booléen ARIA sans
  `String(…)`, `innerHTML` hors de `js/ui/dom.js`, action `data-action` non enregistrée.
- La classe `.check` est l'étiquette d'une case à cocher : ne pas la poser sur une section (préparation et réception : `.tour`).
- Tout style `:hover` va dans `@media (hover: hover)`.
- Les données de démonstration changent selon le jour et l'heure (le lundi est le plus pauvre) : un test fixe lui-même les stocks dont il
  dépend. `demo.mjs` montre ce que chaque jour contient.
- Un test du serveur qui échoue laisse le processus ouvert : toujours `timeout`.
- Safari avant 17.4 n'a pas `Map.groupBy`.

## Outils

Contenu de `outils.tar.gz`. Tous lisent `REPO` ; ceux qui ouvrent un navigateur demandent `NODE_PATH=$(npm root -g)`.

| Fichier | Usage |
|---|---|
| `verif.sh` | tous les tests en parallèle : `verif.sh rapide` (10 s) ou `verif.sh` (environ 2 min, en arrière-plan) |
| `e2e.sh` | tests de bout en bout sur une copie du dépôt : `PORT=4175 e2e.sh a orders warehouse` ; `MUT="fichier\|texte\|défaut"` pour une contre-épreuve |
| `flow.mjs`, `scenarios/` | parcours filmé, une capture par étape ; le compte à utiliser est en tête de chaque scénario |
| `shot.mjs`, `planche.py` | captures d'écrans, puis assemblage côte à côte |
| `demo.mjs` | contenu des données de démonstration pour les sept prochains jours |
| `perf/` | `big.mjs` crée une base de 3 000 pièces, `perf.mjs` mesure chaque écran |

Les deux scripts de `perf/` n'ont pas été relancés
depuis leur mise en archive. Pour les parcours et captures, lancer d'abord `npm run serve` (`http://127.0.0.1:4173/spare-part/`). Le mode serveur se lance
avec `npm run server:demo` (`http://127.0.0.1:8080`, code `DEMO`). Comptes : Sophie Martin 2345 (responsable, Paris), Julie
Laurent 4567 (opératrice, Paris), Karim Benali 2468 (responsable, entrepôt), Léa Moreau 1357 (entrepôt), Marc Dubois 3456
(responsable, Lyon), Pierre Blanc 5678 (Nice), Administrateur 1234. Chromium est déjà installé : ne pas lancer
`playwright install`.

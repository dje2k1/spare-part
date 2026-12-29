# MODE — Gestion de stock

Application de gestion de pièces détachées pour des **ateliers de réparation, avec ou sans entrepôt central** : retrouver une
pièce, la sortir, la réserver pour une réparation, compter, commander, recevoir, étiqueter, suivre. Une seule application pour
le téléphone, la tablette et l'ordinateur (PWA), utilisable hors ligne, en thème clair ou sombre, sans aucune compilation.

> Version 4.0 · réparations et fiches de montage, recherche qui comprend les fautes de frappe et les gestes écrits, comptage
> du jour, reconnaissance d'une pièce par photo, Face ID, grands écrans. Charte graphique « Plaques & lignes » : la
> signalétique parisienne appliquée au stock ([système de design](DESIGN.md)).

**[Guide d'utilisation (PDF, 40 pages)](docs/guide-utilisateur.pdf)** : un geste par page, avec l'écran où il se fait.

## Deux façons de l'utiliser

| | **Mode serveur** (plusieurs sites) | **Mode autonome** |
|---|---|---|
| Pour | Entrepôt et ateliers physiquement séparés, ~100 utilisateurs | Un seul poste ou un essai |
| Données | Une base commune sur le serveur de l'entreprise, copie locale sur chaque appareil | Sur l'appareil uniquement |
| Synchronisation | Temps réel entre tous les appareils ; saisie hors ligne envoyée au retour du réseau | Aucune |
| Connexion | Code d'accès de l'entreprise (une fois par appareil) puis PIN vérifié par le serveur | PIN vérifié sur l'appareil |
| Ouvrir sans PIN | Face ID, empreinte ou Windows Hello, vérifié par le serveur | Vérifié sur l'appareil |
| Photo (IA) | Clé API sur le serveur, quota par compte, ouverte à tous | Clé personnelle saisie sur l'appareil par un responsable |
| Hébergement | Docker + HTTPS (Caddy inclus) : **[guide de déploiement](docs/DEPLOIEMENT.md)** | GitHub Pages ou tout hébergement statique |

Le mode est détecté tout seul : servie par le serveur de synchronisation, la page passe en mode serveur ; servie en
statique, elle reste autonome. Le même code métier (`js/core/`) s'exécute sur les appareils **et** sur le serveur.

Essai rapide du mode serveur : `npm ci --prefix server && npm run server:demo` puis `http://127.0.0.1:8080`
(code d'accès `DEMO`). Comptes de démonstration (PIN affichés à la connexion) : `Administrateur 1234`,
`Sophie Martin 2345` (responsable, Paris), `Julie Laurent 4567` (opératrice, Paris), `Karim Benali 2468` (responsable, entrepôt),
`Léa Moreau 1357` (opératrice, entrepôt). **Passez en production** (Administration → Données) avant de saisir de vraies données.

## Ce qu'on y fait

**L'accueil** porte la plaque du dépôt avec trois chiffres (stock sain, alertes, à recevoir ou à préparer), la recherche, la
**ligne des commandes en cours** (chaque commande sur le tronçon de son état réel), quatre plaques d'action — en atelier :
*Sortir*, *Réparations*, *Réceptionner*, *Commander* ; à l'entrepôt : *Préparer*, *Réceptionner*, *Sortir*, *Commander* —,
des raccourcis, ce qu'il y a à faire aujourd'hui et les entrées et sorties de la semaine.

* **Chercher** : une pièce, un emplacement, une réparation, une commande, un écran, dans un seul champ. Les mots peuvent être
  incomplets, dans le désordre ou mal tapés ; un numéro, lui, n'est jamais deviné. On peut aussi **écrire le geste** :
  « sortir 2 zip noir », « +5 bouton nacre », « commander 10 aiguille », « compter fermoir ».
* **Sortir, entrer** : au scan (caméra ou douchette), une pièce à la fois ou **en lot** — les codes s'enchaînent, une seule
  validation, liste gardée si le téléphone se verrouille. Le stock restant s'affiche avant de valider ; un code inconnu mène à
  la bonne pièce ou à sa création.
* **Reconnaître par photo** une pièce sans étiquette ni code : elle est comparée au catalogue, la plus ressemblante d'abord,
  avec la raison. Pas au catalogue : sa fiche se crée préremplie. À partir de la photo d'un produit entier : la liste de ses
  pièces, et sa fiche de montage.
* **Réparations** : un dossier **réserve** ses pièces sans les sortir ; il dit s'il est prêt à monter ou ce qui manque, et ce
  qui est déjà commandé. Prélever tout, une ligne ou au scan ; un surplus retourne en stock ; bon imprimable.
* **Fiches de montage** : la liste des pièces d'un montage type. L'écran répond « combien puis-je en assembler ? » et « qu'est-ce
  qui bloque ? », puis sort les pièces ou ouvre la réparation. Les pièces **équivalentes** sont proposées quand l'une manque.
* **Compter** : quelques pièces par jour, dans l'ordre des emplacements (celles qui comptent le plus reviennent plus souvent) ;
  un appui si le stock est juste. L'**inventaire guidé** couvre tout le dépôt, quelques racks, les pièces sous leur
  seuil ou celles qu'on n'a pas vérifiées depuis trois mois : pavé de chiffres ou scan, puis les écarts, une signature et le PIN d'un
  responsable. Une sortie faite pendant l'inventaire n'est pas effacée par sa validation.
* **Commander et recevoir** : un atelier commande à l'entrepôt central ; sans entrepôt, il commande **directement à ses
  fournisseurs**, avec les mêmes propositions de quantités. Préparation et réception se contrôlent pièce par pièce, écarts et
  reliquats compris. Un **colis entre dépôts** part et se reçoit d'un seul geste.
* **Seuils intelligents** proposés à partir de la consommation et du délai mesuré ; **étiquettes** de pièces et
  d'emplacements (planches A4, rouleau thermique, ZPL).
* **Suivre** : tableau de bord qui répond par une phrase puis montre, courbes lisibles au doigt ; ruptures à venir, stock
  dormant ; rapport hebdomadaire ; journal jour par jour. **Import et export Excel ou CSV** : colonnes reconnues à leur titre,
  aperçu avant d'écrire, fichier choisi, glissé ou cellules collées.

Partout :

* **Un appui, et « Annuler »** : ce qui se défait ne demande pas de confirmation ; ce qui ne se défait pas en demande une.
* **Rien à refaire** : une fiche fermée à moitié remplie se rouvre d'un appui (« Reprendre »). Après un verrouillage, la même
  personne retrouve son écran, ses filtres et la fiche qu'elle remplissait ; si le téléphone a refermé l'application, son
  écran. La personne suivante trouve des écrans neufs.
* **Raccourcis de l'icône** (appui long, Android et ordinateur) : « Sortie de stock », « Rechercher une pièce », « Commandes »,
  « Entrée de stock » ouvrent leur écran dès la connexion.
* **Douchette** (lecteur Bluetooth ou USB en mode clavier) : utilisable sur tout écran, même si un champ a le focus. Les
  écritures d'un même code (UPC-A, EAN-13, GTIN-14) retrouvent la même pièce.
* **Ordinateur et tablette couchée** : le plan de la ligne du dépôt à gauche, la recherche en haut (`/` ou Ctrl/⌘ K), la fiche
  à côté de la liste.
* **Connexion** : l'appareil se souvient des personnes qui s'en servent ; PIN, ou Face ID et empreinte sur un appareil personnel.
* **Repères** : chaque section porte un émail, comme une ligne de métro ; les emplacements sont des plaques de rue bleues ;
  les chiffres sont grands et étroits. Rien ne bouge si le téléphone est réglé sur « réduire les animations ».

### Rôles

| Permission | Opérateur | Responsable | Administrateur |
|---|:-:|:-:|:-:|
| Entrées, sorties, transferts, réparations, comptage du jour, commande à l'entrepôt, préparation (entrepôt), réception, étiquettes, création de pièce, reconnaissance par photo | ✔ | ✔ | ✔ |
| Corriger le stock et trancher un écart, inventaire, catalogue, fiches de montage, import et export, emplacements, audit, commandes fournisseurs, fournisseurs, seuils, rapport, analyse d'un produit par photo | | ✔ | ✔ |
| Utilisateurs, dépôts, sauvegarde et restauration, réglages, passage en production, tous les dépôts | | | ✔ |

Les droits sont vérifiés **dans la couche métier** (`js/core/ops*.js`), pas seulement en masquant des boutons — et en mode
serveur, par le serveur avec l'identité de la session. Un opérateur ou un responsable n'agit que sur son dépôt.

## Développer

```bash
npm install                 # outils de test (Playwright, axe-core) ; l'application n'a aucune dépendance
npm ci --prefix server      # serveur : une seule dépendance (SDK Anthropic, pour le relais photo)
npm run serve               # mode autonome : http://127.0.0.1:4173/spare-part/ (même sous-chemin que GitHub Pages)
npm run server:demo         # mode serveur avec données de démonstration : http://127.0.0.1:8080 (code DEMO)
npm run test:unit           # tests unitaires (node:test), sans navigateur
npm run test:server         # serveur : journal, API, sécurité, temps réel, moteur de synchronisation, relais IA
npm run test:e2e            # bout en bout (Chromium via Playwright), modes autonome ET serveur
npm run sw                  # régénère la liste de pré-cache de sw.js — OBLIGATOIRE après tout ajout/suppression de fichier
npm run guide               # refait docs/guide-utilisateur.pdf (une vingtaine de secondes) — à relancer quand un écran change
```

### Architecture

```
index.html              coquille : CSP stricte, sprite d'icônes, aucun script ni style en ligne ; meta « mode-sync »
manifest.webmanifest    PWA          sw.js   hors-ligne (pré-cache versionné, mise à jour proposée, API jamais en cache)
css/                    tokens (clair/sombre) · base · components · views · work (écrans de travail) · wide (grands écrans) · print
js/core/                métier pur, sans DOM — exécuté sur les appareils ET sur le serveur, testé en Node
  schema.js             modèle v7 (dépôts, commandes, fournisseurs, réparations, fiches de montage, équivalences) + migrations
  ops*.js               TOUTES les mutations : stock et comptes (ops), commandes (-orders), atelier (-work), import (-import) ;
                        garde-fous communs dans ops-kit.js (identifiants déterministes, journalisation)
  registry.js           nom stable de chaque opération (ce qui circule entre appareils et serveur)
  recorder.js store.js  opération transactionnelle, delta et retour arrière · stockage local : instantané + journal
  sync-engine.js        appareil en mode serveur : exécution anticipée, file hors ligne, rebasage sur les événements
  search.js find.js     moteur de recherche (index, fautes de frappe, gestes écrits) · ce qu'on y cherche
  work.js insight.js    réparations, montages, comptage du jour, équivalences · tableau de bord
  planning.js           seuils intelligents, prévisions de rupture, préparation, achats, briefing, rapport
  ai.js identify.js     analyse d'un produit · reconnaissance d'une pièce du catalogue
  auth.js passkey.js    PIN et droits · clé d'accès d'un appareil (WebAuthn), vérifiée par l'appareil ou le serveur
  queries.js setup.js seed.js   lectures · mise en service · données de démonstration
js/lib/                 texte et typographie, CSV, Excel (.xlsx), EAN-13, QR, graphiques SVG, images, étiquettes (A4, ZPL)
js/ui/                  routeur, mise à jour sur place (patch, morph), mouvement, feuilles <dialog>, délégation d'événements,
                        session, douchette et caméra (codebar), fichiers glissés ou collés (drop), grands écrans (wide, rail),
                        mode serveur (sync-ui, net, idb), ouverture sans PIN (unlock)
js/ui/views/            un fichier par écran
server/                 serveur de synchronisation (node:http, sans framework)
  sync-store.js         base qui fait foi : journal d'événements fsync, instantanés, rejeu, doublons, diffusion
  auth.js passkeys.js   code d'accès, PIN, sessions, limites · clés d'accès des appareils
  app.js backups.js     API, flux SSE, fichiers, en-têtes de sécurité · sauvegardes quotidiennes
  ai.js index.js        relais d'analyse photo (SDK Anthropic) · configuration par variables d'environnement
Dockerfile docker-compose.yml Caddyfile .env.example   déploiement (voir docs/DEPLOIEMENT.md)
tests/unit/ tests/server/ tests/e2e/
scripts/                guide d'utilisation (guide.js : ouvre l'application, fait chaque geste, photographie, compose le PDF ;
                        textes dans guide/pages.js) · liste de pré-cache · icônes · bibliothèques embarquées
```

Conventions : bloc__élément--modificateur en CSS ; aucune interaction par attribut `onclick` — tout passe par
`data-action` / `data-change` / `data-submit` (`js/ui/dom.js`) ; tout HTML est produit par le gabarit `html` qui échappe
automatiquement et pose les espaces insécables ; un écran se met à jour **sur place** (`patchHtml`), jamais en entier : ce qui
a une identité porte `data-key` ; **toute mutation passe par une opération du registre** via `run()` (locale, ou envoyée au
serveur).

### Tests

* **Unitaires** (323) : schéma et migrations, stockage (instantané, journal, reprise après écriture interrompue), PIN et
  verrouillage, chaque opération métier (limites, rôles, cloisonnement, commandes, reliquats, achats, réparations,
  réservations, comptages), enregistreur de deltas (retour arrière, application à une copie), recherche et classement, seuils
  et prévisions, tableau de bord, import et export Excel, étiquettes, CSV, codes équivalents, QR, IA, clés d'accès, contrastes
  WCAG, cohérence PWA (empreinte du cache), règles statiques (syntaxe, imports manquants ou inutiles, `innerHTML`, styles et
  gestionnaires en ligne, ARIA), **code mort** (fonction, classe, icône, variable CSS ou action que rien n'emploie),
  boutons cités par le guide d'utilisation, **montée en charge** (3 000 pièces, 1 200 commandes : chaque écran sous budget),
  bibliothèques embarquées identiques aux paquets npm, durcissement du déploiement (Compose, Caddy, image).
* **Serveur** (87, contre le vrai serveur) : journal (doublons, refus sans effet, identité imposée, reprise après arrêt
  brutal et ligne tronquée, journal corrompu refusé, archivage, base d'une autre version convertie ou refusée), API (code d'accès, verrouillage, cookie, CSRF, jetons forgés,
  révocation, sauvegarde et restauration, fichiers non servis), temps réel (SSE, `Last-Event-ID`), **moteur de
  synchronisation** (deux appareils, hors ligne avec redémarrage, conflit entre sites, réponse perdue, session expirée,
  divergence détectée et corrigée, envois découpés selon leur poids), inventaire validé par un autre compte, Face ID et
  empreinte (défi à usage unique, clé retirée, PIN changé), relais IA (API Anthropic simulée, quota, erreurs), **sécurité**
  (les 14 tests de la version 3.3, chacun vérifié en réintroduisant la faille qu'il vise).
* **Bout en bout** (235, Chromium) : tous les écrans et parcours, sur téléphone (390 px), tablette et ordinateur ; douchette
  (y compris dans un champ), scan en lot, réparations, inventaire, commandes, fichiers glissés et collés, clavier, sécurité,
  hors-ligne, mise à jour du service worker, accessibilité axe-core (WCAG 2.1 A/AA, clair et sombre) ; **mode serveur** avec un
  vrai serveur par test : temps réel entre deux navigateurs, saisie hors ligne puis envoi, conflit signalé, compte supprimé,
  Face ID, photo relayée. Tout test échoue sur une erreur JS, une violation de CSP ou une réponse HTTP ≥ 400 inattendue.

Un test qui ne peut pas échouer ne prouve rien : ceux de la sécurité, de Face ID, de la recherche, de la photo et des
fichiers glissés ou collés ont été contrôlés en remettant dans le code les défauts qu'ils visent.

## Données et sauvegarde

* **Mode serveur** : la base fait foi sur le serveur (journal écrit sur disque avant chaque réponse + instantanés).
  Une sauvegarde complète est faite **chaque jour** sur le serveur (14 jours conservés, téléchargeables depuis
  Administration → Données) ; en plus : *Télécharger la sauvegarde du serveur* et sauvegarde du volume Docker
  ([guide](docs/DEPLOIEMENT.md#6-sauvegardes)). Les commandes, transferts et réparations terminés depuis plus de 13 mois
  sont archivés sur le serveur : la base envoyée aux appareils reste légère. Chaque appareil garde une copie locale
  (IndexedDB) pour le hors-ligne.
* **Mode autonome** : tout est dans le navigateur (`localStorage` : un instantané de la base, puis un journal des opérations,
  si bien qu'une saisie n'écrit que sa propre différence) ; **effacer les données du site ou changer d'appareil fait perdre
  la base** : exportez régulièrement une sauvegarde. L'accueil la réclame à l'administrateur au bout d'une semaine et de
  trente modifications.

Les sauvegardes contiennent les empreintes de PIN : conservez-les comme un secret. Les clés de Face ID et d'empreinte n'en
font pas partie. Les bases des versions précédentes sont converties toutes seules à l'ouverture (le serveur garde d'abord une
copie de l'original) ; l'inverse n'est pas possible : [revenir en arrière](docs/DEPLOIEMENT.md#passer-de-la-33-à-la-40).

## Sécurité

Partout : CSP `script-src 'self'` (aucun script en ligne, aucun `eval`, aucune ressource tierce), rendu auto-échappé,
PIN hachés PBKDF2-SHA256 salés, verrouillage progressif (30 s → 15 min), verrouillage après inactivité, permissions
vérifiées dans le métier, opérations transactionnelles, validation de toutes les entrées (CSV, sauvegardes, IA, images).

En **mode serveur** en plus : code d'accès de l'entreprise (8 caractères minimum), PIN vérifiés par le serveur avec
verrouillage par compte (journalisé) et limitation par adresse, PIN de 6 chiffres pour les administrateurs, changement de
PIN vérifié par le serveur, session en cookie `HttpOnly` / `SameSite=Strict` / `Secure` (empreinte seule côté serveur),
protection CSRF, chaque opération réexécutée par le serveur avec l'identité de la session, **aucune empreinte de PIN
envoyée aux appareils** (vérificateur hors ligne fabriqué sur l'appareil, 12 h, effacé à la déconnexion), journal d'audit
réservé aux responsables et administrateurs, jamais tronqué ni falsifiable depuis un appareil, ressources bornées (flux,
calculs, débit d'opérations, sessions), conteneur en lecture seule sans privilège, clé Anthropic uniquement sur le
serveur. Un inventaire validé par quelqu'un d'autre l'est contre son PIN, vérifié par le serveur : le nom envoyé par un
appareil n'est pas cru.

**Face ID, empreinte, Windows Hello** (facultatif, activé contre son PIN) : l'appareil reconnaît la personne et signe un
défi à usage unique ; ni le visage ni l'empreinte n'en sortent, et le serveur ne garde qu'une clé publique. Une clé tombe
avec le PIN qui l'a autorisée. À réserver aux appareils personnels : le téléphone reconnaît toute personne enregistrée dans
ses réglages, sans dire laquelle.

Audits, correctifs et risques résiduels : [AUDIT.md, passe 5](docs/AUDIT.md#passe-5--audit-de-sécurité-version-33) (sécurité) et
[passe 6](docs/AUDIT.md#passe-6--version-40) (version 4.0) ; exploitation : [guide de déploiement §8](docs/DEPLOIEMENT.md#8-sécurité).

**Limites du mode autonome** : un PIN court reste devinable hors ligne par qui lit le stockage de l'appareil, la base et
le journal sont modifiables avec les outils du navigateur, et chaque appareil a sa propre base (pas de synchronisation).
Sur GitHub Pages, tous les sites d'un même compte partagent l'origine `<compte>.github.io` (donc le stockage) : pour de
vraies données, préférez le mode serveur ou un domaine dédié.

### Analyse de photo (IA)

Fonction facultative, par l'API Claude. Deux questions, une même photo :

* **Quelle est cette pièce ?** (tous) La photo part avec la désignation, la famille et la référence des pièces du catalogue —
  ni stock, ni prix, ni fournisseur. Le modèle désigne des lignes de cette liste et rien d'autre : cinq réponses au plus, la
  plus ressemblante d'abord, chacune avec son degré de certitude et sa raison. Au-delà de 3 000 références, celles que le
  dépôt possède passent d'abord.
* **Quelles pièces dans ce produit ?** (responsables) Les pièces détachées probables d'un produit, à ajouter au catalogue, avec
  sa fiche de montage. Les codes-barres proposés par le modèle sont ignorés : des codes internes sont attribués.

Rien ne change en stock sans un appui. Mode serveur : la clé est sur le serveur (`ANTHROPIC_API_KEY`), quota par compte, et le
catalogue comparé est celui du serveur. Mode autonome : la clé d'un responsable, gardée dans le navigateur, envoyée uniquement
à `api.anthropic.com`. La photo est réduite à 1 024 px avant envoi ; le modèle est défini à un seul endroit (`AI.model`,
`js/core/ai.js`). Les tests simulent l'API : la justesse des réponses sur vos propres pièces reste à constater à l'usage.

## Déployer / mettre à jour

1. Modifier le code, **`npm run sw`**, puis `npm test`. `pwa.test.js` échoue si la liste de pré-cache ou l'empreinte
   du contenu sont périmées : la version du cache (`sw.js`) intègre une empreinte de tous les fichiers servis, si bien
   que chaque livraison renouvelle le cache des appareils, même sans changement de numéro de version.
2. Incrémenter `APP_VERSION` (`js/core/config.js`) pour toute livraison notable (numéro affiché) : les appareils
   reçoivent un bandeau « Mettre à jour », jamais de rechargement imposé en pleine saisie.
3. Mode serveur : `git pull && docker compose up -d --build` sur le serveur
   ([passer de la 3.3 à la 4.0](docs/DEPLOIEMENT.md#passer-de-la-33-à-la-40)). Mode autonome : pousser sur la branche servie
   par GitHub Pages.

## Historique

Version 4.0 : refonte de l'application entière ([défauts corrigés, mesures, limites](docs/AUDIT.md#passe-6--version-40)).
Nouveau : réparations qui réservent leurs pièces, fiches de montage, pièces équivalentes, sorties en lot, colis entre dépôts,
comptage du jour, recherche universelle et gestes écrits, reconnaissance d'une pièce par photo, achats directs pour un
atelier sans entrepôt, import et export Excel, Face ID et empreinte, disposition pour grands écrans. Refait : accueil, scan,
commandes, inventaire, tableau de bord, journal, administration, connexion. Partout : « Annuler » à la place des
confirmations, écrans mis à jour sur place, une saisie enregistrée en quelques millisecondes au lieu de plusieurs centaines
sur un gros catalogue. Corrigé en mode serveur : un inventaire ne pouvait pas être validé, et une longue file de photos
prises hors ligne pouvait bloquer l'envoi.
Version 3.3 : audit de sécurité complet ([constats, correctifs et risques résiduels](docs/AUDIT.md#passe-5--audit-de-sécurité-version-33)) —
adresse réelle derrière le proxy (limitation des essais incontournable), code d'accès de 8 caractères minimum, changement
de PIN vérifié par le serveur, plus aucune empreinte de PIN envoyée aux appareils, journal d'audit réservé et archivé au
lieu d'être tronqué, verrouillages journalisés, ressources du serveur bornées, PIN de 6 chiffres pour les administrateurs,
conteneurs durcis, bibliothèques embarquées vérifiées octet pour octet.
Version 3.2 : nouvelle charte graphique « Plaques & lignes » ([système de design](DESIGN.md)) — police unique
Archivo variable (étroite pour la signalétique), émaux par section aux contrastes vérifiés par les tests, plaques et
lignes de métro (ligne des commandes en cours sur l'accueil, trajets des transferts, historiques à stations), icônes
et impression assorties, plus aucun effet décoratif en boucle.
Version 3.1 : passe complète d'audit ([constats et corrections](docs/AUDIT.md#passe-4--version-31)) — calculs indexés
(accueil 70 fois plus rapide sur un gros catalogue), douchette robuste, comptage d'inventaire au scan, historique de
session avec annulation, codes équivalents, indicateurs justes pour les ateliers et l'entrepôt, cache hors ligne toujours
renouvelé, sauvegardes quotidiennes et archivage côté serveur, fichiers compressés.
Version 3 : entrepôt central et ateliers, commandes internes et fournisseurs, seuils intelligents, étiquettes thermiques et
bureautiques, briefing et rapport, serveur de synchronisation et relais IA, nouvel accueil magasinier. Version 2 : refonte
modulaire (PWA hors-ligne, tests, sécurité) — voir `docs/AUDIT.md`. Les anciennes pages `index-old.html` et `index2.html`
restent consultables dans l'historique git.

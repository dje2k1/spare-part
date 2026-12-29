# Audit de MODE Stock (version 2 initiale)

Audit réalisé sur `index.html` (3 453 lignes, état de `main` après la PR #1), complété par
l'exécution réelle de l'application (captures mobiles 390 px, Chromium) et la comparaison
avec `index2.html` (variante Dynamsoft) et `index-old.html`.

Chaque constat est marqué : ✅ corrigé dans la refonte · 💡 proposition non réalisée (voir §6).

## 1. Fonctionnel

| # | Constat | Effet | Statut |
|---|---------|-------|--------|
| F1 | L'opération (entrée/sortie/transfert) est figée par le bouton d'accueil ; le « scanner libre » promet « Choisissez l'opération après détection » mais n'offre aucun choix | Obligation de repasser par l'accueil pour changer d'opération | ✅ sélecteur de mode dans l'écran de scan |
| F2 | Après chaque validation, retour automatique à l'accueil | Pas de scan en série (cas d'usage principal d'un entrepôt) | ✅ scan continu + récapitulatif de session |
| F3 | Aucune annulation d'une saisie erronée | Une mauvaise quantité impose une contre-opération manuelle | ✅ « Annuler » sur chaque confirmation (toast), annulation autorisée 15 min par la couche métier |
| F4 | Un transfert en attente ne peut être ni annulé ni refusé | Stock bloqué « en transit » indéfiniment | ✅ annuler (expéditeur) / refuser (destinataire) |
| F5 | « Entrées 30j », « Sorties 30j » et « Top opérateurs (30j) » ne filtrent pas sur 30 jours | Chiffres faux | ✅ filtre de période réel (7/30/90 j) |
| F6 | Historique plafonné à 500 lignes alors que la courbe « 30 jours » en dépend ; axe Y dégénéré quand la variation est faible (`1045, 1045, 1045, 1044, 1044`) | Courbe fausse ou plate | ✅ plafond relevé, axe calculé, courbe SVG |
| F7 | Plan : une seule colonne ⇒ cellules de ~440 px de haut ; « 100 % occupé » pour le rack alors que le global affiche 50 % | Écran inexploitable et incohérent | ✅ grille réelle, un seul calcul |
| F8 | Données de démo à dates absolues (mai) ; aujourd'hui = octobre | « 0 mouvement aujourd'hui », courbe plate | ✅ démo générée relativement à la date du jour |
| F9 | Catalogue et Stock = 2 listes + 3 fiches différentes pour le même article | Navigation et code dupliqués | ✅ une liste « Articles » + une fiche unifiée |
| F10 | Aucune sauvegarde/restauration alors que toute la donnée vit dans le navigateur | Perte totale si le stockage est purgé | ✅ export/import JSON validé + stockage persistant + rappel |
| F11 | Suppression d'un article/dépôt sans garde-fou sur le stock restant | Perte silencieuse de stock | ✅ refus si stock non nul |
| F12 | Rôles non appliqués : tout utilisateur peut corriger des stocks, supprimer des articles, appeler `showView('admin')` | Le rôle « opérateur » n'a aucune portée réelle | ✅ permissions vérifiées dans la couche métier |
| F13 | Recherche sensible aux accents (« bandouliere » ne trouve pas « Bandoulière ») | Résultats manqués | ✅ recherche insensible aux accents |
| F14 | Aucune navigation par historique : le retour Android quitte l'application | Perte de contexte | ✅ routage par hash + retour système |
| F15 | Pas de liste de réassort ni d'export | Réapprovisionnement manuel | ✅ « À réapprovisionner » + exports CSV |
| F16 | Pas de motif sur les sorties, pas d'étiquettes imprimables pour articles sans code-barres | Traçabilité faible | ✅ motifs + codes internes EAN-13 + étiquettes |
| F17 | Le décodeur EAN-13 de repli (photo fixe) renvoyait un code sur 286 lignes de bruit aléatoire sur 300 : tolérances trop larges, pas de zone de silence ni de contrôle des gardes ; mon ancien test acceptait ce cas (« soit null, soit un EAN valide ») et le masquait | Une photo sans code-barres pouvait enregistrer un mouvement sur un mauvais article | ✅ décodeur durci (silence, gardes, cohérence d'unité, meilleur appariement) + binarisation corrigée ; 0 faux positif sur 1 000 lignes de bruit |

## 2. Ergonomie et design

| # | Constat | Statut |
|---|---------|--------|
| U1 | Libellés à 8 px, majuscules espacées ; onglets inactifs `#c8c4bc` sur blanc = 1,74:1, libellés `#8c8880` = 3,53:1, placeholders `#eeede9` = 1,17:1 (seuil WCAG AA : 4,5:1) | ✅ échelle typographique ≥ 12 px, contrastes ≥ 4,5:1 vérifiés par axe-core |
| U2 | `user-scalable=no` interdit le zoom (WCAG 1.4.4) ; il masquait le zoom automatique d'iOS sur les champs < 16 px | ✅ zoom autorisé, champs à 16 px |
| U3 | Bouton « MENU » qui déborde de son cadre ; « MVTS AUJOURD'HUI » tronqué | ✅ |
| U4 | Emojis (📦 📍) utilisés comme icônes : rendu différent selon la plateforme | ✅ jeu d'icônes SVG unique |
| U5 | Zones tactiles < 44 px (nav, chips) ; viewport de scan de 220 px | ✅ cibles ≥ 44 px, viewport de scan agrandi (repris d'`index2.html`) |
| U6 | Connexion : saisie du nom au clavier + choix du dépôt + PIN ; les comptes de démo et leurs PIN sont affichés en clair | ✅ choix du profil + clavier PIN, aide de démo uniquement en mode démo |
| U7 | Pas de thème sombre, pas de `prefers-reduced-motion`, focus clavier invisible, pas de rôles ARIA ni de piège de focus dans les fiches | ✅ |
| U8 | Écran « Scanner » vide sous le viewport ; aucune aide contextuelle | ✅ carte de résultat, emplacement conseillé, présélections de quantité |

## 3. Code

- **Monolithe** : un fichier de 3 453 lignes mêlant CSS, HTML, 34 Ko de JSON de démo en littéral et toute la logique ; état global mutable (`db`, `S`, `cur*`).
- **130 gestionnaires en ligne** (119 `onclick`, 11 `oninput`/`onchange`/`onkeydown`) : empêchent toute politique CSP stricte.
- **Duplication** : 3 rendus de ligne d'historique identiques, 4 comparateurs de tri par emplacement, `buildLocCode(l.rack,l.allee,l.etagere,l.case)` recopié 24 fois.
- **Code mort / vestiges** : `checkPending`, `isIOS` partiel, conteneur `dce-view-container` (Dynamsoft), commentaires « BELOW THIS is the rest of the ORIGINAL function ».
- **Aucun test dans le dépôt** (les tests de la PR #1 vivaient hors dépôt).
- **PWA cassée** : le service worker est enregistré depuis une URL `blob:`, refusée par les navigateurs (`Failed to register a ServiceWorker: The URL protocol of the script ('blob:…') is not supported`, vérifié à l'exécution, erreur avalée par un `.catch(console.log)`). Le mode hors-ligne n'a donc jamais fonctionné. Le manifeste est une URI `data:`.
- **Dépendances externes** : `html5-qrcode` et `qrcode-generator` chargés depuis unpkg sans SRI et non mis en cache (scanner inutilisable hors-ligne) ; polices Google Fonts (dépendance réseau + RGPD).

## 4. Sécurité

| # | Constat | Statut |
|---|---------|--------|
| S1 | PIN stockés et comparés **en clair** ; PIN de démo codés en dur et affichés sur l'écran de connexion | ✅ PBKDF2-SHA256 salé, migration automatique des anciens PIN |
| S2 | Aucune limite d'essais, aucun verrouillage d'inactivité | ✅ verrouillage progressif + déconnexion automatique |
| S3 | Aucune CSP ; scripts et handlers en ligne | ✅ CSP `script-src 'self'`, zéro handler en ligne, rendu par gabarit auto-échappant |
| S4 | Libs tierces sans SRI | ✅ libs hébergées dans le dépôt (plus de CDN) |
| S5 | Photos envoyées à l'IA non redimensionnées (limite API 5 Mo/image → échecs fréquents avec un téléphone) ; photos d'articles stockées en base64 pleine taille (quota 5 Mo) | ✅ redimensionnement/compression |
| S6 | Clé API Anthropic en clair dans `localStorage` | ⚠️ inhérent à une app sans serveur ; réduit par la CSP, avertissement explicite, clé supprimée sur 401 ; 💡 proxy serveur |
| S7 | Écritures multi-onglets : dernier écrivain gagnant | ✅ synchronisation par événement `storage` |
| S8 | Pas de rollback si une opération échoue en cours de route | ✅ validation avant mutation + rechargement depuis le stockage en cas d'erreur |

**Limite structurelle (à connaître)** : sans serveur, un PIN de 4 à 8 chiffres reste devinable hors-ligne par quelqu'un qui
aurait accès au `localStorage` de l'appareil. Le hachage supprime l'exposition en clair (et la réutilisation du PIN ailleurs),
le verrouillage protège contre l'essai manuel, mais seule une authentification côté serveur donne une garantie forte.

## 5. Ce qu'`index2.html` apportait (repris)

`index2.html` n'est pas un doublon : c'est la variante Dynamsoft, avec trois apports conservés dans la refonte :
le flux de clé API (clé `mode_anthropic_api_key`, vérification du préfixe `sk-ant-`, effacement sur 401), les gardes anti-`null`,
et le viewport de scan agrandi (75 vh, sticky). La clé déjà enregistrée sous `mode_anthropic_api_key` reste donc valable.

## 6. Propositions non réalisées (décision ou infrastructure requise)

1. **Backend + authentification réelle** (Supabase/Firebase/API maison) : synchronisation multi-appareils temps réel, comptes et PIN côté serveur, journal d'audit infalsifiable. C'est la seule voie pour une sécurité forte.
2. **Proxy serveur pour l'IA** : ne plus exposer de clé API dans le navigateur.
3. **Lots / dates de péremption**, **fournisseurs et bons de commande**, **imprimantes d'étiquettes** (ZPL/Bluetooth), **notifications** d'alerte (nécessite un serveur de push).
4. **Photos dans IndexedDB** si le catalogue dépasse quelques centaines d'articles illustrés.

## Passe 4 — version 3.1

Relecture complète du code (métier, interface, serveur, service worker, styles), exécution de l'application en clair et en
sombre, et **mesures** sur une base réaliste générée pour l'occasion (5 000 pièces, 2 450 emplacements, 1 600 commandes).
✅ corrigé · ⚠️ limite connue.

### Performance (mesurée)

| Calcul (5 000 pièces, 1 600 commandes) | Avant | Après |
|---|---:|---:|
| « Votre journée » d'un atelier (accueil) | 7 040 ms | 97 ms |
| Réassort d'un atelier | 2 770 ms | 22 ms |
| Seuils intelligents | 2 950 ms | 61 ms |
| Prévision de rupture | 2 450 ms | 41 ms |
| Liste complète des articles | 342 ms | 38 ms |
| Plan des emplacements | 120 ms | 10 ms |

Causes : chaque pièce relisait toutes les commandes (quantités en route), le délai mesuré était recalculé pour chaque pièce,
le tri « naturel » recréait un comparateur à chaque comparaison. ✅ index construits une fois par calcul, `Intl.Collator`
partagé, texte de recherche replié mis en cache. Sur un téléphone, l'accueil aurait demandé 20 à 40 s à chaque saisie.
Un test de montée en charge (`tests/unit/scale.test.js`) échoue si ces parcours reviennent.

### Justesse et sécurité des données

| # | Constat | Statut |
|---|---|---|
| P1 | Le nom du cache hors ligne ne changeait qu'avec `APP_VERSION` : la refonte graphique a été livrée à version égale, le cache était réécrit en place et un appareil pouvait servir un mélange d'anciens et de nouveaux fichiers (et le garder si une installation échouait à mi-chemin) | ✅ empreinte du contenu dans la version du cache, vérifiée par les tests |
| P2 | Une réception de commande fournisseur (entrée liée à un document) pouvait être annulée comme une simple entrée : stock et quantités reçues désynchronisés | ✅ refusée par la couche métier (donc aussi par le serveur) |
| P3 | Indicateurs « Entrées / Sorties » : seules les entrées et sorties manuelles comptaient — un atelier, approvisionné par l'entrepôt, affichait « +0 », l'entrepôt ne voyait pas ses expéditions | ✅ livraisons reçues et expéditions comptées, annulations et transferts annulés exclus |
| P4 | Un code UPC-A lu sur 12 chiffres ne retrouvait pas la pièce enregistrée en EAN-13 (« 0 » + UPC-A) : « code inconnu », puis doublon créé | ✅ écritures équivalentes (UPC-A, EAN-13, GTIN-14) reconnues sur tous les écrans de scan |
| P5 | Compteur « Alertes » de la liste des articles ≠ liste filtrée (pièces non suivies à zéro comptées) ; « Stock sain » calculé différemment sur l'accueil et le tableau de bord, où il s'appelait « taux de service » comme un autre indicateur du rapport | ✅ mêmes définitions partout, libellé corrigé |
| P6 | « Votre journée » une fois par jour… en jour UTC (entre minuit et 2 h, encore la veille en France) ; noms de fichiers datés en UTC | ✅ jour local |
| P7 | Pièces manquantes à l'entrepôt évaluées commande par commande (deux commandes de 5 face à un stock de 8 : rien signalé) | ✅ demande cumulée |
| P8 | Serveur : un cookie mal encodé posé par une autre application du domaine faisait échouer toutes les requêtes (erreur 500) | ✅ cookie illisible ignoré |
| P9 | Texte du réassort périmé (« objectif : 2 × le seuil ») depuis les seuils par dépôt | ✅ |

### Ergonomie magasinier

| # | Constat | Statut |
|---|---|---|
| E1 | Douchette en mode clavier : si un champ quantité avait le focus, le code s'y inscrivait (« 3700089690011 » pièces) | ✅ rafale reconnue même dans un champ : valeur restaurée, code traité comme un scan |
| E2 | Une saisie erronée n'était annulable que pendant les 8 s du message | ✅ historique de la session de scan, annulation pendant 15 min (transfert : tant qu'il n'est pas reçu) |
| E3 | Sortie au-delà du stock découverte au moment de valider | ✅ stock rappelé, « Tout (N) », dépassement signalé et validation bloquée |
| E4 | Inventaire guidé sans scan | ✅ comptage au scan (douchette ou caméra), saut vers la pièce scannée |
| E5 | Connexion d'un site de plusieurs dizaines de personnes : longue liste à faire défiler | ✅ filtre au-delà de 8 profils |
| E6 | Commande fournisseur : douchette sans effet, recherche sans résultat muette | ✅ |
| E7 | Export du catalogue incomplet (conditionnement, fournisseur, réf. fournisseur), donc non réimportable | ✅ l'export complet se réimporte |
| E8 | Préparation : « rupture partielle » affichée pour une rupture totale ; bouton « Expédier » grisé sans explication | ✅ |

### Serveur, accessibilité, code

* ✅ Fichiers de l'application compressés (Brotli, sinon gzip) et gardés en mémoire.
* ✅ Sauvegarde complète quotidienne sur le serveur (14 jours), listée et téléchargeable par l'administrateur.
* ✅ Archivage des commandes et transferts terminés depuis plus de 13 mois (la base envoyée aux appareils reste légère).
* ✅ Purge horaire des sessions expirées.
* ✅ Changement d'écran annoncé aux lecteurs d'écran ; nouveaux écrans audités par axe-core (clair et sombre).
* ✅ Six fonctions exportées jamais utilisées supprimées ; deux tests dépendants de l'heure de la démonstration stabilisés.
* ⚠️ Non vérifié sur matériel réel : douchettes Bluetooth (seuil de rafale choisi pour 5 à 80 ms entre caractères),
  imprimantes thermiques, rendu sur iPhone et Android.

## Passe 5 — audit de sécurité (version 3.3)

Périmètre : application (PWA, modes autonome et serveur), serveur de synchronisation, déploiement (Docker, Caddy),
chaîne d'approvisionnement (dépendances, bibliothèques embarquées, CI). Menaces considérées : personne sur Internet sans le
code d'accès ; personne qui connaît le code d'accès (ancien salarié, fuite) ; salarié connecté qui cherche à dépasser son
rôle ou à effacer ses traces ; vol ou copie d'un appareil ; compromission d'un composant voisin (proxy, conteneur).
Chaque correctif a son test, sauf A14 (règle git, contrôlée à la main) et A15 (étape de CI). Les tests de sécurité du
serveur ont été vérifiés **par mutation** (la faille réintroduite, le test échoue) : huit sur quatorze à l'époque, les six
autres lors de la passe 6. Le déploiement durci a été monté pour de vrai (image Docker, Caddy, HTTPS) et vérifié de bout en bout.

### Constats et correctifs

| # | Constat | Gravité | Correctif | Test |
|---|---|---|---|---|
| A1 | Derrière le proxy (`TRUST_PROXY=1`), l'adresse du client était lue à **gauche** de `X-Forwarded-For`, valeur fournie par le client : en la changeant à chaque essai, on contournait la limitation des échecs par adresse — essais illimités du code d'accès | Élevée | valeur posée par le proxy (la plus à droite), idem `X-Forwarded-Proto` / `-Host` | `security.test.js` (proxy) ; vérifié derrière un vrai Caddy |
| A2 | `ORG_CODE` de 4 caractères accepté (simple avertissement) : avec A1, devinable | Élevée | refus de démarrer sous 8 caractères (hors démonstration) | `security.test.js` (createApp et lancement réel de `server/index.js`) |
| A3 | Un appareil pouvait envoyer des traces de connexion (`recordAuth`) en boucle ; au-delà de 100 000 entrées, le journal d'audit était **tronqué** : un salarié pouvait noyer puis faire disparaître la trace de ses actions | Moyenne | traces émises par le serveur seul ; excédent de l'audit **archivé** (`archive-audit.jsonl`), jamais effacé | `security.test.js` (opérations réservées, archive) |
| A4 | Changement de son PIN en mode serveur : le PIN actuel n'était vérifié que par l'appareil (une session laissée ouverte suffisait à s'approprier le compte), l'empreinte calculée par l'appareil était acceptée même affaiblie (10 000 itérations), la politique de PIN n'était pas appliquée par le serveur | Moyenne | `POST /api/pin` : PIN actuel vérifié par le serveur (verrouillage et limite par adresse communs avec la connexion), politique appliquée, empreinte calculée par le serveur, autres sessions du compte fermées ; `changeOwnPin` refusé depuis un appareil ; toute nouvelle empreinte doit être au coût courant (`isStrongPinRecord`) | `security.test.js` (2 tests), `ops.test.js`, `auth.test.js`, `sync.spec.js` |
| A5 | La connexion renvoyait l'**empreinte du PIN** du serveur ; l'appareil la gardait 30 jours, même après déconnexion : une tablette partagée accumulait les empreintes de tous ceux qui s'y étaient connectés, devinables hors ligne en quelques minutes | Moyenne | plus aucune empreinte ne quitte le serveur : l'appareil fabrique son propre vérificateur à partir du PIN saisi, valable 12 h, **effacé du stockage** à expiration et à la déconnexion volontaire | `api.test.js`, `security.test.js`, `sync.spec.js` |
| A6 | Journal d'audit (heures de connexion de chacun, modifications de comptes) répliqué sur les appareils de **tous** les rôles | Moyenne | transmis aux seuls rôles autorisés (`audit.view`) : instantané, rattrapage, temps réel, réponse aux envois | `security.test.js` |
| A7 | Ressources non bornées : flux temps réel par session, calculs PBKDF2 simultanés (processeur), opérations par minute (chaque opération est écrite et synchronisée sur disque), sessions par compte (mémoire, `sessions.json`) | Moyenne | 6 flux par session et 2 000 au total ; 8 calculs PBKDF2 simultanés (au-delà : 503, sans compter d'échec) ; 1 200 opérations par minute et par compte (l'appareil réessaie seul) ; 20 sessions par compte (la plus ancienne fermée) | `security.test.js` (4 tests) |
| A8 | Verrouillage d'un compte après des PIN erronés invisible des administrateurs | Faible | entrée d'audit au 5ᵉ échec puis tous les 10, journal du serveur avec l'adresse | `security.test.js`, `ops.test.js` |
| A9 | PIN d'administrateur de 4 chiffres possible (accès à tout : comptes, sauvegardes avec empreintes, tous les dépôts) | Faible | 6 chiffres au moins pour tout PIN d'administrateur créé, changé ou promu (interface, métier, serveur, installation) ; un PIN existant plus court reste valable jusqu'à son changement | `auth.test.js`, `ops.test.js`, `security.test.js`, `admin.spec.js` |
| A10 | `BOOTSTRAP_ADMIN_PIN` (en clair) laissé dans `.env` après l'installation sans que rien ne le signale | Faible | avertissement à chaque démarrage, consigne dans `.env.example` et le guide | `security.test.js` (lancement réel) |
| A11 | Caddy recevait tout `.env` (clé Anthropic, code d'accès, PIN initial) alors qu'il n'a besoin que du domaine | Faible | `DOMAIN` seul | `deploy.test.js` ; vérifié dans le conteneur |
| A12 | Conteneur de l'application avec les capacités noyau par défaut et un système de fichiers inscriptible | Faible | lecture seule (hors volume `/data`), `cap_drop: ALL`, `no-new-privileges` (Caddy aussi) | `deploy.test.js` ; vérifié (écriture refusée hors `/data`, santé OK) |
| A13 | En-têtes `Server: Caddy` et `Via: 1.1 Caddy` | Info | retirés | `deploy.test.js` ; vérifié |
| A14 | `.env.local`, `.env.production`… pas ignorés par git | Info | `.env.*` ignoré (sauf `.env.example`), dans l'image aussi | — |
| A15 | Aucune alerte sur les vulnérabilités connues des dépendances | Info | `npm audit` (dépendances de production du serveur, niveau élevé) en CI | CI |
| A16 | Bibliothèques embarquées (lecteur de codes, QR, police) : les empreintes SHA-256 étaient publiées mais **jamais vérifiées**, contrairement à ce qu'annonçait `scripts/vendor.js` — un fichier minifié de 375 Ko modifié en douce serait passé inaperçu | Faible | test : empreintes, tailles, et identité octet pour octet avec les paquets npm installés (intégrité garantie par `package-lock.json`) | `vendor.test.js` (vérifié par mutation) |

### Contrôlé, sans constat

* **Injection (XSS)** : gabarits auto-échappants, `esc()` couvre `` & < > " ' ` ``, `raw()` réservé aux constructeurs
  validés (QR, EAN), règles statiques (attributs entre guillemets, aucun style ou gestionnaire en ligne) ; CSP
  `script-src 'self'` sans `unsafe-inline` ni `eval`, identique en `<meta>` et en en-tête serveur.
* **Fichiers entrants** : CSV (cellules neutralisées contre l'injection de formules à l'export), sauvegardes (identifiants,
  bornes, clés `__proto__` refusées), images (JPEG/PNG/WebP en `data:` seulement, taille bornée), réponses de l'IA nettoyées.
* **Serveur** : sessions (256 bits, empreinte seule sur disque, révocation), CSRF (JSON + `Origin` + `Sec-Fetch-Site`),
  droits vérifiés par le métier avec l'identité de la session pour chaque opération, fichiers servis sur liste blanche
  (aucun fichier caché, traversée de chemins testée), nom des sauvegardes contrôlé, relais IA (modèle fixe, quota par
  compte, type et taille d'image contrôlés), en-têtes de sécurité, délais de requête.
* **Service worker** : l'API n'est jamais mise en cache ; activation d'une nouvelle version seulement à la demande.
* **Chaîne d'approvisionnement** : `npm audit` sans vulnérabilité (application et serveur) ; aucune ressource tierce
  chargée par l'application (bibliothèques et police servies depuis le dépôt) ; CI en lecture seule (`contents: read`), déclenchée par
  `pull_request` (jamais `pull_request_target`), sans secret ; image Docker : utilisateur `node`, dépendances de production
  seules, fichiers copiés un par un (ni `.env`, ni `.git`, ni tests).

### Risques résiduels assumés

* **Vérificateur hors ligne** : pour travailler sans réseau, l'appareil garde de quoi vérifier le PIN des comptes connectés
  depuis moins de 12 h. Qui copie le stockage d'un appareil déverrouillé le devine hors ligne : quelques minutes pour
  4 chiffres sur un ordinateur portable, quelques heures (minutes sur carte graphique) pour 6. Atténué par la durée courte,
  l'effacement à la déconnexion et le PIN de 6 chiffres des administrateurs. Seul remède complet : renoncer à la connexion
  hors ligne, ou des secrets plus longs (mot de passe) — un choix d'usage.
* **Essais en ligne avec le code d'accès** : le verrouillage limite chaque compte à une centaine d'essais par jour ; un
  attaquant qui connaît le code d'accès et dispose de nombreuses adresses IP peut espérer trouver le PIN de 4 chiffres d'un
  compte opérateur parmi une centaine en un jour environ (un administrateur, à 6 chiffres : plus de dix ans). Parades :
  changer `ORG_CODE` à chaque départ, surveiller les « Compte verrouillé » du journal d'audit ; des PIN de 6 chiffres pour
  tous si le code a pu fuiter. Revers du verrouillage : quelqu'un qui connaît le code peut bloquer un compte 15 minutes.
* **Mode autonome** (GitHub Pages) : toute la base, y compris les empreintes de PIN de tous les comptes et la clé
  Anthropic éventuelle, est dans le navigateur. De plus, **tous les sites GitHub Pages d'un même compte partagent la même
  origine** (`<compte>.github.io`) : un autre projet publié sous ce compte pourrait lire ce stockage. Pour de vraies
  données : le mode serveur, ou au minimum un domaine dédié à l'application.
* **Démonstration** : `DEMO=1` affiche les comptes et leurs PIN à la connexion (signalé au démarrage) ; jamais avec de
  vraies données sur un serveur joignable d'Internet.
* **Données partagées** : chaque compte reçoit le stock de tous les dépôts et l'historique des mouvements (transferts,
  stock central) — choix fonctionnel ; seul le journal d'audit est réservé.
* **Versions suivies** : images `node:22-alpine` et `caddy:2`, actions de CI `@v4`, référencées par version majeure (non
  figées par empreinte) pour recevoir les correctifs ; reconstruire l'image régulièrement. Impact limité pour la CI (lecture
  seule, aucun secret).
* **Disponibilité** : un serveur unique ; s'il tombe, les sites continuent hors ligne et se resynchronisent ensuite.

## Passe 6 — version 4.0

Refonte de l'application entière : nouveau modèle de données (réparations, fiches de montage, équivalences, comptages),
tous les écrans refaits, moteur d'affichage et stockage réécrits. Chaque défaut ci-dessous a été cherché dans le code de la
version 3.3 et y était bien ; V1, V9 et V13 à V17 ont en plus été reproduits en faisant tourner cette version.

### Défauts de la version 3.3 corrigés

| # | Constat | Conséquence | Correctif |
|---|---|---|---|
| V1 | Mode serveur : à la fin d'un inventaire guidé, le PIN du responsable était comparé à une empreinte que les appareils ne reçoivent plus depuis la passe 5 (A5) | Aucun inventaire ne pouvait être validé : le bon PIN était refusé (« PIN incorrect. ») | son propre PIN est vérifié par l'appareil, celui d'un autre responsable par le serveur (`POST /api/inventory`, mêmes verrous que la connexion) |
| V2 | Validation d'un inventaire : le stock compté remplaçait le stock du moment | Une sortie enregistrée entre le comptage et la validation était effacée | l'écart constaté s'ajoute au stock du moment |
| V3 | Envoi de la file hors ligne découpé par nombre d'opérations, jamais par poids | Une longue série de photos prises sans réseau dépassait la limite du serveur : refusée à chaque essai, elle bloquait tout ce qui suivait | envoi découpé selon son poids |
| V4 | Une commande fournisseur sans son fournisseur était écartée au chargement | Supprimer un fournisseur faisait disparaître ses commandes terminées, donc une partie de l'historique d'achats | la commande est gardée avec le nom du fournisseur |
| V5 | Seul l'entrepôt central pouvait passer une commande fournisseur | Une entreprise sans entrepôt central ne pouvait rien commander | un atelier sans entrepôt achète directement |
| V6 | « Créer la commande » ne regardait pas les brouillons ouverts | Deux brouillons pour les mêmes pièces | le brouillon du fournisseur est complété |
| V7 | Une commande envoyée au fournisseur ne pouvait plus être reprise | Une erreur de quantité obligeait à solder et à recommencer | reprise sous le même numéro tant que rien n'est reçu |
| V8 | Import : une ligne qui citait un fournisseur inconnu était écartée | Catalogue importé incomplet | fournisseurs créés avec l'accord de la personne |
| V9 | « Mettre à jour » ne rechargeait pas une page ouverte à la toute première visite | Le bouton semblait sans effet ; l'ancienne page restait affichée | la page se recharge |
| V10 | L'inactivité n'était contrôlée que par une minuterie, suspendue quand l'appareil dort | Un appui assez rapide au réveil évitait le verrouillage | contrôle au premier appui |
| V11 | « Oublier cet appareil » laissait le brouillon d'inventaire, les préférences et la clé d'analyse | Traces d'une personne sur un appareil rendu | tout est effacé |
| V12 | Un fichier lâché sur l'application la remplaçait ; au clavier, rien ne montrait qu'un bouton de fichier était actif | Saisie en cours perdue ; écran inutilisable au clavier | fichier accepté là où il convient, ignoré ailleurs ; anneau de focus |
| V13 | Les messages s'affichaient derrière l'écran de connexion | Sauvegarde restaurée ou refusée, démonstration chargée : rien ne le disait | messages au-dessus de tout, en haut de cet écran ; effacés à la fin de la session |
| V14 | Fermer une fiche, ou changer d'onglet, effaçait sans rien dire ce qu'on venait d'y écrire | Prix, photo ou nouvelle pièce à ressaisir | « Saisie non enregistrée · Reprendre » ; d'un onglet à l'autre, la saisie reste |
| V15 | Un seul brouillon d'inventaire par appareil | Sur une tablette partagée, commencer un inventaire effaçait celui d'une autre personne | un brouillon par personne |
| V16 | La connexion menait toujours à l'accueil | Les raccourcis de l'icône (« Sortie de stock »…) et les liens restaient sans effet ; après un verrouillage, il fallait retrouver son écran | l'écran demandé s'ouvre ; la même personne retrouve le sien pendant deux heures, avec la fiche qu'elle remplissait si la session n'a été que verrouillée |
| V17 | Filtres, sélections et brouillons d'écran restaient en place pour la personne suivante | Un catalogue encore filtré paraissait incomplet | chaque écran repart de zéro pour une autre personne |

### Fluidité mesurée

3 000 pièces, téléphone simulé avec un processeur ralenti quatre fois, les deux versions mesurées à la suite sur la même
machine. Durée entre l'appui et l'image suivante :

| | 3.3 | 4.0 |
|---|---:|---:|
| Enregistrer une sortie (calcul et écriture) | 360 à 610 ms | 4 à 7 ms |
| … puis l'accueil à jour | 820 ms | 240 ms |
| … puis la liste des articles à jour | 750 ms | 170 ms |
| … puis le journal à jour | 520 ms | 75 ms |
| Ouvrir l'accueil | 330 ms | 70 ms |
| Ouvrir la liste des articles | 410 ms | 140 ms |
| Ouvrir les seuils intelligents | 6 300 ms | 160 ms |
| Ouvrir le plan des emplacements | 400 ms | 200 ms |
| Ouvrir le tableau de bord | 230 ms | 105 ms |

Causes : chaque saisie réécrivait toute la base (✅ instantané et journal des différences) ; chaque changement reconstruisait
l'écran (✅ seules les différences sont appliquées, le curseur et le défilement restent) ; les mêmes calculs étaient refaits
par l'accueil, le menu et les écrans (✅ partagés tant que rien ne change).

En mode serveur, l'écran se figeait en plus 160 à 280 ms, une à deux secondes après **chaque mouvement d'un collègue** :
l'appareil recopiait toute sa base locale. ✅ Il n'écrit plus que l'événement reçu ; aucun figement de plus de 50 ms ne reste
sur le même essai.

### Nouvelles surfaces, et comment elles sont bornées

* **Reconnaissance par photo** : partent la photo et, pour chaque pièce, sa désignation, sa famille et sa référence — ni
  stock, ni prix, ni fournisseur, ni nom de personne. En mode serveur, l'appareil n'envoie que la photo : le catalogue
  comparé est celui du serveur, il ne peut pas être remplacé. La réponse est traitée comme une donnée non fiable : seuls
  comptent les numéros de la liste envoyée, les textes sont nettoyés et bornés. Quota quotidien par compte, commun aux deux
  analyses, désormais ouvertes aux opérateurs pour la reconnaissance.
* **Face ID, empreinte, Windows Hello** (WebAuthn) : défi aléatoire à usage unique, adresse du site et signature vérifiés
  par le serveur, reconnaissance de la personne exigée (un simple contact ne suffit pas). Le serveur ne garde que la clé
  publique. Une clé est liée au PIN qui l'a autorisée : PIN changé ou réinitialisé, compte supprimé, elle ne vaut plus rien.
  Dix appareils par compte, 90 jours sans servir.
* **Inventaire validé par un autre** : son PIN est vérifié par le serveur et n'attend jamais dans une file ; le nom du
  validateur envoyé par un appareil est ignoré, y compris par la voie ordinaire des opérations.
* **Import Excel** : lecteur écrit pour l'application, sans dépendance ni accès réseau ; tailles bornées, formules et macros
  jamais exécutées, aperçu avant toute écriture.

### Passage de la version 3.3 à la version 4.0

Essayé en faisant tourner les deux versions : un serveur mis à jour sur son propre dossier de données, pendant qu'un
téléphone restait en 3.3 avec des saisies faites hors ligne. Le serveur les accepte, le téléphone continue de travailler,
reçoit les mouvements des autres, puis se met à jour et retrouve exactement l'état du serveur. Même essai pour un appareil
autonome, avec un inventaire commencé en 3.3 et repris en 4.0. Tant qu'il est en 3.3, un appareil ne voit ni réparations, ni
fiches de montage, ni comptages.

L'essai du chemin inverse a révélé un danger : un serveur 3.3 relancé sur une base convertie démarrait sans rien dire et
effaçait toutes les réparations et fiches de montage. ✅ Le serveur garde une copie de la base d'origine (`before-v7/`), et
l'instantané porte la version de la base : une version antérieure refuse de démarrer, sans rien toucher. ✅ De même, la
version 4.0 refusera une base faite par une version plus récente. Retour en arrière essayé en entier, dans l'ordre du guide.

### Vérifications

* Tests contrôlés en remettant le défaut : les 14 tests de sécurité de la passe 5, la recherche, la reconnaissance par photo,
  Face ID, les fichiers glissés ou collés, l'ordre des quantités saisies au scan, la mise à jour à la première visite, la
  copie locale du mode serveur, la conversion et le refus d'une base d'une autre version, la reprise d'une saisie et de
  l'écran quitté.
* Suite de navigateur rejouée à huit dates : les sept jours de la semaine, à l'aube, en soirée, juste après minuit, la nuit
  du 1er janvier, en heure d'été, trois jours avant un 29 février. Ce qui échouait venait des tests ou de la démonstration,
  incomplète certains jours ; corrigé, puis rejoué aux dates concernées.
* Chaque message affiché pendant les tests de navigateur est contrôlé : visible, au-dessus de tout le reste.
* Mise en page contrôlée sur tous les écrans, de 320 à 1 920 px, pour un atelier et pour un entrepôt ; accessibilité
  axe-core en clair et en sombre.
* ⚠️ Non vérifié sur matériel réel : Face ID et empreinte (authentificateur virtuel de Chromium), Safari sur iPhone, douchettes,
  imprimantes thermiques. ⚠️ La reconnaissance par photo a été testée avec une API simulée : la qualité des réponses sur de
  vraies pièces reste à juger à l'usage.

### Risques résiduels propres à la version 4.0

* **Face ID et empreinte** : le téléphone reconnaît toute personne enregistrée dans ses réglages, sans dire laquelle. Sur un
  appareil partagé, qui peut le déverrouiller peut ouvrir le compte. Parades : un seul compte par appareil, avertissement
  avec le nombre de personnes qui s'en servent, PIN toujours demandé pour valider un inventaire.
* **Photo** : le catalogue (désignations, familles, références) est transmis à un tiers, l'API Claude, quand on s'en sert.
  Sans clé configurée, la fonction n'existe pas et rien ne part.
* **Retour en arrière** : revenir à la version 3.3 fait perdre ce qui a été saisi depuis la mise à jour
  ([guide de déploiement §7](DEPLOIEMENT.md#passer-de-la-33-à-la-40)). En mode autonome, la 3.3 ouvre la base convertie mais en
  retire les réparations, fiches de montage et comptages : exporter une sauvegarde avant.

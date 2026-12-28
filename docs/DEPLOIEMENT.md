# Déployer MODE Stock pour plusieurs sites (mode serveur)

Ce guide met en service le **serveur de synchronisation** : une seule base pour tous les sites, avec ou sans entrepôt
central, mise à jour en temps réel sur chaque téléphone, avec saisie possible hors ligne. Prévu pour une centaine
d'utilisateurs répartis sur une dizaine de sites physiquement séparés.

> **Déjà en service avec la version 3.3 ?** Le passage à la version 4.0 est décrit au [§7](#passer-de-la-33-à-la-40).

> Sans serveur, l'application fonctionne aussi en **mode autonome** (GitHub Pages, données sur chaque appareil, aucune
> synchronisation). Le mode serveur est indispensable dès que plusieurs sites partagent le même stock.

## 1. Ce qu'il faut

| Besoin | Recommandation |
|---|---|
| Serveur | Un petit serveur Linux (VPS) : 2 vCPU, 2 à 4 Go de RAM, 20 Go de disque. Exemples : OVHcloud, Scaleway, Hetzner, ou une machine interne joignable des sites. |
| Logiciels | Docker et Docker Compose. Rien d'autre (aucune base de données externe). |
| Nom de domaine | Un sous-domaine, ex. `stock.votre-entreprise.fr`, pointé (enregistrement DNS A/AAAA) vers le serveur. |
| HTTPS | **Obligatoire** : caméra, installation sur l'écran d'accueil et hors-ligne ne fonctionnent qu'en HTTPS. Fourni automatiquement par Caddy (inclus). |
| Ports ouverts | 80 et 443 (entrants). |
| Clé API Anthropic | Facultative, pour la photo : reconnaître une pièce sans étiquette, lister les pièces d'un produit. Elle reste sur le serveur. |

## 2. Installation

```bash
git clone https://github.com/<compte>/spare-part.git && cd spare-part
cp .env.example .env
nano .env        # DOMAIN, ORG_CODE, BOOTSTRAP_ADMIN_NAME / BOOTSTRAP_ADMIN_PIN, (ANTHROPIC_API_KEY)
docker compose up -d --build
docker compose logs -f mode-stock    # « serveur prêt » ; Ctrl+C pour quitter les journaux
```

Ouvrez `https://<DOMAIN>` : l'écran demande le **code d'accès** (`ORG_CODE`, 8 caractères minimum), puis connectez-vous
avec l'administrateur initial (PIN de 6 à 8 chiffres). Les variables `BOOTSTRAP_*` ne servent qu'à la première installation :
**retirez ensuite `BOOTSTRAP_ADMIN_PIN` de `.env`** (un PIN en clair n'a rien à faire sur le disque ; le serveur le signale
à chaque démarrage tant qu'il est présent).

Pour essayer avant de saisir de vraies données : `DEMO=1` dans `.env` (entrepôt, 3 ateliers, 7 comptes, 16 semaines
d'activité simulée ; les PIN d'essai sont affichés à la connexion). Ensuite, *Administration → Données → Passer en
production* efface la démo **sur le serveur** et repart d'un entrepôt central vide avec votre administrateur ; retirez `DEMO=1`.

## 3. Mise en route des sites

1. **Dépôts** (Administration → Dépôts) : l'entrepôt central existe ; créez un dépôt de type *Atelier* par site. Pas
   d'entrepôt central chez vous ? Passez ce premier dépôt en *Atelier* : chaque atelier commande alors lui-même à ses
   fournisseurs.
2. **Comptes** (Administration → Comptes) : un compte par personne, avec son rôle et son dépôt, et un PIN de 4 à 8 chiffres
   (6 au moins pour un administrateur, qui a accès à tout).
   Opérateur : entrées et sorties, réparations, comptage du jour, commandes et réceptions, préparation (à l'entrepôt),
   reconnaissance d'une pièce par photo. Responsable : en plus, catalogue, import et export, corrections de stock,
   inventaire, seuils, fiches de montage, fournisseurs, rapports. Administrateur : tout, tous les dépôts.
3. **Emplacements** (Administration → Emplacements → *Créer une série*) : un rack entier, allées et étagères comprises, en une
   fois ; puis ses étiquettes. **Catalogue** (Administration → Importer) : fichier Excel ou CSV, colonnes reconnues à leur titre,
   quantités et emplacements repris si le fichier les contient, rien d'écrit avant l'accord.
4. **Seuils** : *Menu → Seuils intelligents* propose des seuils par dépôt à partir de la consommation (après quelques semaines).
5. **Communiquer** l'adresse et le code d'accès aux équipes.

### Installer sur les téléphones

* **iPhone (Safari)** : ouvrir l'adresse → bouton Partager → *Sur l'écran d'accueil*.
* **Android (Chrome)** : ouvrir l'adresse → menu ⋮ → *Installer l'application* (ou bandeau proposé).
* Premier lancement : code d'accès (une seule fois par appareil), puis dépôt → nom → PIN.
* Un appareil partagé (tablette d'atelier) convient : chacun se connecte avec son PIN ; le verrouillage après inactivité
  se règle dans Administration → Réglages.
* **Ouvrir sans PIN** (Face ID, empreinte, Windows Hello) : *Menu → Ouvrir avec …*, contre son PIN ; l'accueil le propose
  aussi, une fois, sur un appareil dont une seule personne se sert. À réserver aux **appareils personnels** : le téléphone
  reconnaît toute personne enregistrée dans ses réglages (et son code de déverrouillage), sans dire laquelle. Il faut une
  adresse en HTTPS avec un nom de domaine : une adresse IP ne convient pas.

## 4. Fonctionnement à connaître

* **Temps réel** : une saisie validée sur un appareil apparaît sur les autres en une à deux secondes (flux Server-Sent Events).
* **Hors ligne** : sans réseau, l'appareil travaille sur sa copie locale ; les saisies sont conservées (même si l'application
  est fermée) et partent automatiquement au retour du réseau. Le bouton nuage en haut de l'écran indique l'état et le nombre
  de saisies en attente ; un appui ouvre le détail.
* **Le serveur fait foi** : chaque saisie est réexécutée par le serveur avec les mêmes règles. Si l'état a changé entre-temps
  (ex. deux sites hors ligne sortent la même dernière pièce), la seconde saisie est **refusée et signalée** à son auteur avec
  le motif, et le stock affiché est corrigé. Rien n'est fusionné en silence.
* **Connexion hors ligne** : possible pour un compte qui s'est connecté en ligne sur cet appareil depuis moins de 12 heures
  et ne s'est pas déconnecté depuis (un verrouillage pour inactivité ne compte pas). La toute première connexion d'un
  appareil exige le réseau.
* **Inventaire** : le responsable connecté le valide avec son propre PIN, même hors ligne. Si un autre responsable valide,
  son PIN est vérifié par le serveur : réseau obligatoire. Le comptage reste sur l'appareil jusqu'à la validation.
* **Changer son PIN** (Menu → Changer mon PIN) : réseau obligatoire ; le serveur vérifie le PIN actuel et ferme les sessions
  du compte ouvertes sur les autres appareils. Face ID ou l'empreinte reste actif sur l'appareil qui fait le changement,
  et tombe sur tous les autres.
* **Téléphone perdu ou volé** : réinitialisez le PIN de la personne (Administration → Comptes). Ses sessions se ferment et
  Face ID ou l'empreinte ne vaut plus rien, sur tous ses appareils.
* **Sessions** : 12 h sans activité (réglable, `SESSION_HOURS`). Un compte supprimé, ou dont le PIN est changé par un
  administrateur, est déconnecté de tous ses appareils. Les sessions expirées (appareils perdus) sont purgées chaque heure.
* **Archivage** : les commandes, transferts et réparations terminés depuis plus de 400 jours (`ARCHIVE_DAYS`, 0 = jamais)
  quittent la base envoyée aux appareils et rejoignent les fichiers `archive-….jsonl` du serveur (§6).
  Les rapports, seuils et délais mesurés n'utilisent que des données plus récentes.
* **Poids** : l'application est servie compressée (Brotli ou gzip) par le serveur lui-même ; rien à configurer dans Caddy.
* **Changer le code d'accès** (fuite, départ) : modifier `ORG_CODE` puis `docker compose up -d`. Chaque appareil devra
  ressaisir le nouveau code à sa prochaine connexion.

## 5. Impression des étiquettes

Le profil d'imprimante est réglé **par appareil** (*Menu → Imprimante*) :

* **Imprimante de bureau** : planches A4 (3×8, 3×7, 2×7) avec saut des étiquettes déjà utilisées, ou A4 simple.
* **Imprimante thermique (Intermec / Honeywell…)**, rouleaux 50×25, 60×40, 100×50 mm :
  * *impression système* : l'imprimante est installée sur le téléphone, la tablette ou le PC (pilote ou application du
    fabricant, AirPrint, Mopria) — c'est le chemin recommandé ;
  * *fichier ZPL* (203, 300 ou 406 dpi) : à transmettre à l'imprimante par l'outil du fabricant, un partage réseau ou l'USB.
    Les Intermec/Honeywell récentes acceptent le ZPL via leur **émulation ZPL** (ZSim selon les modèles), à activer dans
    l'imprimante. **À valider sur vos modèles** : l'impression thermique n'a pas pu être testée sur du matériel réel.

## 6. Sauvegardes

Les données sont dans le volume Docker `mode-data` :

| Fichier | Contenu |
|---|---|
| `snapshot.json` | instantané de la base |
| `events.jsonl` | journal des opérations depuis l'instantané, écrit et synchronisé sur disque avant chaque réponse |
| `sessions.json` | sessions ouvertes (empreintes des jetons) |
| `keys.json` | clés publiques des appareils qui s'ouvrent sans PIN ; perdu, chacun réactive Face ID ou son empreinte |
| `backups/` | sauvegardes quotidiennes |
| `before-v7/` | base d'origine, copiée au passage à la version 4.0 (§7) ; à supprimer quand vous n'envisagez plus de revenir en arrière |
| `archive-history.jsonl` | historique au-delà de 200 000 mouvements |
| `archive-audit.jsonl` | journal d'audit au-delà de 100 000 entrées : rien n'est jamais effacé |
| `archive-orders.jsonl`, `archive-transfers.jsonl`, `archive-jobs.jsonl` | commandes, transferts et réparations terminés, archivés |

* **Sauvegardes automatiques** : chaque jour (et au démarrage s'il manque celle du jour), une sauvegarde complète est
  écrite dans `backups/mode-stock-AAAA-MM-JJ.json` ; les 14 derniers jours sont conservés (`BACKUP_KEEP`, 0 = désactivées).
  Elles sont listées et téléchargeables dans Administration → Données : pour revenir à un jour donné (erreur de saisie en
  masse, mauvaise restauration…), téléchargez-le puis *Restaurer une sauvegarde sur le serveur*. Elles restent sur le
  serveur : elles ne remplacent pas une copie **hors** du serveur.
* **Sauvegarde applicative hors du serveur** (recommandée, hebdomadaire au moins) : Administration → Données →
  *Télécharger la sauvegarde du serveur*. Le fichier contient les empreintes de PIN : à conserver comme un secret.
* **Sauvegarde du volume** (ex. tâche cron nocturne) :
  ```bash
  docker run --rm -v spare-part_mode-data:/data -v "$PWD/backups":/b alpine \
    tar czf "/b/mode-$(date +%F).tgz" -C /data .
  ```
  (Le nom exact du volume est donné par `docker volume ls`.) Une copie prise pendant le fonctionnement est cohérente au
  redémarrage : une dernière ligne de journal incomplète est ignorée.
* **Restaurer** : Administration → Données → *Restaurer une sauvegarde sur le serveur*. Tous les appareils rechargent les
  données ; les autres sessions sont fermées.

## 7. Mises à jour

```bash
git pull
docker compose up -d --build
```

Arrêt propre (journal et instantané écrits), redémarrage en quelques secondes ; les appareils se reconnectent seuls et
envoient ce qu'ils ont saisi entre-temps. Ils proposent ensuite « Mettre à jour » (nouvelle version de l'application) sans
jamais l'imposer en pleine saisie.

### Passer de la 3.3 à la 4.0

Les deux commandes ci-dessus suffisent ; `.env` ne change pas. Au premier démarrage, le serveur copie la base d'origine
dans `before-v7/`, la convertit et l'écrit dans les journaux (« base convertie pour cette version »).

* **Les téléphones restés en 3.3 continuent de travailler** et envoient ce qu'ils ont saisi hors ligne : rien n'oblige à les
  mettre tous à jour le même jour. Tant qu'ils ne le sont pas, ils ne montrent ni réparations, ni fiches de montage, ni
  comptages.
* **Nouveau pour les équipes** : l'accueil propose chaque jour huit pièces à compter par dépôt (*Administration → Réglages →
  Comptage du jour*, « Aucune » pour s'en passer).
* **Photo** : les opérateurs peuvent maintenant s'en servir pour reconnaître une pièce. Le quota (`AI_DAILY_LIMIT`, 40 par
  jour et par compte) vaut pour chacun d'eux.

**Revenir à la 3.3.** Une base convertie n'est plus lisible par la 3.3, qui refuse de démarrer (« snapshot.json illisible »)
sans rien abîmer. Remettez d'abord la base d'origine ; **tout ce qui a été saisi depuis la mise à jour est perdu** :

```bash
docker compose down
docker run --rm -v spare-part_mode-data:/data alpine sh -c 'cp /data/before-v7/* /data/'
git checkout ff3903c                  # version 3.3 ; plus tard : git checkout main
docker compose up -d --build
```

(Nom du volume : `docker volume ls`.) Les sauvegardes faites par la 4.0 ne se restaurent pas dans la 3.3 ; l'inverse est
possible.

## 8. Sécurité

* HTTPS obligatoire (Caddy), en-têtes stricts (CSP, `frame-ancestors 'none'`, HSTS, `nosniff`, pas de référent), aucune
  signature logicielle (`Server`, `Via`) dans les réponses.
* Le code d'accès (8 caractères minimum) protège l'annuaire (liste des comptes) et la connexion ; sans lui, rien n'est exposé.
* PIN vérifiés par le serveur (PBKDF2), verrouillage progressif par compte (30 s → 15 min, journalisé avec l'adresse) et
  limitation des échecs par adresse IP — l'adresse est celle vue par Caddy : un en-tête `X-Forwarded-For` fabriqué par le
  client ne permet pas de contourner la limite.
* Session : jeton aléatoire de 256 bits dans un cookie `HttpOnly`, `SameSite=Strict`, `Secure` ; le serveur n'en garde que l'empreinte.
* Face ID, empreinte (WebAuthn) : l'appareil garde sa clé privée et ne signe que s'il a reconnu quelqu'un ; le serveur n'a
  que la clé publique et vérifie, à chaque connexion, un défi aléatoire à usage unique (5 minutes), le site et la
  signature. Activer demande le PIN ; une clé tombe avec le PIN qui l'a autorisée, ou après 90 jours sans servir
  (10 appareils par compte au plus). La validation d'un inventaire demande toujours le PIN.
* Écritures : JSON et même origine exigés (protection CSRF) ; chaque opération est contrôlée par les règles métier avec
  l'identité de la session (jamais celle annoncée par l'appareil). Les traces de connexion et le changement de PIN ne
  peuvent venir que du serveur.
* **Aucune empreinte de PIN ne quitte le serveur.** Pour la connexion hors ligne, l'appareil fabrique son propre
  vérificateur à partir du PIN saisi ; il expire après 12 heures et s'efface à la déconnexion.
* Journal d'audit (connexions, comptes, réglages) transmis aux seuls rôles autorisés à le consulter (responsables,
  administrateurs) ; au-delà de 100 000 entrées, il est archivé sur le serveur, jamais tronqué.
* Ressources bornées : corps de requête, opérations par envoi et par minute (1 200 par compte, l'appareil réessaie seul),
  flux temps réel par session et au total, sessions par compte (20), calculs PBKDF2 simultanés (au-delà : « serveur
  occupé »).
* Conteneurs : l'application tourne sans privilège (utilisateur `node`, système de fichiers en lecture seule hors du volume
  de données, aucune capacité noyau, `no-new-privileges`) ; Caddy ne reçoit que `DOMAIN` (ni clé API, ni code d'accès).
* Clé Anthropic uniquement sur le serveur ; quota quotidien par compte (`AI_DAILY_LIMIT`), commun aux deux usages. Pour
  reconnaître une pièce partent la photo et la désignation, la famille et la référence des pièces : ni stock, ni prix, ni
  fournisseur, ni nom de personne.

**Limites assumées** (détail dans [AUDIT.md](AUDIT.md), passes 5 et 6) :

* un serveur unique (pas de haute disponibilité : s'il tombe, les sites continuent hors ligne et se resynchronisent ensuite) ;
* un PIN reste court : le code d'accès, le verrouillage et les sessions compensent en ligne ; mais le vérificateur hors ligne
  d'un appareil (comptes connectés depuis moins de 12 h) se devine hors ligne par qui copie le stockage de l'appareil
  déverrouillé (quelques minutes pour 4 chiffres sur un ordinateur portable) — d'où la durée courte, l'effacement à la
  déconnexion et le PIN de 6 chiffres des administrateurs ;
* qui connaît le code d'accès peut tenter des PIN depuis de nombreuses adresses : le verrouillage limite chaque compte à une
  centaine d'essais par jour, ce qui laisse une chance réelle sur des PIN de 4 chiffres et de nombreux comptes — **changez
  `ORG_CODE` à chaque départ** et surveillez les « Compte verrouillé » du journal d'audit ;
* `DEMO=1` affiche les comptes et leurs PIN à la connexion : jamais sur un serveur joignable d'Internet avec de vraies données ;
* images Docker suivies par version majeure (`node:22-alpine`, `caddy:2`) pour recevoir les correctifs à chaque
  `docker compose up -d --build` : reconstruire régulièrement (mensuellement au moins).

## 9. Dépannage

| Symptôme | Piste |
|---|---|
| « Serveur injoignable » au premier lancement | DNS, ports 80/443, `docker compose ps`, `docker compose logs caddy`. |
| « Ouvrir avec Face ID » absent du menu | L'adresse doit être en HTTPS avec un nom de domaine, et l'appareil avoir un visage, une empreinte ou un code enregistré. |
| Caméra refusée | L'adresse doit être en HTTPS ; autoriser la caméra pour le site dans les réglages du navigateur. |
| Bouton nuage rouge « Reconnexion nécessaire » | Session expirée ou révoquée : se reconnecter (les saisies en attente partent ensuite). |
| Saisie « refusée par le serveur » | L'état avait changé (autre site, autre appareil) : lire le motif dans le détail, vérifier, ressaisir si besoin. |
| Analyse photo indisponible | `ANTHROPIC_API_KEY` absente ou refusée (journaux du serveur), ou quota du jour atteint. |
| Démarrage refusé « snapshot.json illisible » | Version 3 relancée sur une base convertie par la 4.0 : rien n'est perdu, voir §7. Sinon, fichier abîmé (disque) : restaurer la dernière sauvegarde du volume. |
| Démarrage refusé « version plus récente de l'application » | La base vient d'une version plus récente : relancer celle-ci. Rien n'a été modifié. |
| Démarrage refusé « events.jsonl : ligne N illisible » | Corruption du journal au milieu (disque) : restaurer la dernière sauvegarde du volume. |

Vérification rapide : `curl https://<DOMAIN>/api/config` → `{"server":true,…}`.

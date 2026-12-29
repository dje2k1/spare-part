# Système de design — « Plaques & lignes » (version 4)

**Thèse.** Le réseau de stock de la maison parle la langue de la signalétique parisienne. Chaque lieu — entrepôt
central, atelier, rayonnage, emplacement — est une **plaque émaillée** : aplat sans dégradé, liseré blanc intérieur.
Chaque flux — commande, livraison, transfert, historique — est une **ligne de métro** : rail, stations, cocardes.

C'est une interface de travail (mode « opérer ») : on la lit d'un coup d'œil, avec des gants, sous les néons d'un
entrepôt ou la lumière d'un atelier. La marque vit dans des détails précis et constants, pas dans des effets.

## Couleurs

Toutes les valeurs sont dans `css/tokens.css`. Les contrastes sont **calculés par les tests**
(`tests/unit/design-tokens.test.js`) : texte ≥ 4,5:1, éléments d'interface ≥ 3:1, dans les deux thèmes.

### Surfaces et texte

| Jeton | Clair | Sombre (« la rue la nuit ») | Usage |
|---|---|---|---|
| `--bg` | `#eef1f7` porcelaine | `#0a0f1f` marine | fond de page |
| `--bg-soft` / `--bg-sunken` | `#e6eaf3` / `#dde2ee` | `#0f152a` / `#151c35` | survols, pistes, segmentés |
| `--surface` | `#ffffff` | `#121933` | cartes, listes, feuilles |
| `--tab` | `#ffffff` | `#3a4676` | plaque du choix actif, dans un segmenté ou des onglets |
| `--plate` | `#dde2ee` | `#252e50` | plaque neutre posée sur une carte : date, touche, fond de jauge |
| `--ticket` | `#0f1631` | `#2a355f` | message, texte blanc dans les deux thèmes |
| `--ink` / `--ink-2` / `--ink-3` | `#0f1631` / `#3b4563` / `#545e7c` | `#f1f4fb` / `#c3cbdf` / `#9aa4bf` | texte principal, secondaire, discret |
| `--line` / `--line-strong` | `#dbe0eb` / `#c2c9da` | `#222a46` / `#333e63` | filets, rails neutres |
| `--control` | `#7a83a0` | `#7d88a8` | bordure des champs (≥ 3:1) |

États (texte, puis fond teinté) : `--red` `#b02a17`, `--green` `#0b6346`, `--amber` `#7d5500`, `--blue` `#1b3d93`
(clair) — versions éclaircies en sombre. Jamais de gris sur une couleur : sur un aplat, le texte prend `--f-on`.

### Émaux des sections

Une section porte un émail (`body[data-accent]`), un élément peut en porter un autre (`.fam-…`). Chaque émail fournit
`--f` (aplat), `--f-on` (texte et liseré posés dessus), `--f-text` (accent sur fond clair, version lumineuse en sombre)
et `--f-soft` (teinte douce).

| Famille | Émail | Texte posé | Sections |
|---|---|---|---|
| `brand`, `indigo` | bleu émail `#1b3d93` | blanc | accueil, connexion, articles, tableau de bord, recherche |
| `blue` | azur `#0b5cad` | blanc | commandes, transferts, préparation, scan transfert |
| `teal` | bleu canard `#0b6b74` | blanc | plan, étiquettes |
| `green` | vert `#0d6b4c` | blanc | réception, scan entrée |
| `amber` | safran `#f3b41b` | **encre** `#0f1631` | panier, achats, fournisseurs, inventaire |
| `red` | vermillon `#c7361f` | blanc | scan sortie, réassort |
| `violet` | violine `#6a2d8f` | blanc | seuils, rapport |
| `slate` | encre `#2b3555` | blanc | journal, administration |
| `rose` | framboise `#b52a63` | blanc | analyse photo |

La barre d'état du téléphone suit l'émail (`js/ui/look.js`, table `TOP`, identique aux aplats).

### Lignes de dépôt et monogrammes

Dix émaux sûrs (`.hue-0` … `.hue-9`, variable `--h`, texte blanc ≥ 4,5:1) pour les initiales des pièces, les avatars et
la **couleur de ligne de chaque dépôt** : l'entrepôt central porte le bleu émail, chaque atelier une autre teinte stable
(`depotHue()` dans `js/ui/look.js`) — la même à la connexion et sur la ligne des commandes de l'accueil.

## Typographie

Une seule famille, **Archivo variable** (OFL, auto-hébergée : `fonts/archivo-variable.woff2`, 90 Ko), axes graisse
100–900 et chasse 62–125 %.

| Rôle | Réglage |
|---|---|
| Plaques (en-têtes de page, accueil, plaques d'action) | 800, chasse 66–70 %, capitales, interlignage 0,92–1 |
| Titres de section (cartes, menu, « Aujourd'hui ») | 800, chasse 70 %, capitales, +0,03 à +0,08 em |
| Chiffres (stocks, indicateurs, quantités) | 800, chasse 76 %, chiffres tabulaires |
| Titres d'objets (nom de pièce, feuille) | 750, chasse 92 %, casse normale |
| Texte, libellés de champs | 400–650, chasse 100 %, casse normale |
| Boutons | 800, chasse 84 %, capitales, +0,04 em |

**Typographie française automatique.** `typo()` (`js/lib/text.js`) pose les espaces insécables avant `: ; ! ? » % €`, après
`« ≈ × n°`, et entre un nombre et son unité (`3 h`, `14 mm`, `30 s`). Le gabarit `html` et les messages l'appliquent à tout
texte affiché ; jamais à un champ ni à un attribut. Une plage (`8 – 31`) et une date suivies d'un mot court se gardent
ensemble avec `.nowrap` ; un emplacement cité dans une phrase est toujours une plaque (`.pick-loc`), il ne se coupe pas.

Échelle fixe (rem) : 12 · 13 · 15 · 16 (champs, évite le zoom iOS) · 18 · 22 · 28 · 38 · 48. Pas de sur-titre au-dessus
d'un titre : un titre parle seul ; une catégorie se place après lui.

## Formes et élévation

* Rayons : petite plaque 6 px (emplacement, état) · contrôle 12 px · plaque et carte 14 px · feuille 20 px · pastille
  ronde réservée aux petits contrôles (puces).
* Liseré des plaques : 2 px, blanc (ou encre sur le safran), à 5–10 px du bord.
* Élévation déclarée **une fois** : ombre décalée et floue, teintée d'encre (`--shadow-1/2/3`) — jamais bordure + ombre.

## Vocabulaire

| Élément | Où | Classe |
|---|---|---|
| Plaque | en-tête de chaque page, plaque du dépôt sur l'accueil, plaques d'action, en-tête du menu | `.page-head`, `.hero__plaque`, `.tile`, `.drawer__head` |
| Plaque de numéro | le stock ici, en face de ce qu'il en restera | `.scan-card__stock` |
| Plaque d'emplacement | partout où un emplacement s'affiche ; toujours bleu émail | `.loc`, `.pick-loc`, `.plaque` |
| Petite plaque d'état | Épuisé, Alerte, Expédiée… | `.pill--zero/low/ok/info` |
| Cocarde | avatars, pictogrammes du menu, bouton de scan, compteurs, raccourcis | `.avatar`, `.disc`, `.tabbar__fab`, `.tile__count` |
| Station et rail | commandes en cours, trajets, historiques, « Aujourd'hui », dépôts à la connexion, menu des grands écrans | `.ligne`, `.station`, `.timeline`, `.today__list`, `.login__ico`, `.rail` |
| Ligne de progression | préparation, réception, réparation, comptage, inventaire : une station par étape, le rail se colore | `.voie` |
| Rame | commande en cours sur l'accueil ; **fin d'un travail** : la rame part, le résultat est écrit dessous | `.ligne__train`, `.terminus`, `.trip` |
| Palettes | un chiffre qui change bascule comme sur un tableau de gare | `data-flap`, `.flap` |
| Ticket | tous les messages, en bas ; en haut sur l'écran de connexion, où le bas est au pavé du PIN. Poinçonné quand c'est réussi ; « Annuler » est la souche qui se détache | `.toast`, `.toast__action` |
| Portes | connexion réussie : elles s'ouvrent sur l'accueil, déjà utilisable derrière | `.doors` |
| Zone de fichier | import, photo : un cadre en pointillés, le seul de la charte ; il se remplit d'émail doux quand un fichier passe au-dessus | `.photo-drop`, `fileZone()` |
| Viseur | sur l'image de la caméra, et sur la photo tant qu'elle est comparée au catalogue | `.reticle`, `.photo-look` |
| Degré de confiance | une pièce reconnue par photo : la pastille le dit en toutes lettres, la raison suit ; jamais un pourcentage | `.match` |

**La ligne des commandes** (accueil) : quatre stations — commande, préparation, expédition, arrivée. Chaque état en
cours occupe le milieu d'un tronçon et y pose une rame (la commande la plus ancienne, plus le nombre des suivantes) :
en attente, en préparation, en route. Vue de l'entrepôt central, la même ligne montre les commandes des ateliers. Un
atelier sans entrepôt central y suit ses commandes fournisseurs : la rame avance avec le délai du fournisseur, et passe au
vermillon quand il est dépassé.

## Gestes

* **Un appui, et « Annuler ».** Une action qu'on peut défaire ne pose pas de question : elle se fait, un ticket le dit et
  sa souche l'annule (`doneWithUndo`, `js/ui/quick.js`). On ne demande de confirmer que ce qui ne se défait pas.
* **L'action principale est toujours au même endroit** : sous le pouce, page courte ou longue (`.sticky-action`). Aucun
  « Annuler » ni autre bouton n'apparaît là où était le bouton principal l'instant d'avant : un double appui ne défait rien.
* **Le stock se compte sans clavier** : pavé de chiffres dans la page (`.numpad`), quantité au doigt, scan. Le clavier du
  téléphone ne vient que pour écrire.
* **La caméra cède la place** : dès qu'une question ou une liste demande de la place, le viseur se réduit à une bande.
* **Une proposition se fait une fois**, avec deux réponses (`.offer`) ; refusée, elle ne revient pas et reste dans le menu.
* **Ce qu'on tape n'est jamais remplacé** : une donnée qui arrive met l'écran à jour autour du champ, sans le toucher.
* **Une saisie ne se perd pas** : fermer une fiche à moitié remplie ne pose pas de question ; un ticket le dit, et sa souche
  « Reprendre » la rouvre telle quelle (`openSheet`, option `keep`). Enregistrée ou supprimée, il n'y a rien à reprendre.
* **On revient où l'on en était** : après un verrouillage, la même personne retrouve son écran, sa place dans la liste, ses
  filtres et la fiche qu'elle remplissait (`js/ui/session.js`). La personne suivante trouve un écran neuf (`screenState`).
* **Un fichier se donne comme on veut** : choisi, glissé n'importe où sur l'écran, ou collé (`filePick`, `js/ui/drop.js`).
  Là où aucun fichier n'est attendu, il est ignoré ; il ne remplace jamais l'application.

## Mouvement

Le mouvement dit d'où vient une chose, où elle va ou ce qui a changé ; jamais une décoration. Uniquement `transform`,
`opacity` et `clip-path`, sortie exponentielle (`--ease-out`), aucun rebond, rien en boucle hors attente et ligne de visée.
Ce qu'on fait cent fois par jour au clavier ou à la douchette ne s'anime pas.

| Quoi | Durée |
|---|---|
| Appui sur un bouton ou une touche | 100–160 ms |
| Chiffres à palettes | 260 ms, un chiffre toutes les 40 ms, de droite à gauche |
| Ligne ajoutée, retirée, déplacée dans une liste | 160–240 ms |
| Plaque du choix actif, repère d'une barre : elle glisse d'un choix à l'autre | 220 ms |
| Écran suivant (depuis la droite), « Retour » (depuis la gauche) | 220 ms |
| Plaque touchée sur l'accueil : elle devient l'en-tête de l'écran, et y revient | 300 ms |
| Feuille, menu, fenêtre : entrée, puis sortie | 220–280 ms, 140–200 ms |
| Ticket : arrivée, poinçon, souche détachée | 220, 200, 200 ms |
| Ligne de progression qui se remplit, barres d'un graphique | 320 ms |

Quatre moments plus longs, parce qu'ils sont rares et ne font attendre personne (l'écran est utilisable dessous) : les
portes à la connexion (420 ms), la courbe qui se trace (480 ms), les commandes qui roulent jusqu'à leur tronçon à
l'arrivée sur l'accueil (700 ms), la rame qui part à la fin d'un travail (1 s).

`prefers-reduced-motion` : tout s'arrête, et tout reste compréhensible sans mouvement.

## Graphiques

Une série, une couleur pleine ; quadrillage discret ; la phrase qui répond d'abord, le dessin ensuite. Sous le doigt ou la
souris, un repère suit le tracé et une plaque d'encre donne la date et la valeur (`js/ui/readout.js`) ; au tableau de bord,
un bouton montre les mêmes valeurs en tableau. Jamais deux échelles sur un même graphique, jamais une couleur seule pour porter un sens.

## Grands écrans

À partir de 64 rem (ordinateur, tablette couchée), `css/wide.css` et `js/ui/wide.js` :

* à gauche, le **plan de la ligne du dépôt** : le dépôt en tête de ligne, une station par écran, une plaque « vous êtes
  ici » ; il remplace le menu et la barre du bas ;
* en haut, la recherche, à la même place partout ; `/` ou Ctrl/⌘ K y mènent ;
* à droite, la **fiche à côté de la liste** (dès 80 rem) : on passe d'une ligne à l'autre sans rien fermer ;
* le contenu se règle sur la place qui lui reste (`@container view`), pas sur la fenêtre ; une ligne de liste tient sur
  une ligne, chaque donnée dans sa colonne ;
* l'action principale suit le contenu : à la souris, la distance compte plus que l'habitude du pouce ;
* les tickets arrivent en bas à droite, là où ils ne couvrent aucune action.

## Accessibilité et surfaces du navigateur

* Contrastes vérifiés par calcul (jetons) **et** par axe-core sur chaque écran, en clair et en sombre (`tests/e2e/a11y.spec.js`).
* Focus clavier : anneau de 3 px à la couleur d'accent, blanc (ou encre) sur les aplats ; sur un bouton qui ouvre un fichier
  aussi (le champ, invisible, est dans son étiquette, et c'est elle qui porte l'anneau).
* Sélection de texte, curseur, barres de défilement, soulignements et chiffres tabulaires sont thématisés.
* Cibles tactiles ≥ 44 px, 48 px pour les actions de travail ; champs à 16 px (en dessous, l'iPhone agrandit la page).
* Un chiffre à palettes ou un ticket dit son texte exact dès la première image aux lecteurs d'écran.

## Ce que la charte refuse

Dégradés décoratifs et texte en dégradé, verre dépoli, halos colorés sans décalage, bordures latérales colorées sur les
cartes et alertes, sur-titres en capitales au-dessus des titres, anneaux de progression et blobs flottants, emoji en
guise d'icônes, police d'affichage dans les libellés et les données, animations en boucle.

## Fichiers

`css/tokens.css` (jetons, émaux, teintes) · `css/base.css` (typographie, focus, mouvement) · `css/components.css`
(boutons, champs, plaques, listes, barres, dialogues, tickets, graphiques) · `css/views.css` (écrans) · `css/work.css`
(accueil, travail magasinier) · `css/wide.css` (grands écrans) · `css/print.css` (impression, même identité en noir sur blanc) · `scripts/icons.js` (icônes PWA : la
plaque « M ») · `js/ui/look.js` (émail par section, couleurs de dépôt) · `js/ui/motion.js` (animations
faites en JavaScript).

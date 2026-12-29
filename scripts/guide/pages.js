// Contenu du guide : une page, un geste. À gauche ce qu'on fait, à droite l'écran où on le fait.
//   id, short      ancre de la page, et sa ligne dans le sommaire
//   title, lead    ce que la page permet, en une phrase chacun
//   steps, note    au plus quatre étapes, et une précision en petit
//   as, wide, agent, fresh, before   qui est connecté, sur quel appareil, avec quelles données (voir app.js)
//   screens        un ou deux écrans : `say` (légende), `go` (les gestes qui y mènent), `marks` ({ étape : élément désigné })
//   body           à la place des écrans : un tableau, une image
import { APP_VERSION } from '../../js/core/config.js';
import { html } from '../../js/lib/text.js';
import { writeXlsx } from '../../js/lib/xlsx.js';
import { IPHONE } from './app.js';

export const COVER = { kicker: `Guide d'utilisation, version ${APP_VERSION.replace(/\.0$/, '')}`, title: 'Le stock de l\'atelier, dans la poche' };
export const INDEX = { title: 'Trouver sa page selon ce qu\'on a à faire', lead: 'À gauche de chaque page, le geste ; à droite, l\'écran où il se fait. Touchez une ligne pour y aller.' };

// ── Aides ──
const yes = html`<td>oui</td>`, no = html`<td class="no">non</td>`;
/** Ligne du tableau des rôles ; `from` : premier rôle qui a ce droit (0 opérateur, 1 responsable, 2 administrateur). */
const right = (text, from) => html`<tr><td>${text}</td>${[0, 1, 2].map((i) => (i >= from ? yes : no))}</tr>`;
const trouble = (what, then) => html`<tr><td>${what}</td><td>${then}</td></tr>`;

/** Un capteur de visage simulé, présent avant l'ouverture : l'application propose Face ID comme sur un vrai téléphone. */
async function faceId({ p, ctx }) {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
}

/** Une photo de pièce dessinée : anneau doré posé sur la table, une pièce de monnaie à côté. */
async function ringPhoto({ ctx }) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 450, height: 600 });
  await p.setContent(`<body style="margin:0"><svg width="450" height="600" viewBox="0 0 900 1200"><defs>
    <radialGradient id="t" cx=".35" cy=".25" r="1"><stop offset="0" stop-color="#efe9df"/><stop offset="1" stop-color="#cbbfae"/></radialGradient>
    <linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#fbe6a2"/><stop offset=".45" stop-color="#c8963c"/><stop offset=".7" stop-color="#f3d27e"/><stop offset="1" stop-color="#8d6222"/></linearGradient>
    <radialGradient id="c" cx=".4" cy=".35" r=".8"><stop offset="0" stop-color="#f0c9a4"/><stop offset="1" stop-color="#a9653a"/></radialGradient><filter id="s"><feGaussianBlur stdDeviation="14"/></filter></defs>
    <rect width="900" height="1200" fill="url(#t)"/>
    <path d="M260 380h140a215 215 0 0 1 0 430h-140z" fill="none" stroke="#5b4a35" stroke-opacity=".45" stroke-width="64" stroke-linejoin="round" filter="url(#s)" transform="translate(16 26)"/>
    <path d="M260 380h140a215 215 0 0 1 0 430h-140z" fill="none" stroke="url(#g)" stroke-width="58" stroke-linejoin="round"/>
    <circle cx="735" cy="930" r="84" fill="#5b4a35" opacity=".4" filter="url(#s)" transform="translate(8 14)"/><circle cx="735" cy="930" r="82" fill="url(#c)"/><circle cx="735" cy="930" r="70" fill="none" stroke="#8a4f2b" stroke-width="3"/></svg>`);
  const buffer = await p.screenshot({ type: 'jpeg', quality: 88 });
  await p.close();
  return { name: 'piece.jpg', mimeType: 'image/jpeg', buffer };
}

/** Le service de reconnaissance, simulé : il répond « anneau D » comme il le ferait pour cette photo. */
async function photoService({ p, db }) {
  const nth = (re) => Object.values(db.articles).sort((a, b) => (a.ean < b.ean ? -1 : 1)).findIndex((a) => re.test(a.name)) + 1;
  const answer = { seen: 'Anneau en D en métal doré poli, environ 20 mm.', name: '', family: '', matches: [
    { n: nth(/Anneau D/), confidence: 'high', why: 'même forme, même dorure' }, { n: nth(/Boucle réglable/), confidence: 'low', why: 'laiton proche, autre forme' }] };
  await p.route('https://api.anthropic.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] }) }));
  await p.addInitScript(() => localStorage.setItem('mode_anthropic_api_key', `sk-ant-api03-${'x'.repeat(40)}`));
}

/** Un classeur Excel comme on en reçoit : colonnes dans le désordre, une ligne sans code-barres. */
async function workbook() {
  const rows = [['Zip YKK 40cm – Marine', '5706998051042', 'ZIP-40-MA', 'Zips', 2.4, 12, 6, 'R1-A3-E1-C1'], ['Zip YKK 60cm – Noir', '5706998051059', 'ZIP-60-NO', 'Zips', 3.1, 18, 8, 'R1-A3-E1-C1'],
    ['Mousqueton pivotant 35mm', '8712100450044', 'MSQ-35', 'Fermoirs', 4.5, 24, 10, 'R2-A1-E1-C1'], ['Mousqueton pivotant 45mm', '8712100450051', 'MSQ-45', 'Fermoirs', 5.2, 15, 10, 'R2-A1-E1-C1'],
    ['Rivet double calotte 9mm', '3760170192826', 'RVT-09', 'Accessoires', 0.12, 400, 100, 'R2-A2-E1-C1'], ['Pied de sac laiton 12mm', '3760170192833', 'PDS-12', 'Accessoires', 0.9, 60, 20, 'R2-A2-E1-C1'],
    ['Fil de lin ciré – Écru', '', 'FIL-EC', 'Fils', 6.8, 5, 2, 'R2-A3-E1-C1']];
  const file = await writeXlsx(rows, ['Désignation', 'Code-barres', 'Réf.', 'Famille', 'Prix HT', 'Quantité', 'Seuil', 'Emplacement'].map((label, i) => ({ label, get: (r) => r[i] })), { sheet: 'Stock' });
  return { name: 'stock-atelier.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await file.arrayBuffer()) };
}

const orderOf = ({ db, depot }, status) => Object.values(db.orders).filter((o) => o.kind === 'internal' && o.status === status && [o.depotId, o.sourceId].includes(depot.id))
  .sort((a, b) => b.lines.length - a.lines.length)[0];
const jobOf = ({ db, depot }, re) => Object.values(db.jobs).find((j) => j.status === 'open' && j.depotId === depot.id && re.test(j.title)).id;

/** Inventaire : passe à la pièce suivante, ou au résultat après la dernière. */
async function nextShelf({ p, tap }) {
  const was = await p.getByTestId('inv-now').getAttribute('data-ean');
  await tap('[data-action="inv.next"]');
  await p.waitForFunction((ean) => document.querySelector('[data-testid=inv-now]')?.dataset.ean !== ean, was);
}
/** Compte `n` pièces (toutes si absent), la dernière restant affichée ; deux d'entre elles ne correspondent pas au stock. */
async function countShelves(app, n = Infinity) {
  const card = app.p.getByTestId('inv-now'), gaps = { '3700089690020': -1, '4006381333917': 2 };
  for (let i = 1; await card.count(); i++) {
    const ean = await card.getAttribute('data-ean');
    await app.keys(String(app.db.stocks[app.depot.id][ean] + (gaps[ean] ?? 0)), '.numpad', 'digit');
    if (i === n) return;
    await nextShelf(app);
  }
}

/** Une signature, tracée comme au doigt : une ligne de boucles qui s'aplatit. */
async function sign({ p }) {
  await p.locator('#sig').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const { x, y, width, height } = await p.locator('#sig').boundingBox();
  for (let t = 0; t <= 1; t += 0.01) {
    const turn = 5 + t * 38, tall = 0.27 * (1 - t) ** 1.5 + 0.03;
    await p.mouse.move(x + width * (0.2 + 0.52 * t + 0.035 * Math.cos(turn)), y + height * (0.56 - tall * Math.sin(turn)));
    if (!t) await p.mouse.down();
  }
  await p.mouse.up();
}

// ── Démarrer ──
const START = [
  { id: 'installer', short: 'Installer l\'application', title: 'Installer l\'application sur son appareil',
    lead: 'Ouvrez l\'adresse donnée par votre responsable, connectez-vous, puis gardez l\'application sous la main.',
    steps: ['Sur iPhone, dans Safari : « Partager », puis « Sur l\'écran d\'accueil ».', 'Sur Android, dans Chrome : « Plus », puis « Installer l\'application ».',
      'Sur ordinateur, dans Chrome ou Edge : votre nom, en bas à gauche, puis « Installer l\'application ».'],
    note: 'Ouvrez-la ensuite par son icône : elle marche aussi sans réseau.',
    body: html`<div class="stage"><figure class="icon"><img src="http://guide/icon.png" alt="Icône de l'application : une plaque bleue, un M blanc"><figcaption class="small">L'icône à retrouver sur l'écran d'accueil</figcaption></figure></div>` },

  { id: 'connexion', short: 'Se connecter', title: 'Se connecter : son dépôt, son nom, son PIN', as: null,
    lead: 'L\'appareil se souvient de vous : dès la deuxième fois, seul le PIN est demandé.',
    steps: ['Touchez votre dépôt, puis votre nom.', 'Tapez votre PIN : l\'accueil s\'ouvre au dernier chiffre.', 'Un collègue prend l\'appareil ? « Ce n\'est pas moi ».'],
    note: 'Sans activité, l\'application se verrouille au bout de 15 minutes, sauf autre réglage.',
    screens: [
      { say: 'Choix du dépôt', go: ({ p }) => p.locator('[data-action="login.depot"]').first().waitFor(), marks: { 1: '.login__list' } },
      { say: 'Saisie du PIN', async go({ p, tap, keys }) {
        await tap('[data-action="login.depot"]:has-text("Paris")');
        await p.locator('[data-action="login.user"]', { hasText: 'Sophie Martin' }).click();
        await keys('23');
      }, marks: { 2: '.keypad', 3: '[data-action="login.back"]' } }] },

  { id: 'visage', short: 'Ouvrir avec Face ID ou l\'empreinte', title: 'Ouvrir avec son visage ou son doigt', agent: IPHONE, before: faceId,
    lead: 'Sur un appareil qui ne sert qu\'à vous, Face ID ou l\'empreinte remplace le PIN.',
    steps: ['Dès votre deuxième connexion, l\'accueil le propose : « Activer ».', 'Confirmez avec votre PIN, une seule fois.', 'Ensuite, touchez cette icône sur le clavier.'],
    note: 'Pour l\'arrêter : « Plus », puis « Ouvrir avec Face ID ».',
    screens: [
      { say: 'Proposition sur l\'accueil', async go({ p, login }) { await p.reload(); await login(); await p.locator('[data-testid=unlock-offer]').waitFor(); }, marks: { 1: '[data-testid=unlock-offer]' } },
      { say: 'Connexion suivante', async go({ p, tap, keys }) {
        await tap('[data-action="unlock.on"]');
        await keys('2345');
        await p.locator('.toast').first().waitFor();
        await tap('[data-action="menu.open"]');
        await tap('[data-action="menu.logout"]');
        await tap('#modal [data-r="yes"]');
        await p.locator('[data-action="login.unlock"]').waitFor();
      }, marks: { 3: '[data-action="login.unlock"]' } }] },

  { id: 'accueil', short: 'Lire l\'accueil', title: 'Lire l\'accueil d\'un coup d\'œil',
    lead: 'Ce qui manque, ce qui arrive et les gestes du jour, sans rien ouvrir.',
    steps: ['Trois chiffres : la santé du stock, les alertes, les livraisons à recevoir.', 'La recherche : une pièce, un emplacement, une réparation.', 'Vos commandes, placées à leur étape.', 'Les gestes courants ; le nombre dit ce qui attend.'],
    screens: [{ say: 'Accueil d\'un atelier', go: ({ up }) => up('.hstats'), marks: { 1: '.hstats', 2: '[data-testid=lookup]', 3: '[data-testid=ligne]', 4: '.tiles' } }] },

  { id: 'reperes', short: 'Se repérer', title: 'Cinq boutons en bas, tout le reste dans « Plus »',
    lead: 'La barre du bas ne bouge pas d\'un écran à l\'autre.',
    steps: ['Au centre de la barre, « Scanner » lit un code-barres ou l\'étiquette d\'un emplacement.', '« Plus » range tous les écrans par usage.', 'Au bout du menu, votre appareil : imprimante, thème, son, PIN.'],
    screens: [
      { say: 'Liste des articles', go: ({ go }) => go('articles'), marks: { 1: '.tabbar__in' } },
      { say: 'Fin du menu « Plus »', async go({ p, tap }) { await tap('[data-action="menu.open"]'); await p.locator('.drawer__body').evaluate((el) => el.scrollTo(0, el.scrollHeight)); }, marks: { 2: '.menu-group >> nth=-2', 3: '.menu-group >> nth=-1' } }] },

  { id: 'grand-ecran', short: 'Travailler sur grand écran', title: 'Sur grand écran, la fiche s\'ouvre à côté de la liste', wide: true,
    lead: 'Ordinateur ou tablette couchée : les mêmes gestes, avec plus de place.',
    steps: ['Tous les écrans sont à gauche, en permanence.', 'La recherche reste en haut ; la touche « / » y mène.', 'Un lecteur de codes-barres, USB ou Bluetooth, remplace la caméra sur les écrans de travail.'],
    screens: [{ alt: 'Liste des articles et fiche d\'une pièce, sur un ordinateur', async go({ p, go, tap }) { await go('articles'); await tap('#view [data-action="article.open"] >> nth=3'); await p.mouse.move(0, 0); }, marks: { 1: '.rail [aria-current]' } }] },

  { id: 'roles', short: 'Savoir qui peut faire quoi', title: 'Chacun voit ce que son rôle permet',
    lead: 'L\'administrateur donne son rôle à chaque compte. Lui seul agit sur tous les dépôts.',
    body: html`<table class="rights"><thead><tr><th>Ce qu'on peut faire</th><th>Opérateur</th><th>Responsable</th><th>Administrateur</th></tr></thead><tbody>
      ${right('Entrer, sortir, envoyer un colis', 0)}${right('Préparer une réparation, compter les pièces du jour', 0)}${right('Commander à l\'entrepôt, préparer, réceptionner', 0)}${right('Créer une pièce, l\'étiqueter, la reconnaître par photo', 0)}
      ${right('Corriger un stock, faire l\'inventaire', 1)}${right('Tenir le catalogue, les fiches de montage, les emplacements', 1)}${right('Régler les seuils, acheter aux fournisseurs', 1)}${right('Importer un tableur, exporter, consulter l\'audit', 1)}
      ${right('Gérer les comptes, les dépôts, les réglages, les sauvegardes', 2)}</tbody></table>` },
];

// ── Chercher, sortir, entrer ──
const STOCK = [
  { id: 'trouver', short: 'Trouver une pièce', title: 'Trouver une pièce, même mal orthographiée',
    lead: 'Un bout de nom, de référence ou d\'emplacement suffit, dans n\'importe quel ordre.',
    steps: ['Touchez la loupe, en haut de l\'écran, et écrivez comme ça vient.', 'La réponse donne la place et le stock.', 'Touchez la pièce : sa fiche s\'ouvre.'],
    screens: [{ say: 'Recherche, avec deux fautes de frappe', async go({ go, fill }) { await go('search'); await fill({ '#find-q': 'fermoire tournete' }); }, marks: { 1: '.finder__bar', 2: '#find-results .row' } }] },

  { id: 'geste', short: 'Écrire un geste', title: 'Écrire le geste, sans chercher l\'écran',
    lead: 'La recherche comprend « sortir », « entrer », « commander », « compter » et « étiqueter ».',
    steps: ['Écrivez le geste, la quantité, la pièce.', 'Vérifiez la pièce, son stock avant et après.', 'Touchez le bouton : rien ne bouge avant.'],
    screens: [{ say: 'Un geste écrit dans la recherche', async go({ go, fill }) { await go('search'); await fill({ '#find-q': 'sortir 2 zip noir' }); }, marks: { 1: '.finder__bar', 2: '.ask .row__meta', 3: '.ask__go' } }] },

  { id: 'fiche', short: 'Lire la fiche d\'une pièce', title: 'Tout savoir d\'une pièce sur sa fiche',
    lead: 'Touchez une pièce, sur n\'importe quel écran : sa fiche monte du bas.',
    steps: ['Le stock d\'ici et ce qui est en route ; l\'étoile garde la pièce en favori.', 'Sortir, entrer, commander ou compter sans quitter la fiche.', 'Quatre onglets : le stock partout, la fiche, le rangement, l\'historique.'],
    screens: [{ say: 'Fiche d\'une pièce', async go({ go, tap }) { await go('articles'); await tap('#view [data-action="article.open"][data-ean="5706998051011"]'); }, marks: { 1: '.sheet-art', 2: '#sheet .tool-row', 3: '#sheet .seg' } }] },

  { id: 'sortir', short: 'Sortir une pièce', title: 'Sortir une pièce en deux appuis',
    lead: 'Visez, vérifiez, validez : une seule pièce par défaut.',
    steps: ['« Scanner », au centre de la barre : visez le code-barres.', 'Lisez le stock qui restera.', '« Valider la sortie ».', 'Un coup d\'œil au casier : « C\'est juste » confirme le compte.'],
    note: 'Cette question ne vient que pour une pièce à vérifier.',
    screens: [
      { say: 'Pièce lue, avant de valider', async go({ go, scan }) { await go('scan/out'); await scan('8712100450037'); }, marks: { 2: '.scan-card__stock', 3: '[data-action="scan.confirm"]' } },
      { say: 'Sortie enregistrée', go: ({ tap }) => tap('[data-action="scan.confirm"]'), marks: { 4: '[data-testid=check]' } }] },

  { id: 'lot', short: 'Scanner plusieurs pièces', title: 'Scanner plusieurs pièces, valider une seule fois',
    lead: 'Les codes s\'enchaînent, la liste se remplit. Elle reste là si le téléphone se verrouille.',
    steps: ['Activez « En lot », dans le viseur.', 'Chaque pièce lue s\'ajoute ; lue deux fois, elle compte pour 2.', 'Corrigez une quantité si besoin.', 'Validez tout d\'un appui.'],
    screens: [{ say: 'Sortie en lot', async go({ go, tap, scan, quiet }) { await go('scan/out'); await tap('[data-action="scan.lot"]'); await scan('3700089690037', '4006381333900', '5706998051004', '5706998051004'); await quiet(); }, marks: { 1: '[data-action="scan.lot"]', 2: '.lot-line .row__title', 3: '.lot-line .mini-qty', 4: '[data-testid=lot-go]' } }] },

  { id: 'entrer', short: 'Entrer et ranger', title: 'Entrer des pièces et les ranger à leur place',
    lead: 'Le même geste que la sortie, dans l\'autre sens.',
    steps: ['Choisissez « Entrée », puis scannez.', 'Gardez le rangement proposé, ou changez-le.', 'Ajustez la quantité, puis validez.', 'Code inconnu ? L\'application crée la pièce et la reçoit.'],
    screens: [{ say: 'Entrée de stock', async go({ go, scan }) { await go('scan/in'); await scan('8712100450006'); }, marks: { 1: '#view .seg', 2: '#scan-loc', 3: '.scan-card .qty' } }] },

  { id: 'photo', short: 'Reconnaître par photo', title: 'Reconnaître une pièce sans étiquette', before: photoService,
    lead: 'Prenez-la en photo : l\'application la compare à votre catalogue.',
    steps: ['Dans la recherche, « Reconnaître une pièce par photo ».', 'Posez-la sur un fond uni, une pièce de monnaie à côté.', 'La plus ressemblante vient d\'abord, avec la raison.'],
    note: 'À activer par un responsable, ou sur le serveur. La photo et la liste des pièces, sans stock ni prix, partent vers l\'API Claude.',
    screens: [
      { say: 'Recherche', go: ({ go }) => go('search'), marks: { 1: '#view [href="#/photo"]' } },
      { say: 'Résultat', async go(app) { await app.go('photo'); await app.p.locator('#photo-file').setInputFiles(await ringPhoto(app)); await app.p.locator('.photo-found').waitFor(); }, marks: { 3: '[data-key=matches]' } }] },

  { id: 'annuler', short: 'Annuler, reprendre', title: 'Se tromper sans conséquence',
    lead: 'Un geste qui se défait ne demande pas de confirmation : « Annuler » suffit.',
    steps: ['« Annuler », dans le message qui suit le geste.', 'Message disparu ? « Plus », puis l\'historique : le bouton y reste 15 minutes.', 'Fiche fermée trop tôt : « Reprendre » rend ce que vous aviez écrit.'],
    note: 'Passé ce délai, un responsable corrige le stock depuis la fiche de la pièce.',
    screens: [
      { say: 'Après une sortie', async go({ go, fill, tap }) { await go('search'); await fill({ '#find-q': 'sortir 2 zip noir' }); await tap('.ask'); }, marks: { 1: '.toast' } },
      { say: 'Fiche refermée avant d\'enregistrer', async go({ go, tap, fill, quiet }) { await quiet(); await go('jobs'); await tap('[data-testid=job-new]'); await fill({ '#sheet [name=ref]': 'SAV-24902', '#sheet [name=title]': 'Cabas, anse décousue' }); await tap('#sheet [data-action="sheet.close"]'); }, marks: { 3: '.toast' } }] },
];

// ── Réparer, commander, recevoir ──
const FLOW = [
  { id: 'reserver', short: 'Réserver pour une réparation', title: 'Réserver les pièces d\'une réparation',
    lead: 'Le dossier promet ses pièces sans les sortir : chacun voit qu\'elles sont réservées.',
    steps: ['« + » : le numéro de dossier, l\'objet, la date promise.', 'Tout est là, ou il en manque : la liste le dit.', 'Dans le dossier, ajoutez les pièces par leur nom, ou depuis une fiche de montage.'],
    screens: [
      { say: 'Réparations en cours', go: ({ go }) => go('jobs'), marks: { 1: '[data-testid=job-new]', 2: '#view .row .pill' } },
      { say: 'Dossier', go: (app) => app.go(`job/${jobOf(app, /Fermoir/)}`), marks: { 3: '#view .codebar' } }] },

  { id: 'prelever', short: 'Prélever les pièces', title: 'Prélever les pièces dans l\'ordre du chemin',
    lead: 'Le dossier les classe par emplacement : une seule tournée suffit.',
    steps: ['Allez à l\'emplacement affiché.', 'Scannez la pièce, ou « Prendre ».', '« Tout prélever » sort le reste ; « Et terminer » clôt aussi le dossier.', 'Une pièce en trop ? Touchez sa ligne : « Rendre » la remet en stock.'],
    screens: [{ say: 'Dossier en cours', go: (app) => app.go(`job/${jobOf(app, /Manteau/)}`), marks: { 1: '.job-line .pick-loc', 2: '.job-line .btn', 3: '[data-testid=job-all]' } }] },

  { id: 'montage', short: 'Utiliser une fiche de montage', title: 'Savoir combien de montages sont possibles',
    lead: 'Une fiche de montage liste les pièces d\'un travail qui revient souvent.',
    steps: ['Choisissez le nombre de montages.', 'Le stock libre dit combien vous pouvez en faire.', 'Sortez toutes les pièces d\'un coup, ou ouvrez une réparation qui les réserve.'],
    screens: [{ say: 'Fiche de montage', go: ({ go, db }) => go(`kit/${Object.values(db.kits).find((k) => /Rabat/.test(k.name)).id}`), marks: { 1: '.qty', 2: '.kit__can', 3: '[data-testid=kit-take]' } }] },

  { id: 'commander', short: 'Commander à l\'entrepôt', title: 'Commander ce qui manque à l\'entrepôt',
    lead: 'L\'application propose les pièces sous leur seuil, avec la quantité qui les remonte au maximum.',
    steps: ['« Tout ajouter au panier », ou cherchez une pièce.', 'Ajustez les quantités.', '« Envoyer » : la commande rejoint la file de l\'entrepôt.'],
    screens: [
      { say: 'Pièces proposées', async go({ go, up }) { await go('order'); await up('#view .card'); }, marks: { 1: '[data-action="cart.addall"]' } },
      { say: 'Panier', async go({ tap, rest, quiet }) { await tap('[data-action="cart.addall"]'); await rest(); await quiet(); }, marks: { 2: '.mini-qty', 3: '[data-testid=cart-submit]' } }] },

  { id: 'suivre', short: 'Suivre une commande', title: 'Suivre sa commande jusqu\'à l\'atelier',
    lead: 'Quatre étapes : envoyée, en préparation, expédiée, reçue.',
    steps: ['« En cours » montre où en est chaque commande.', 'Touchez-la : dates, noms, pièces.', '« Modifier » ou « Annuler », tant que l\'entrepôt n\'a pas commencé.'],
    screens: [
      { say: 'Commandes en cours', async go({ go, tap }) { await go('orders'); await tap('[data-action="orders.tab"][data-value="pending"]'); }, marks: { 1: '#view .seg', 2: '[data-action="orders.open"]' } },
      { say: 'Détail d\'une commande', go: ({ tap }) => tap('[data-action="orders.open"]'), marks: { 3: '[data-action="orders.recall"]' } }] },

  { id: 'preparer', short: 'Préparer une commande', title: 'Préparer une commande, côté entrepôt', as: 'karim',
    lead: 'L\'écran mène d\'un emplacement au suivant ; il reste à confirmer.',
    steps: ['Allez à l\'emplacement affiché.', 'Scannez la pièce, ou « Pris ».', 'Il en manque ? Baissez la quantité : le reste devient un reliquat.', '« Expédier » : l\'atelier voit la commande en route.'],
    screens: [
      { say: 'Préparation', go: (app) => app.go(`pick/${orderOf(app, 'submitted').id}`), marks: { 1: '[data-testid=check-now] .plaque', 2: '[data-testid=check-ok]', 3: '[data-testid=check-now] .qty' } },
      { say: 'Tout est pris', go: (app) => app.scan(...orderOf(app, 'submitted').lines.map((l) => l.ean)), marks: { 4: '[data-testid=pick-ship]' } }] },

  { id: 'recevoir', short: 'Contrôler une livraison', title: 'Contrôler une livraison à l\'arrivée',
    lead: 'Chaque pièce annoncée se vérifie, puis se range.',
    steps: ['Scannez la pièce, ou « Conforme ».', 'Un écart ? Corrigez la quantité avant de confirmer.', '« Valider la réception » : le stock augmente.', 'L\'écran suivant dit où ranger chaque pièce.'],
    screens: [
      { say: 'Contrôle', go: (app) => app.go(`receive/${orderOf(app, 'shipped').id}`), marks: { 1: '[data-testid=check-ok]', 2: '[data-testid=check-now] .qty', 3: '[data-testid=recv-validate]' } },
      { say: 'Livraison reçue', async go({ tap, quiet, rest }) { await tap('[data-action="check.all"]'); await tap('[data-testid=recv-validate]'); await rest(); await quiet(); }, marks: { 4: '#view .list--long .pick-loc' } }] },

  { id: 'colis', short: 'Envoyer un colis', title: 'Envoyer un colis à un autre atelier',
    lead: 'Les pièces quittent votre stock au départ ; elles entrent dans l\'autre à l\'arrivée.',
    steps: ['Dans « Transferts », « + », puis « En lot » : scannez les pièces.', 'Choisissez l\'atelier : tout part en un seul colis.', 'À l\'arrivée, « Tout réceptionner », ou « Refuser ».'],
    screens: [
      { say: 'Colis à envoyer', async go({ p, go, tap, scan, quiet }) { await go('scan/transfer'); await tap('[data-action="scan.lot"]'); await scan('3700089690037', '4006381333917', '4006381333917'); await p.locator('#view [name=to]').selectOption({ label: 'Atelier Lyon – Sellerie' }); await quiet(); }, marks: { 1: '[data-action="scan.lot"]', 2: '#view [name=to]' } },
      { say: 'Colis à recevoir', go: ({ go }) => go('transfers'), marks: { 3: '[data-action="tr.receive"]' } }] },

  { id: 'acheter', short: 'Acheter aux fournisseurs', title: 'Racheter à temps, fournisseur par fournisseur', as: 'karim',
    lead: 'Pour l\'entrepôt, ou un atelier qui n\'en dépend pas : ce qui passe sous le seuil est regroupé.',
    steps: ['« Préparer la commande » : quantités et prix sont remplis.', 'Envoyez-la par e-mail, imprimez le bon, ou notez qu\'elle est déjà passée.', '« Attendues » donne la date de chaque livraison et signale les retards.'],
    screens: [
      { say: 'À commander', go: ({ go }) => go('purchases?tab=buy'), marks: { 1: '[data-action="pu.create"]', 3: '#view .chips' } },
      { say: 'Envoi', async go({ tap, rest }) { await tap('[data-action="pu.create"]'); await rest(); await tap('[data-action="pu.send"]'); }, marks: { 2: '#modal .btn' } }] },
];

// ── Compter, étiqueter, prévoir ──
const COUNT = [
  { id: 'comptage', short: 'Compter chaque jour', title: 'Vérifier quelques pièces chaque jour',
    lead: 'Huit au plus, sauf autre réglage. Les plus utilisées reviennent plus souvent.',
    steps: ['Allez à l\'emplacement et comptez.', 'Le nombre correspond : « C\'est juste ».', 'Sinon, « Autre quantité ». Un responsable corrige aussitôt ; un opérateur signale l\'écart.'],
    screens: [
      { say: 'Comptage du jour', go: ({ go }) => go('count'), marks: { 1: '#view .plaque', 2: '[data-action="count.ok"]' } },
      { say: 'Autre quantité', async go({ tap, keys, rest }) { await tap('[data-action="count.other"]'); await rest(); await keys('20+3', '#modal .numpad', 'digit'); }, marks: { 3: '#modal .numpad' } }] },

  { id: 'inventaire', short: 'Faire l\'inventaire', title: 'Faire l\'inventaire, puis le signer',
    lead: 'Tout le dépôt, quelques racks, ou seulement les pièces sous leur seuil.',
    steps: ['Tapez ce que vous comptez, puis « Suivante ».', 'Une pause ? « Reprendre » ramène où vous étiez.', 'Relisez les écarts, signez, validez avec le PIN d\'un responsable.'],
    screens: [
      { say: 'Une pièce après l\'autre', async go(app) { await app.go('inventory'); await app.tap('[data-action="inv.start"]'); await app.rest(); await countShelves(app, 6); }, marks: { 1: '.numpad' } },
      { say: 'Résultat', async go(app) { await nextShelf(app); await countShelves(app); await app.rest(); await sign(app); }, marks: { 3: '#sig' } }] },

  { id: 'etiqueter', short: 'Étiqueter', title: 'Étiqueter les pièces et les emplacements',
    lead: 'Une pièce étiquetée se scanne ; sans étiquette, elle se cherche.',
    steps: ['Choisissez l\'imprimante de l\'appareil : planches A4 ou rouleau.', 'Ajoutez les pièces, une à une ou toutes celles sous leur seuil.', '« Emplacements » imprime un QR par case.', 'Une planche entamée reprend à la première case libre.'],
    screens: [
      { say: 'Choix des étiquettes', async go({ go, tap, scan, quiet }) { await go('labels'); await tap('[data-action="labels.alerts"]'); await scan('3700089690013', '3700089690037'); await quiet(); }, marks: { 1: '.printer-card', 2: '[data-action="labels.alerts"]', 3: '#view .seg' } },
      { say: 'Planche A4 entamée, telle qu\'elle s\'imprime', async go({ p, db, tap, scan, rest }) {
        await scan(...Object.keys(db.articles).slice(0, 15));
        await p.locator('[data-change="labels.skip"]').fill('4');
        await p.keyboard.press('Tab');
        await tap('[data-action="labels.print"]');
        await rest();
        await p.emulateMedia({ media: 'print' });
        await p.setViewportSize({ width: 794, height: 1123 });
      }, marks: { 4: '#print-root .lbl' } }] },

  { id: 'prevoir', short: 'Voir ce qui va manquer', title: 'Voir ce qui va manquer avant la rupture',
    lead: 'Le tableau de bord répond par une phrase, puis montre le détail.',
    steps: ['« Ruptures à venir » nomme les pièces et leur échéance.', 'Le panier, sur la ligne, les commande sans quitter l\'écran.', '« Seuils intelligents », dans le menu, recalcule les minimums d\'après la consommation.'],
    screens: [
      { say: 'Tableau de bord', async go({ go, up }) { await go('dashboard'); await up('[data-testid=dash-soon]'); }, marks: { 1: '[data-testid=dash-soon] p', 2: '[data-action="dash.order"]' } },
      { say: 'Seuils intelligents', go: ({ go }) => go('levels'), marks: { 3: '#view .sticky-action .btn' } }] },
];

// ── Administrer, dépanner ──
const MANAGE = [
  { id: 'commencer', short: 'Commencer avec ses données', title: 'Commencer avec ses propres données', as: null, fresh: true,
    lead: 'Au premier lancement, l\'application demande par où commencer.',
    steps: ['« Démarrer mon atelier » : son nom, le vôtre, votre PIN.', 'L\'accueil dit ce qu\'il reste à faire ; chaque étape se coche d\'elle-même.', 'Déjà dans la démonstration ? « Données et sauvegardes », puis « Passer en production » : les données fictives s\'effacent.'],
    screens: [
      { say: 'Premier lancement', go: ({ p }) => p.locator('[data-action="login.setup"]').waitFor(), marks: { 1: '[data-action="login.setup"]' } },
      { say: 'Accueil d\'un atelier neuf', async go({ p, tap, fill, quiet, rest }) {
        await tap('[data-action="login.setup"]');
        await fill({ '[name=depot]': 'Atelier Bordeaux – Maroquinerie', '[name=code]': 'BDX', '[name=admin]': 'Inès Garnier', '[name=pin]': '481975', '[name=pin2]': '481975' });
        await tap('.login__step [type=submit]');
        await p.locator('.setup').waitFor();
        await rest();
        await quiet();
      }, marks: { 2: '.setup' } }] },

  { id: 'importer', short: 'Importer d\'Excel', title: 'Reprendre son catalogue depuis Excel',
    lead: 'Les colonnes sont reconnues à leur titre, dans n\'importe quel ordre.',
    steps: ['« Plus », « Administration », « Importer » : choisissez le fichier, ou collez les cellules.', 'Relisez le résultat annoncé et les lignes laissées de côté.', 'Validez : rien n\'est enregistré avant.'],
    screens: [
      { say: 'Choix du fichier', go: ({ go }) => go('admin?s=import'), marks: { 1: '#view label' } },
      { say: 'Aperçu avant l\'import', async go({ p }) { await p.locator('#imp-file').setInputFiles(await workbook()); await p.locator('[data-action="adm.import.apply"]').waitFor(); }, marks: { 2: '#view .kpis', 3: '[data-action="adm.import.apply"]' } }] },

  { id: 'acces', short: 'Gérer les accès', title: 'Donner un accès, le changer, le retirer', as: 'admin',
    lead: 'Un compte par personne : chaque geste garde le nom de qui l\'a fait.',
    steps: ['« Plus », « Administration », « Comptes », puis « + ».', 'Choisissez le rôle et le dépôt ; « Proposer » tire un PIN au hasard.', 'PIN oublié ou départ : ouvrez le compte, changez le PIN ou supprimez-le.'],
    screens: [
      { say: 'Comptes', go: ({ go }) => go('admin?s=users'), marks: { 1: '[data-action="adm.user"][data-id=""]', 3: '[data-action="adm.user"]:not([data-id=""])' } },
      { say: 'Nouveau compte', async go({ tap, fill }) { await tap('[data-action="adm.user"][data-id=""]'); await fill({ '#sheet [name=name]': 'Inès Garnier' }); await tap('[data-action="adm.user.pin"]'); }, marks: { 2: '[data-action="adm.user.pin"]' } }] },

  { id: 'sauvegarder', short: 'Sauvegarder', title: 'Sauvegarder, et tout retrouver', as: 'admin',
    lead: 'Sans serveur, les données vivent sur l\'appareil : gardez-en une copie ailleurs.',
    steps: ['« Plus », « Administration », « Données et sauvegardes ».', '« Exporter une sauvegarde », chaque semaine : rangez le fichier en lieu sûr.', '« Restaurer une sauvegarde » remet tout en place, ici ou sur un autre appareil.'],
    note: 'Le fichier contient les comptes : ne le partagez pas. Avec le serveur, la sauvegarde est automatique, chaque jour.',
    screens: [{ say: 'Données et sauvegardes', go: ({ go }) => go('admin?s=data'), marks: { 2: '[data-action="adm.backup"]', 3: '[data-action="adm.backup"] ~ *' } }] },

  { id: 'coince', short: 'Se débloquer', title: 'Quand quelque chose coince',
    lead: 'Rien n\'est perdu : ce que vous saisissez est gardé sur l\'appareil, même sans réseau.',
    body: html`<table class="fixes"><thead><tr><th>Ce qui arrive</th><th>Ce qu'il faut faire</th></tr></thead><tbody>
      ${trouble('Pas de réseau', 'Continuez. Avec le serveur, vos saisies partent au retour de la connexion.')}
      ${trouble('La caméra ne s\'ouvre pas', 'Autorisez-la dans les réglages du navigateur, ou cherchez la pièce par son nom.')}
      ${trouble('PIN refusé', 'Après cinq essais, attendez le temps affiché. Oublié : l\'administrateur en donne un autre.')}
      ${trouble('Le stock affiché est faux', 'Sur la fiche de la pièce, « Compter » : le nombre réel remplace l\'autre, ou l\'écart est signalé au responsable.')}
      ${trouble('Une nouvelle version est annoncée', 'Finissez votre saisie, puis « Mettre à jour ».')}</tbody></table>` },
];

export const PARTS = [
  { title: 'Démarrer', pages: START },
  { title: 'Chercher, sortir, entrer', pages: STOCK },
  { title: 'Réparer, commander, recevoir', pages: FLOW },
  { title: 'Compter, étiqueter, prévoir', pages: COUNT },
  { title: 'Administrer, dépanner', pages: MANAGE },
];

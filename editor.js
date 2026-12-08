/* ==========================================================================
   EDITOR DEGLI APPROFONDIMENTI — «Breve geografia della matematica»
   Si apre dalla voce «Area personale» in fondo all'indice.

   Come funziona l'accesso
     - Il file privato/chiave.json contiene il token di GitHub CIFRATO con la
       password (AES-GCM, chiave ricavata con PBKDF2 da 600 000 passaggi).
       Senza la password è solo testo casuale: nel codice non c'è alcun segreto.
     - Con il token, l'editor salva direttamente nel repository GitHub.

   Dove salva
     - privato/bozze/NOME.json      bozze, cifrate come la chiave
     - contenuti/NOME.json          approfondimenti pubblicati (leggibili da tutti)
     - contenuti/immagini/...       immagini degli approfondimenti pubblicati
     - contenuti/elenco.json        elenco dei pubblicati, letto dal sito

   Indice del file
     1. Impostazioni
     2. Piccoli attrezzi (creazione di elementi, testo <-> base64, nomi dei file)
     3. Cifratura
     4. GitHub (lettura, elenco di una cartella, salvataggio in un'unica modifica)
     5. Immagini (ridimensionamento, ritaglio quadrato dei ritratti)
     6. Finestra dell'editor e schermate: accesso, prima configurazione, elenco
     7. Modifica di un approfondimento: modulo e anteprima
     8. Salvataggio: bozza, pubblicazione, ritiro dal sito
   ========================================================================== */
(function () {
  'use strict';
  var GEO = window.GEO;

  /* ======================================================================
     1. IMPOSTAZIONI
     ====================================================================== */
  var API = 'https://api.github.com';
  var KEY_FILE = 'privato/chiave.json';
  var DRAFTS = 'privato/bozze/';
  var PUBLISHED = 'contenuti/';
  var IMAGES = 'contenuti/immagini/';
  var LIST_FILE = 'contenuti/elenco.json';
  var ITERATIONS = 600000;   // passaggi PBKDF2: rendono lento indovinare la password
  var MIN_PASSWORD = 12;     // lunghezza minima della password
  var IMG_MAX = 1600;        // lato massimo delle immagini (px)
  var PHOTO_SIZE = 600;      // lato dei ritratti, ritagliati quadrati (px)
  var FIRST_NUM = 101;       // numero del primo approfondimento nuovo (indirizzo #s101)
  var PREVIEW_DELAY = 300;   // attesa (ms) prima di aggiornare l'anteprima mentre si scrive

  // Tipi di elemento: nome mostrato e valori iniziali.
  var TIPI = {
    titolo: { nome: 'Titolo', nuovo: { testo: '' } },
    testo: { nome: 'Testo', nuovo: { testo: '' } },
    riquadro: { nome: 'Riquadro', nuovo: { testo: '' } },
    formula: { nome: 'Formula', nuovo: { tex: '' } },
    immagine: { nome: 'Immagine', nuovo: { src: '', larghezza: 60, bordo: false, didascalia: '' } },
    matematico: {
      nome: 'Matematico',
      nuovo: { nome: '', altro: '', date: '', testo: '', foto: '', zoom: 1, fx: 50, fy: 50, lato: 'sinistra', bio: '', clic: true }
    }
  };
  var AIUTO_TESTO = 'Abbreviazioni: **grassetto**, *corsivo*, ==evidenziato col colore del tema==, ' +
    '$formula$ nel testo, $$formula$$ su una riga a sé. Una riga vuota inizia un nuovo paragrafo; ' +
    'le righe che iniziano con «- » formano un elenco.';

  // Stato: accesso (token, repository, chiave di cifratura) e documento aperto.
  var S = { token: '', repo: '', branch: 'main', key: null, salt: null };
  var doc = null;        // approfondimento in modifica
  var dirty = false;     // ci sono modifiche non salvate?
  var drafts = [];       // bozze: { file, doc }
  var published = [];    // pubblicati: { slug, doc }

  /* ======================================================================
     2. PICCOLI ATTREZZI
     ====================================================================== */
  // Crea un elemento: el('div', { class: 'x', text: 'ciao', on: { click: f } }, figli...).
  function el(tag, props) {
    var e = document.createElement(tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v == null || v === false) {
        return;
      }
      if (k === 'class') {
        e.className = v;
      } else if (k === 'text') {
        e.textContent = v;
      } else if (k === 'html') {
        e.innerHTML = v;
      } else if (k === 'on') {
        Object.keys(v).forEach(function (ev) {
          e.addEventListener(ev, v[ev]);
        });
      } else if (k === 'value') {
        e.value = v;
      } else if (k === 'checked') {
        e.checked = true;
      } else {
        e.setAttribute(k, v === true ? '' : v);
      }
    });
    for (var i = 2; i < arguments.length; i++) {
      add(e, arguments[i]);
    }
    return e;
  }
  // Aggiunge figli (anche elenchi annidati; ignora null).
  function add(parent, child) {
    if (child == null || child === false) {
      return;
    }
    if (Array.isArray(child)) {
      child.forEach(function (c) {
        add(parent, c);
      });
    } else {
      parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  // Pulsante.
  function button(text, onClick, cls) {
    return el('button', { type: 'button', class: 'ed-btn ' + (cls || ''), text: text, on: { click: onClick } });
  }
  // Campo con etichetta. input è l'elemento del campo; help un testo di aiuto opzionale.
  function field(label, input, help) {
    return el('label', { class: 'ed-field' }, el('span', { class: 'ed-lab', text: label }), input,
      help ? el('small', { class: 'ed-help', text: help }) : null);
  }
  // Casella di testo legata a obj[prop]: ogni modifica aggiorna il documento.
  function textInput(obj, prop, opts) {
    var o = opts || {};
    var e = el(o.multi ? 'textarea' : 'input', {
      class: 'ed-in' + (o.mono ? ' ed-mono' : ''),
      rows: o.multi ? (o.rows || 4) : null,
      placeholder: o.placeholder || null,
      value: obj[prop] || ''
    });
    e.addEventListener('input', function () {
      obj[prop] = e.value;
      changed();
    });
    return e;
  }
  // Cursore (range) legato a obj[prop].
  function slider(obj, prop, min, max, step) {
    var e = el('input', { type: 'range', min: min, max: max, step: step, value: obj[prop] });
    e.addEventListener('input', function () {
      obj[prop] = +e.value;
      changed();
    });
    return e;
  }
  // Casella di spunta legata a obj[prop].
  function checkbox(label, obj, prop) {
    var e = el('input', { type: 'checkbox', checked: !!obj[prop] });
    e.addEventListener('change', function () {
      obj[prop] = e.checked;
      changed();
    });
    return el('label', { class: 'ed-check' }, e, ' ' + label);
  }
  // Copia profonda di un oggetto semplice.
  function copy(o) {
    return JSON.parse(JSON.stringify(o));
  }
  // Testo (anche con accenti) <-> base64.
  function textToB64(s) {
    return bytesToB64(new TextEncoder().encode(s));
  }
  function b64ToText(b) {
    return new TextDecoder().decode(b64ToBytes(b));
  }
  function bytesToB64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function b64ToBytes(b) {
    var s = atob(b);
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) {
      out[i] = s.charCodeAt(i);
    }
    return out;
  }
  // Nome di file ricavato da un titolo: «L’albergo di Hilbert» -> «l-albergo-di-hilbert».
  function slugify(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'approfondimento';
  }
  // Nome libero (non usato da altre bozze o pubblicati).
  function freeSlug(title) {
    var used = drafts.map(function (d) {
      return d.doc.slug;
    }).concat(published.map(function (p) {
      return p.slug;
    }));
    var base = slugify(title);
    var s = base;
    for (var i = 2; used.indexOf(s) >= 0; i++) {
      s = base + '-' + i;
    }
    return s;
  }
  // Primo numero libero per l'indirizzo #sNUMERO.
  function freeNum() {
    var nums = drafts.map(function (d) {
      return d.doc.num;
    }).concat(published.map(function (p) {
      return p.doc.num;
    }), Object.keys(GEO.NUOVI).map(Number));
    return Math.max.apply(null, [FIRST_NUM - 1].concat(nums.filter(Number))) + 1;
  }
  // Repository e ramo ricavati dall'indirizzo, se il sito è su NOME.github.io/REPOSITORY.
  function guessRepo() {
    var m = /^([\w-]+)\.github\.io$/i.exec(location.hostname);
    if (!m) {
      return '';
    }
    var first = location.pathname.split('/')[1];
    return m[1] + '/' + (first && first.indexOf('.') < 0 ? first : m[1] + '.github.io');
  }

  /* ======================================================================
     3. CIFRATURA (Web Crypto, nel browser)
     ====================================================================== */
  // Chiave AES ricavata dalla password e dal «sale» (casuale, salvato insieme ai dati).
  function deriveKey(password, salt) {
    var enc = new TextEncoder().encode(password);
    return crypto.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveKey']).then(function (base) {
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: salt, iterations: ITERATIONS, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }
  // Oggetto -> { iv, dati } cifrati (con la chiave indicata o quella dell'accesso).
  function encrypt(obj, key) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var data = new TextEncoder().encode(JSON.stringify(obj));
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key || S.key, data).then(function (c) {
      return { iv: bytesToB64(iv), dati: bytesToB64(new Uint8Array(c)) };
    });
  }
  // { iv, dati } -> oggetto. Con la password sbagliata la promessa fallisce.
  function decrypt(box, key) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(box.iv) }, key || S.key, b64ToBytes(box.dati))
      .then(function (p) {
        return JSON.parse(new TextDecoder().decode(p));
      });
  }

  /* ======================================================================
     4. GITHUB
     ====================================================================== */
  // Chiamata alle API di GitHub con il token. Restituisce il JSON (o null per «non trovato»).
  function gh(method, path, body, raw) {
    var headers = { Authorization: 'Bearer ' + S.token, Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json' };
    if (body) {
      headers['Content-Type'] = 'application/json';
    }
    return fetch(API + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : null, cache: 'no-store' })
      .then(function (r) {
        if (r.status === 404 && method === 'GET') {
          return null;
        }
        if (r.status === 401) {
          throw new Error('GitHub non accetta il token: forse è scaduto o è stato revocato. ' +
            'Usa «Cambia token o password» nell’elenco.');
        }
        if (!r.ok) {
          return r.text().then(function (t) {
            throw new Error('Errore di GitHub (' + r.status + '): ' + t.slice(0, 200));
          });
        }
        return raw === 'bytes' ? r.arrayBuffer() : raw ? r.text() : r.json();
      });
  }
  function repoPath(p) {
    return '/repos/' + S.repo + p;
  }
  // Contenuto di un file del repository (testo; con asBytes = true, ArrayBuffer). null se non c'è.
  function readFile(path, asBytes) {
    return gh('GET', repoPath('/contents/' + path + '?ref=' + encodeURIComponent(S.branch)), null, asBytes ? 'bytes' : true);
  }
  // File JSON del repository -> oggetto (null se non c'è).
  function readJson(path) {
    return readFile(path).then(function (t) {
      return t == null ? null : JSON.parse(t);
    });
  }
  // Elenco dei file di una cartella ([] se la cartella non c'è).
  function listDir(path) {
    return gh('GET', repoPath('/contents/' + path + '?ref=' + encodeURIComponent(S.branch))).then(function (r) {
      return Array.isArray(r) ? r : [];
    });
  }
  // Salva più file in un'unica modifica (commit). files: [{ path, text } | { path, b64 } | { path, remove: true }].
  function commit(files, message) {
    var ref = '/git/refs/heads/' + encodeURIComponent(S.branch);
    return gh('GET', repoPath('/git/ref/heads/' + encodeURIComponent(S.branch))).then(function (r) {
      var parent = r.object.sha;
      return gh('GET', repoPath('/git/commits/' + parent)).then(function (c) {
        return Promise.all(files.map(function (f) {
          if (f.remove) {
            return { path: f.path, mode: '100644', type: 'blob', sha: null };
          }
          var b64 = f.b64 != null ? f.b64 : textToB64(f.text);
          return gh('POST', repoPath('/git/blobs'), { content: b64, encoding: 'base64' }).then(function (b) {
            return { path: f.path, mode: '100644', type: 'blob', sha: b.sha };
          });
        })).then(function (tree) {
          return gh('POST', repoPath('/git/trees'), { base_tree: c.tree.sha, tree: tree });
        }).then(function (t) {
          return gh('POST', repoPath('/git/commits'), { message: message, tree: t.sha, parents: [parent] });
        }).then(function (nc) {
          return gh('PATCH', repoPath(ref), { sha: nc.sha });
        });
      });
    });
  }

  /* ======================================================================
     5. IMMAGINI
     ====================================================================== */
  // File immagine -> data URL WebP (lato massimo maxSide). Con square = true ritaglia al centro un
  // quadrato (per i ritratti).
  function loadImage(file, maxSide, square) {
    return new Promise(function (ok, fail) {
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth;
        var h = img.naturalHeight;
        var sx = 0;
        var sy = 0;
        if (square) {
          var side = Math.min(w, h);
          sx = (w - side) / 2;
          sy = (h - side) / 2;
          w = h = side;
        }
        var k = Math.min(1, maxSide / Math.max(w, h));
        var cv = el('canvas', { width: Math.round(w * k), height: Math.round(h * k) });
        cv.getContext('2d').drawImage(img, sx, sy, w, h, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(img.src);
        var url = cv.toDataURL('image/webp', 0.85);
        // i browser che non sanno creare WebP restituiscono PNG: per le foto meglio JPEG
        ok(url.indexOf('data:image/webp') === 0 ? url : cv.toDataURL('image/jpeg', 0.88));
      };
      img.onerror = function () {
        fail(new Error('Non riesco a leggere questa immagine.'));
      };
      img.src = URL.createObjectURL(file);
    });
  }
  // Pulsante «Scegli immagine…»: chiama done(dataUrl) quando l'immagine è pronta.
  function imagePicker(label, maxSide, square, done) {
    var input = el('input', { type: 'file', accept: 'image/*', class: 'ed-hidden' });
    input.addEventListener('change', function () {
      if (!input.files[0]) {
        return;
      }
      status('Preparo l’immagine…');
      loadImage(input.files[0], maxSide, square).then(function (url) {
        status('');
        done(url);
      }, showError);
    });
    return el('span', null, input, button(label, function () {
      input.click();
    }));
  }

  /* ======================================================================
     6. FINESTRA DELL'EDITOR E SCHERMATE
     ====================================================================== */
  var dlg = null;      // la finestra (dialog a tutto schermo)
  var bar = null;      // barra in alto (titolo, pulsanti, messaggi)
  var main = null;     // contenuto della schermata corrente
  var statusEl = null; // messaggio di stato
  // Crea la finestra la prima volta.
  function makeDialog() {
    var css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'editor.css?v=' + Date.now();
    document.head.appendChild(css);
    statusEl = el('span', { class: 'ed-status', 'aria-live': 'polite' });
    bar = el('div', { class: 'ed-bar' });
    main = el('div', { class: 'ed-main' });
    dlg = el('dialog', { id: 'editor', class: 'ed' }, bar, main);
    // Esc: chiede conferma se ci sono modifiche non salvate
    dlg.addEventListener('cancel', function (e) {
      e.preventDefault();
      close();
    });
    document.body.appendChild(dlg);
  }
  // Messaggio nella barra in alto.
  function status(t, bad) {
    statusEl.textContent = t;
    statusEl.classList.toggle('bad', !!bad);
  }
  function showError(err) {
    status(err && err.message ? err.message : String(err), true);
  }
  // Barra in alto: titolo, pulsanti e messaggio di stato.
  function setBar(title, buttons) {
    bar.innerHTML = '';
    add(bar, [el('strong', { class: 'ed-title', text: title }), statusEl, el('span', { class: 'ed-sp' }), buttons]);
  }
  // Mostra una schermata (svuota e riempie la parte principale).
  function screen(title, buttons, content) {
    setBar(title, buttons);
    status('');
    main.innerHTML = '';
    main.className = 'ed-main';
    add(main, content);
    main.scrollTop = 0;
  }
  // Domanda sì/no dentro l'editor.
  function ask(text, yes, no) {
    return new Promise(function (ok) {
      var d = el('dialog', { class: 'ed-ask' }, el('p', { text: text }),
        el('div', { class: 'ed-row' },
          button(no || 'Annulla', function () {
            d.close();
            ok(false);
          }),
          button(yes || 'Sì', function () {
            d.close();
            ok(true);
          }, 'pri')));
      d.addEventListener('close', function () {
        d.remove();
      });
      dlg.appendChild(d);
      d.showModal();
    });
  }
  // Apre l'editor: accesso o prima configurazione.
  function open() {
    if (!dlg) {
      makeDialog();
    }
    if (!dlg.open) {
      dlg.showModal();
    }
    GEO.loadKatex();
    if (S.key) {
      showList();
      return;
    }
    screen('Area personale', [button('Chiudi', close)], el('p', { text: 'Un momento…' }));
    fetch(KEY_FILE + '?v=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      return r.ok ? r.json() : null;
    }).catch(function () {
      return null;
    }).then(function (keyFile) {
      if (keyFile) {
        showLogin(keyFile);
      } else {
        showSetup(false);
      }
    });
  }
  // Chiude l'editor (chiede conferma se ci sono modifiche non salvate).
  function close() {
    var go = dirty ? ask('Ci sono modifiche non salvate. Chiudere lo stesso?', 'Chiudi senza salvare') : Promise.resolve(true);
    go.then(function (yes) {
      if (yes) {
        dirty = false;
        dlg.close();
      }
    });
  }

  // --- accesso con la password ---
  function showLogin(keyFile) {
    var pw = el('input', { type: 'password', class: 'ed-in', autocomplete: 'current-password' });
    var go = function () {
      status('Controllo la password…');
      var salt = b64ToBytes(keyFile.sale);
      deriveKey(pw.value, salt).then(function (key) {
        return decrypt(keyFile, key).then(function (data) {
          S.key = key;
          S.salt = salt;
          S.token = data.token;
          S.repo = data.repo;
          S.branch = data.branch || 'main';
          showList();
        });
      }).catch(function () {
        status('Password sbagliata.', true);
        pw.select();
      });
    };
    pw.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        go();
      }
    });
    screen('Area personale', [button('Chiudi', close)], el('div', { class: 'ed-narrow' },
      el('h2', { text: 'Accedi' }),
      field('Password', pw),
      el('div', { class: 'ed-row' }, button('Entra', go, 'pri'))));
    pw.focus();
  }

  // --- prima configurazione (o cambio di token / password) ---
  // change = true: si è già dentro e si vuole cambiare token e/o password.
  function showSetup(change) {
    var token = el('input', { type: 'password', class: 'ed-in ed-mono', placeholder: change ? 'lascia vuoto per non cambiarlo' : 'github_pat_…', autocomplete: 'off' });
    var repo = el('input', { class: 'ed-in ed-mono', value: S.repo || guessRepo(), placeholder: 'utente/repository' });
    var branch = el('input', { class: 'ed-in ed-mono', value: S.branch || 'main' });
    var pw1 = el('input', { type: 'password', class: 'ed-in', autocomplete: 'new-password', placeholder: change ? 'lascia vuoto per non cambiarla' : '' });
    var pw2 = el('input', { type: 'password', class: 'ed-in', autocomplete: 'new-password' });
    var go = function () {
      var newToken = token.value.trim() || (change ? S.token : '');
      if (!newToken || !repo.value.trim()) {
        status('Servono il token e il repository.', true);
        return;
      }
      if ((pw1.value || !change) && pw1.value.length < MIN_PASSWORD) {
        status('La password deve avere almeno ' + MIN_PASSWORD + ' caratteri.', true);
        return;
      }
      if (pw1.value !== pw2.value) {
        status('Le due password non coincidono.', true);
        return;
      }
      saveAccess(newToken, repo.value.trim(), branch.value.trim() || 'main', pw1.value).then(showList, showError);
    };
    var steps = el('ol', { class: 'ed-steps' },
      el('li', { html: 'Apri <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">github.com → Settings → Developer settings → Fine-grained tokens → Generate new token</a> (il link porta direttamente lì).' }),
      el('li', { html: 'Dai un nome al token (es. «editor geografia») e scegli la <b>scadenza</b>: al massimo un anno. Quando scade, l’editor te lo dice e ne crei uno nuovo.' }),
      el('li', { html: 'In <b>Repository access</b> scegli <b>Only select repositories</b> e seleziona <b>solo</b> il repository del sito.' }),
      el('li', { html: 'In <b>Permissions → Repository permissions</b> imposta <b>Contents</b> su <b>Read and write</b>. Non serve altro.' }),
      el('li', { html: 'Premi <b>Generate token</b>, copia il codice (inizia con <code>github_pat_</code>) e incollalo qui sotto. GitHub te lo mostra una volta sola.' }),
      el('li', { html: 'Scegli una password: consiglio una frase di 4–5 parole a caso, ad esempio <i>lampada cometa ventaglio salita</i> (ma non questa!). È l’unica cosa da ricordare.' }));
    screen(change ? 'Cambia token o password' : 'Prima configurazione', [
      change ? button('Annulla', showList) : button('Chiudi', close)
    ], el('div', { class: 'ed-narrow' },
      change ? el('p', { text: 'Compila solo quello che vuoi cambiare. Se cambi password, le bozze vengono cifrate di nuovo con quella nuova.' }) : [
        el('p', { class: 'ed-help', text: 'Se hai già configurato l’accesso pochi minuti fa, non rifarlo: il sito impiega uno o due minuti ad aggiornarsi. Chiudi, aspetta e ricarica la pagina.' }),
        steps],
      field('Token di GitHub', token),
      field('Repository (utente/nome)', repo, 'Se il sito è su utente.github.io/nome, è già compilato.'),
      field('Ramo', branch, 'Di solito «main».'),
      field(change ? 'Nuova password' : 'Password', pw1, 'Almeno ' + MIN_PASSWORD + ' caratteri.'),
      field('Ripeti la password', pw2),
      el('div', { class: 'ed-row' }, button(change ? 'Salva' : 'Crea l’accesso', go, 'pri'))));
  }
  // Controlla il token, cifra { token, repo, branch } con la password e salva privato/chiave.json.
  // Se la password cambia, ricifra anche le bozze.
  function saveAccess(token, repo, branch, password) {
    var old = { token: S.token, repo: S.repo, branch: S.branch, key: S.key, salt: S.salt };
    S.token = token;
    S.repo = repo;
    S.branch = branch;
    status('Controllo il token…');
    return gh('GET', repoPath('')).then(function (info) {
      if (!info) {
        throw new Error('Non trovo il repository «' + repo + '»: controlla il nome e che il token lo comprenda.');
      }
      if (!info.permissions || !info.permissions.push) {
        throw new Error('Il token non ha il permesso di scrivere: in Contents serve «Read and write».');
      }
      var salt = password ? crypto.getRandomValues(new Uint8Array(16)) : S.salt;
      var keyP = password ? deriveKey(password, salt) : Promise.resolve(S.key);
      status('Cifro e salvo l’accesso…');
      return keyP.then(function (key) {
        // bozze da ricifrare (solo se la password è cambiata e c'era già un accesso)
        var redo = password && old.key ? loadDrafts().then(function () {
          return Promise.all(drafts.map(function (d) {
            return encrypt(d.doc, key).then(function (box) {
              return { path: DRAFTS + d.doc.slug + '.json', text: JSON.stringify(box) };
            });
          }));
        }) : Promise.resolve([]);
        return Promise.all([encrypt({ token: token, repo: repo, branch: branch }, key), redo]).then(function (r) {
          var keyFile = { v: 1, sale: bytesToB64(salt), passaggi: ITERATIONS, iv: r[0].iv, dati: r[0].dati };
          var files = [{ path: KEY_FILE, text: JSON.stringify(keyFile, null, 2) + '\n' }].concat(r[1]);
          return commit(files, 'Area personale: accesso aggiornato').then(function () {
            S.key = key;
            S.salt = salt;
            if (password && !old.key) {
              setTimeout(function () {
                status('Accesso creato. Da ora, su qualunque dispositivo, ti basta la password.');
              }, 1500);
            }
          });
        });
      });
    }).catch(function (err) {
      S.token = old.token;
      S.repo = old.repo;
      S.branch = old.branch;
      throw err;
    });
  }

  // --- elenco di bozze e pubblicati ---
  function loadDrafts() {
    return listDir(DRAFTS.slice(0, -1)).then(function (files) {
      return Promise.all(files.filter(function (f) {
        return /\.json$/.test(f.name);
      }).map(function (f) {
        return readJson(f.path).then(decrypt).then(function (d) {
          return { file: f.path, doc: d };
        }).catch(function () {
          return null;
        });
      }));
    }).then(function (list) {
      drafts = list.filter(Boolean);
    });
  }
  function loadPublished() {
    return readJson(LIST_FILE).then(function (list) {
      var names = (list && list.approfondimenti) || [];
      return Promise.all(names.map(function (n) {
        return readJson(PUBLISHED + n + '.json').then(function (d) {
          return d ? { slug: n, doc: d } : null;
        });
      }));
    }).then(function (list) {
      published = list.filter(Boolean);
    });
  }
  function showList() {
    doc = null;
    dirty = false;
    screen('Area personale', [
      button('Nuovo approfondimento', newDoc, 'pri'),
      button('Cambia token o password', function () {
        showSetup(true);
      }),
      button('Esci', function () {
        S = { token: '', repo: '', branch: 'main', key: null, salt: null };
        close();
      }),
      button('Chiudi', close)
    ], el('p', { text: 'Carico bozze e approfondimenti pubblicati…' }));
    Promise.all([loadDrafts(), loadPublished()]).then(function () {
      main.innerHTML = '';
      var row = function (title, sub, actions) {
        return el('li', { class: 'ed-item' }, el('div', null, el('b', { text: title || '(senza titolo)' }), el('small', { text: sub })),
          el('div', { class: 'ed-row' }, actions));
      };
      add(main, el('div', { class: 'ed-narrow ed-wide' },
        el('h2', { text: 'Bozze' }),
        drafts.length ? el('ul', { class: 'ed-list' }, drafts.map(function (d) {
          return row(d.doc.titolo, d.doc.zona + (d.doc.pubblicato ? ' · modifica di un approfondimento pubblicato' : ''), [
            button('Modifica', function () {
              edit(copy(d.doc));
            }, 'pri'),
            button('Elimina', function () {
              ask('Eliminare la bozza «' + d.doc.titolo + '»?', 'Elimina').then(function (yes) {
                if (yes) {
                  status('Elimino…');
                  commit([{ path: d.file, remove: true }], 'Bozza eliminata: ' + d.doc.titolo).then(showList, showError);
                }
              });
            })
          ]);
        })) : el('p', { class: 'ed-empty', text: 'Nessuna bozza.' }),
        el('h2', { text: 'Pubblicati sul sito' }),
        published.length ? el('ul', { class: 'ed-list' }, published.map(function (p) {
          return row(p.doc.titolo, p.doc.zona + ' · indirizzo #s' + p.doc.num, [
            button('Modifica', function () {
              var d = copy(p.doc);
              d.slug = p.slug;
              d.pubblicato = true;
              edit(d);
            }, 'pri'),
            button('Togli dal sito', function () {
              ask('Togliere «' + p.doc.titolo + '» dal sito? Resterà tra le bozze, da dove puoi ripubblicarlo.', 'Togli dal sito')
                .then(function (yes) {
                  if (yes) {
                    unpublish(p).then(showList, showError);
                  }
                });
            })
          ]);
        })) : el('p', { class: 'ed-empty', text: 'Ancora nessuno.' }),
        el('p', { class: 'ed-help', text: 'Dopo ogni pubblicazione il sito si aggiorna da solo in uno o due minuti: poi ricarica la pagina per vedere le novità.' })));
    }, showError);
  }

  /* ======================================================================
     7. MODIFICA DI UN APPROFONDIMENTO
     ====================================================================== */
  var form = null;      // colonna del modulo
  var preview = null;   // colonna dell'anteprima
  var previewTimer = null;
  // Nuovo approfondimento, con una prima schermata che contiene già il titolo.
  function newDoc() {
    var zone = GEO.zone();
    edit({
      num: freeNum(),
      slug: '',
      titolo: '',
      zona: zone[0].nome,
      voce: '',
      riquadro: { testo: '', evidenza: '' },
      tema: 'rosa',
      schermate: [{ elementi: [{ tipo: 'titolo', testo: '', clic: false }] }],
      biografie: {}
    });
  }
  // Segna il documento come modificato e aggiorna l'anteprima poco dopo.
  function changed() {
    dirty = true;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, PREVIEW_DELAY);
  }
  // Cambiamento di struttura (elementi aggiunti, tolti o spostati): ridisegna anche il modulo.
  function restructure() {
    var y = form.scrollTop;
    renderForm();
    form.scrollTop = y;
    changed();
  }
  // Apre un documento nell'editor.
  function edit(d) {
    doc = d;
    doc.biografie = doc.biografie || {};
    dirty = false;
    form = el('div', { class: 'ed-form' });
    preview = el('div', { class: 'ed-prev' });
    screen(doc.titolo ? 'Modifica: ' + doc.titolo : 'Nuovo approfondimento', [
      button('Salva bozza', saveDraft),
      button('Pubblica', publish, 'pri'),
      button('Torna all’elenco', function () {
        (dirty ? ask('Ci sono modifiche non salvate. Tornare all’elenco lo stesso?', 'Torna senza salvare') : Promise.resolve(true))
          .then(function (yes) {
            if (yes) {
              showList();
            }
          });
      })
    ], [form, preview]);
    main.className = 'ed-main ed-split';
    renderForm();
    GEO.loadKatex().then(renderPreview);
  }
  // Anteprima: la pagina come apparirà sul sito, con tutto già visibile.
  function renderPreview() {
    var tema = GEO.TEMI[doc.tema] || GEO.TEMI.rosa;
    var y = preview.scrollTop;
    preview.innerHTML = '';
    preview.style.background = tema.sfondo;
    preview.style.setProperty('--acc', tema.accento);
    preview.appendChild(el('div', { class: 'ed-prevlab', text: 'Anteprima' }));
    preview.appendChild(GEO.buildPage(doc, true));
    preview.scrollTop = y;
  }
  // Pulsantini ↑ ↓ ✕ per spostare o togliere un elemento di un elenco.
  function moveButtons(list, i, what) {
    var swap = function (j) {
      var t = list[i];
      list[i] = list[j];
      list[j] = t;
      restructure();
    };
    return el('span', { class: 'ed-mini' },
      button('↑', function () {
        if (i > 0) {
          swap(i - 1);
        }
      }, 'ed-icon'),
      button('↓', function () {
        if (i < list.length - 1) {
          swap(i + 1);
        }
      }, 'ed-icon'),
      button('✕', function () {
        ask('Togliere ' + what + '?', 'Togli').then(function (yes) {
          if (yes) {
            list.splice(i, 1);
            restructure();
          }
        });
      }, 'ed-icon'));
  }
  // Modulo completo: dati generali e schermate.
  function renderForm() {
    form.innerHTML = '';
    add(form, [generalPart(), el('h2', { text: 'Schermate' }),
      el('p', { class: 'ed-help', text: 'Ogni schermata compare quando il lettore arriva in fondo alla precedente. Gli elementi con «compare con un clic» si mostrano uno alla volta, come nelle slide.' }),
      doc.schermate.map(screenPart),
      button('+ Nuova schermata', function () {
        doc.schermate.push({ elementi: [] });
        restructure();
      }, 'ed-addscreen')]);
  }
  // Dati generali: titolo, zona, voce dell'indice, riquadro della panoramica, tema.
  function generalPart() {
    var zones = GEO.zone();
    var zoneSel = el('select', { class: 'ed-in' }, zones.map(function (z) {
      return el('option', { value: z.nome, text: z.nome, selected: z.nome === doc.zona ? 'selected' : null });
    }));
    var voceSel = el('select', { class: 'ed-in' });
    var fillVoci = function () {
      var z = zones.filter(function (q) {
        return q.nome === doc.zona;
      })[0];
      var voci = (z ? z.inArrivo : []).slice();
      if (doc.voce && voci.indexOf(doc.voce) < 0) {
        voci.unshift(doc.voce);
      }
      voceSel.innerHTML = '';
      add(voceSel, el('option', { value: '', text: 'Nuova voce (con il titolo dell’approfondimento)' }));
      add(voceSel, voci.map(function (v) {
        return el('option', { value: v, text: 'Completa la voce «in arrivo»: ' + v, selected: v === doc.voce ? 'selected' : null });
      }));
    };
    fillVoci();
    zoneSel.addEventListener('change', function () {
      doc.zona = zoneSel.value;
      doc.voce = '';
      fillVoci();
      changed();
    });
    voceSel.addEventListener('change', function () {
      doc.voce = voceSel.value;
      changed();
    });
    var title = textInput(doc, 'titolo', { placeholder: 'es. Fette di pizza' });
    var temi = el('div', { class: 'ed-temi' }, Object.keys(GEO.TEMI).map(function (k) {
      var t = GEO.TEMI[k];
      var r = el('input', { type: 'radio', name: 'tema', value: k, checked: doc.tema === k });
      r.addEventListener('change', function () {
        doc.tema = k;
        changed();
      });
      return el('label', { class: 'ed-tema', style: 'background:' + t.sfondo + ';border-color:' + t.accento },
        r, el('span', { style: 'color:' + t.accento, text: t.nome }));
    }));
    return el('section', { class: 'ed-card' },
      el('h2', { text: 'Dati generali' }),
      field('Titolo', title, 'Compare nell’indice e nel titolo della scheda.'),
      field('Zona della mappa', zoneSel),
      field('Voce dell’indice', voceSel, 'Se scegli una voce «in arrivo», il suo riquadro nella panoramica diventa il collegamento a questo approfondimento.'),
      field('Riquadro nella panoramica: testo', textInput(doc.riquadro, 'testo', { placeholder: 'es. La ricerca di numeri primi e i problemi ad essi legati:' }),
        'Facoltativo. Testo normale, prima della parte evidenziata.'),
      field('Riquadro nella panoramica: parte evidenziata', textInput(doc.riquadro, 'evidenza', { placeholder: 'se vuoto, il titolo' }),
        'In grassetto, con la freccia rosa davanti.'),
      el('div', { class: 'ed-field' }, el('span', { class: 'ed-lab', text: 'Colori (sfondo e accento)' }), temi));
  }
  // Una schermata: i suoi elementi e i pulsanti per aggiungerne altri.
  function screenPart(sch, si) {
    var addBar = el('div', { class: 'ed-addbar' }, el('span', { text: 'Aggiungi:' }), Object.keys(TIPI).map(function (t) {
      return button('+ ' + TIPI[t].nome, function () {
        var e = Object.assign({ tipo: t, clic: false }, copy(TIPI[t].nuovo));
        if (t === 'matematico') {
          e.lato = nextSide();
        }
        sch.elementi.push(e);
        restructure();
      }, t === 'matematico' ? 'ed-mat' : '');
    }));
    return el('section', { class: 'ed-card ed-screen' },
      el('div', { class: 'ed-head' }, el('h3', { text: 'Schermata ' + (si + 1) }), moveButtons(doc.schermate, si, 'questa schermata e tutto il suo contenuto')),
      sch.elementi.length ? sch.elementi.map(function (e, ei) {
        return elementPart(sch.elementi, e, ei);
      }) : el('p', { class: 'ed-empty', text: 'Schermata vuota.' }),
      addBar);
  }
  // Lato del prossimo matematico: l'opposto dell'ultimo inserito (come negli altri approfondimenti).
  function nextSide() {
    var last = 'destra';
    doc.schermate.forEach(function (s) {
      s.elementi.forEach(function (e) {
        if (e.tipo === 'matematico') {
          last = e.lato;
        }
      });
    });
    return last === 'sinistra' ? 'destra' : 'sinistra';
  }
  // Un elemento: intestazione comune e campi del suo tipo.
  function elementPart(list, e, i) {
    return el('div', { class: 'ed-el ed-' + e.tipo },
      el('div', { class: 'ed-head' }, el('b', { text: TIPI[e.tipo].nome }), checkbox('compare con un clic', e, 'clic'),
        moveButtons(list, i, 'questo elemento')),
      FIELDS[e.tipo](e));
  }
  // Campi di ogni tipo di elemento.
  var FIELDS = {
    titolo: function (e) {
      return textInput(e, 'testo', { placeholder: 'Titolo nel riquadro centrato' });
    },
    testo: function (e) {
      return field('Testo', textInput(e, 'testo', { multi: true, rows: 5 }), AIUTO_TESTO);
    },
    riquadro: function (e) {
      return field('Testo nel riquadro', textInput(e, 'testo', { multi: true, rows: 4 }), AIUTO_TESTO);
    },
    formula: function (e) {
      return field('Formula in LaTeX', textInput(e, 'tex', { multi: true, rows: 2, mono: true, placeholder: 'x^n + y^n = z^n' }),
        'Solo la formula, senza $: es. \\frac{a}{b}, \\sqrt{2}, \\sum_{n=1}^{\\infty} \\frac{1}{n^2}');
    },
    immagine: function (e) {
      var thumb = el('img', { class: 'ed-thumb', src: e.src || null, alt: '' });
      return [
        el('div', { class: 'ed-row' }, thumb, imagePicker(e.src ? 'Cambia immagine…' : 'Scegli immagine…', IMG_MAX, false, function (url) {
          e.src = url;
          restructure();
        })),
        field('Larghezza (% della pagina)', slider(e, 'larghezza', 15, 100, 5)),
        checkbox('bordo del colore del tema', e, 'bordo'),
        field('Didascalia (facoltativa)', textInput(e, 'didascalia'))
      ];
    },
    matematico: function (e) {
      var circle = el('div', { class: 'ed-circle' });
      var paint = function () {
        circle.style.backgroundImage = e.foto ? 'url("' + e.foto + '")' : '';
        circle.style.backgroundSize = e.zoom * 100 + '%';
        circle.style.backgroundPosition = e.fx + '% ' + e.fy + '%';
      };
      paint();
      var sl = function (label, prop, min, max, step) {
        var s = slider(e, prop, min, max, step);
        s.addEventListener('input', paint);
        return field(label, s);
      };
      var side = el('select', { class: 'ed-in' },
        el('option', { value: 'sinistra', text: 'Ritratto a sinistra', selected: e.lato === 'sinistra' ? 'selected' : null }),
        el('option', { value: 'destra', text: 'Ritratto a destra', selected: e.lato === 'destra' ? 'selected' : null }));
      side.addEventListener('change', function () {
        e.lato = side.value;
        changed();
      });
      return [
        el('div', { class: 'ed-cols' },
          el('div', null,
            field('Nome (in grassetto)', textInput(e, 'nome', { placeholder: 'es. Keplero' })),
            field('Accanto al nome (facoltativo)', textInput(e, 'altro', { placeholder: 'es. (Johannes Kepler)' })),
            field('Luoghi e anni', textInput(e, 'date', { placeholder: 'es. Weil der Stadt, 1571 – Ratisbona, 1630' }))),
          el('div', { class: 'ed-photo' }, circle,
            imagePicker(e.foto ? 'Cambia foto…' : 'Scegli foto…', PHOTO_SIZE, true, function (url) {
              e.foto = url;
              e.zoom = 1;
              e.fx = e.fy = 50;
              restructure();
            }))),
        e.foto ? el('div', { class: 'ed-cols' }, sl('Ingrandimento', 'zoom', 1, 3, 0.05), sl('Posizione orizzontale', 'fx', 0, 100, 1),
          sl('Posizione verticale', 'fy', 0, 100, 1)) : null,
        field('Testo', textInput(e, 'testo', { multi: true, rows: 3 }), AIUTO_TESTO),
        field('Lato', side),
        bioPart(e)
      ];
    }
  };
  // Scelta della biografia del matematico: una già presente, una nuova, o nessuna.
  function bioPart(e) {
    var box = el('div', { class: 'ed-bio' });
    var sel = el('select', { class: 'ed-in' });
    var mine = Object.keys(doc.biografie);
    var known = Object.keys(GEO.BIO).filter(function (k) {
      return mine.indexOf(k) < 0;
    }).sort(function (a, b) {
      return GEO.BIO[a].n.localeCompare(GEO.BIO[b].n);
    });
    add(sel, [
      el('option', { value: '', text: 'Nessuna biografia (ritratto non cliccabile)' }),
      el('option', { value: '+', text: '+ Scrivi una nuova biografia' }),
      mine.length ? el('optgroup', { label: 'Scritte in questo approfondimento' }, mine.map(function (k) {
        return el('option', { value: k, text: doc.biografie[k].nome || k });
      })) : null,
      el('optgroup', { label: 'Già presenti nel sito' }, known.map(function (k) {
        return el('option', { value: k, text: GEO.BIO[k].n });
      }))
    ]);
    sel.value = e.bio || '';
    var fill = function () {
      box.innerHTML = '';
      add(box, field('Biografia (si apre cliccando sul ritratto)', sel));
      var b = doc.biografie[e.bio];
      if (!b) {
        return;
      }
      var sources = el('textarea', { class: 'ed-in', rows: 2, value: (b.fonti || []).map(function (f) {
        return f[0] + ' | ' + f[1];
      }).join('\n') });
      sources.addEventListener('input', function () {
        b.fonti = sources.value.split('\n').map(function (l) {
          var p = l.split('|');
          return p.length > 1 ? [p[0].trim(), p.slice(1).join('|').trim()] : [l.trim(), l.trim()];
        }).filter(function (f) {
          return f[1];
        });
        changed();
      });
      add(box, el('div', { class: 'ed-sub' },
        field('Nome completo', textInput(b, 'nome')),
        field('Risultati principali (poche righe, senza date di nascita e morte)', textInput(b, 'testo', { multi: true, rows: 4 }),
          'Puoi usare **grassetto** e *corsivo*.'),
        field('Campi della matematica', textInput(b, 'campi', { placeholder: 'es. astronomia, geometria' })),
        field('Fonti, una per riga: nome | indirizzo', sources, 'es. Wikipedia: Keplero | https://it.wikipedia.org/wiki/Keplero')));
    };
    sel.addEventListener('change', function () {
      if (sel.value === '+') {
        var key = slugify(e.nome || 'matematico');
        for (var i = 2; doc.biografie[key] || GEO.BIO[key]; i++) {
          key = slugify(e.nome || 'matematico') + '-' + i;
        }
        doc.biografie[key] = { nome: e.nome, testo: '', campi: '', fonti: [] };
        e.bio = key;
        restructure();
        return;
      }
      e.bio = sel.value;
      fill();
      changed();
    });
    fill();
    return box;
  }

  /* ======================================================================
     8. SALVATAGGIO
     ====================================================================== */
  // Controlli minimi prima di salvare.
  function check() {
    if (!String(doc.titolo || '').trim()) {
      throw new Error('Manca il titolo.');
    }
    if (!doc.slug) {
      doc.slug = freeSlug(doc.titolo);
    }
  }
  // Le biografie scritte qui ma non usate da nessun matematico non si salvano.
  function dropUnusedBios(d) {
    var used = {};
    d.schermate.forEach(function (s) {
      s.elementi.forEach(function (e) {
        if (e.bio) {
          used[e.bio] = true;
        }
      });
    });
    Object.keys(d.biografie || {}).forEach(function (k) {
      if (!used[k]) {
        delete d.biografie[k];
      }
    });
  }
  // Bozza: tutto (immagini comprese) cifrato in privato/bozze/NOME.json.
  function saveDraft() {
    try {
      check();
    } catch (err) {
      showError(err);
      return;
    }
    dropUnusedBios(doc);
    status('Salvo la bozza…');
    encrypt(doc).then(function (box) {
      return commit([{ path: DRAFTS + doc.slug + '.json', text: JSON.stringify(box) }], 'Bozza: ' + doc.titolo);
    }).then(function () {
      dirty = false;
      status('Bozza salvata.');
    }, showError);
  }
  // Immagini e ritratti del documento: [{ obj, prop }] per ogni immagine presente.
  function imageSlots(d) {
    var out = [];
    d.schermate.forEach(function (s) {
      s.elementi.forEach(function (e) {
        if (e.tipo === 'immagine' && e.src) {
          out.push({ obj: e, prop: 'src' });
        }
        if (e.tipo === 'matematico' && e.foto) {
          out.push({ obj: e, prop: 'foto' });
        }
      });
    });
    return out;
  }
  // Pubblica: le immagini nuove diventano file in contenuti/immagini/, il documento va in
  // contenuti/NOME.json, l'elenco si aggiorna e l'eventuale bozza si cancella. Tutto in un'unica
  // modifica del repository.
  function publish() {
    try {
      check();
    } catch (err) {
      showError(err);
      return;
    }
    ask('Pubblicare «' + doc.titolo + '» sul sito? Sarà visibile a tutti.', 'Pubblica').then(function (yes) {
      if (!yes) {
        return;
      }
      status('Pubblico…');
      var pub = copy(doc);
      dropUnusedBios(pub);
      delete pub.pubblicato;
      var files = [];
      var used = {};
      var n = 0;
      // le immagini già pubblicate restano dove sono: i nomi nuovi non devono coincidere
      imageSlots(pub).forEach(function (slot) {
        used[slot.obj[slot.prop]] = true;
      });
      imageSlots(pub).forEach(function (slot) {
        var url = slot.obj[slot.prop];
        var m = /^data:image\/(\w+);base64,(.*)$/.exec(url);
        if (m) {
          var path;
          do {
            path = IMAGES + pub.slug + '-' + (++n) + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
          } while (used[path]);
          files.push({ path: path, b64: m[2] });
          slot.obj[slot.prop] = path;
        }
        used[slot.obj[slot.prop]] = true;
      });
      var slug = pub.slug;
      delete pub.slug;
      Promise.all([readJson(LIST_FILE), readJson(PUBLISHED + slug + '.json'), loadDrafts()]).then(function (r) {
        var list = r[0] || { approfondimenti: [] };
        if (list.approfondimenti.indexOf(slug) < 0) {
          list.approfondimenti.push(slug);
        }
        // immagini della versione precedente che non servono più
        if (r[1]) {
          imageSlots(r[1]).forEach(function (slot) {
            var p = slot.obj[slot.prop];
            if (p.indexOf(IMAGES) === 0 && !used[p]) {
              files.push({ path: p, remove: true });
            }
          });
        }
        files.push({ path: PUBLISHED + slug + '.json', text: JSON.stringify(pub, null, 2) + '\n' });
        files.push({ path: LIST_FILE, text: JSON.stringify(list, null, 2) + '\n' });
        var hasDraft = drafts.some(function (d) {
          return d.doc.slug === slug;
        });
        if (hasDraft) {
          files.push({ path: DRAFTS + slug + '.json', remove: true });
        }
        return commit(files, 'Pubblica: ' + doc.titolo);
      }).then(function () {
        doc = pub;
        doc.slug = slug;
        doc.pubblicato = true;
        dirty = false;
        status('Pubblicato! Il sito si aggiorna in uno o due minuti: poi ricarica la pagina.');
      }, showError);
    });
  }
  // Toglie dal sito: le immagini tornano dentro il documento, che diventa una bozza cifrata.
  function unpublish(p) {
    status('Tolgo dal sito…');
    var d = copy(p.doc);
    var files = [];
    return Promise.all(imageSlots(d).map(function (slot) {
      var path = slot.obj[slot.prop];
      if (path.indexOf(IMAGES) !== 0) {
        return null;
      }
      return readFile(path, true).then(function (buf) {
        if (!buf) {
          return;
        }
        var ext = path.split('.').pop();
        var mime = ext === 'jpg' ? 'jpeg' : ext;
        slot.obj[slot.prop] = 'data:image/' + mime + ';base64,' + bytesToB64(new Uint8Array(buf));
        files.push({ path: path, remove: true });
      });
    })).then(function () {
      d.slug = p.slug;
      return Promise.all([readJson(LIST_FILE), encrypt(d)]);
    }).then(function (r) {
      var list = r[0] || { approfondimenti: [] };
      list.approfondimenti = list.approfondimenti.filter(function (s) {
        return s !== p.slug;
      });
      files.push({ path: PUBLISHED + p.slug + '.json', remove: true });
      files.push({ path: LIST_FILE, text: JSON.stringify(list, null, 2) + '\n' });
      files.push({ path: DRAFTS + p.slug + '.json', text: JSON.stringify(r[1]) });
      return commit(files, 'Tolto dal sito: ' + p.doc.titolo);
    });
  }

  window.EDITOR = { apri: open };
})();

'use strict';
/* Speditions-Anfragen: Oberfläche. Spricht nur mit dem lokalen Server (server.ps1). */

/* ---------- Konstanten ---------- */
const TOKEN = (document.querySelector('meta[name="tool-token"]') || {}).content || '';
const VERLADUNG = ['lose (Schüttgut)', 'Big Bags', 'Säcke auf Paletten', 'Paletten', 'Sonstiges'];
const FAHRZEUGE = ['Spedition soll vorschlagen', 'Kipper oder Schubboden', 'Sattelkipper oder Muldenkipper', 'Schubboden (Walking Floor)', 'Silofahrzeug', 'Planen-Sattelzug'];
const ANFORDERUNGEN = [
  { id: 'bio', kurz: 'Bio', text: 'Bio-Ware: nur gereinigte, trockene Fahrzeuge (Reinigungsnachweis, letzte Vorladungen)' },
  { id: 'gmp', kurz: 'GMP+', text: 'GMP+ (Futtermitteltransport)' },
  { id: 'qs', kurz: 'QS', text: 'QS' },
  { id: 'plane', kurz: 'mit Plane', text: 'Ware abgedeckt transportieren (Plane)' },
];
const RADIEN = [30, 50, 80, 120];
const MODELLE = { opus: 'Opus (gründlich, empfohlen)', sonnet: 'Sonnet (schneller, braucht weniger Kontingent)' };
// Neutral template. The personal signature for a computer comes with its first installation (vorlagen/einstellungen-start.json).
const SIGNATUR_VORLAGE = 'Vorname Nachname\nFirma\nTelefon: \nE-Mail: ';
const ANPASSEN_WUNSCH = 'Passe die Mail an die aktuellen Auftragsdaten oben an (Ware, Menge, Lade- und Entladestelle mit PLZ, Zeitraum, Fahrzeug, Anforderungen, Hinweise). Ändere nur die Stellen, die sich dadurch ändern. Alles andere bleibt wörtlich stehen, auch zusätzliche Fragen, die Zahl der Ladungen und die Bitte um Zertifikate, solange es den neuen Auftragsdaten nicht widerspricht.';

const PLZ_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['eingegeben', 'ort', 'richtige_plz', 'passt', 'hinweis'],
  properties: { eingegeben: { type: 'string' }, ort: { type: 'string' }, richtige_plz: { type: 'string' }, passt: { type: 'boolean' }, hinweis: { type: 'string' } },
};
const SPED_FIELDS = ['name', 'adresse', 'plz', 'ort', 'entfernung_km', 'passt_weil', 'fahrzeuge', 'zertifikate', 'telefon', 'email', 'email_von_eigener_webseite', 'quelle', 'webseite', 'hinweis'];
const SCHEMA_RECHERCHE = {
  type: 'object', additionalProperties: false, required: ['plz_pruefung', 'speditionen', 'mail', 'zusammenfassung'],
  properties: {
    plz_pruefung: { type: 'object', additionalProperties: false, required: ['ladestelle', 'entladestelle'], properties: { ladestelle: PLZ_SCHEMA, entladestelle: PLZ_SCHEMA } },
    speditionen: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: SPED_FIELDS,
        properties: Object.fromEntries(SPED_FIELDS.map((f) => [f, { type: f === 'entfernung_km' ? 'number' : f === 'email_von_eigener_webseite' ? 'boolean' : 'string' }])),
      },
    },
    mail: { type: 'object', additionalProperties: false, required: ['betreff', 'text'], properties: { betreff: { type: 'string' }, text: { type: 'string' } } },
    zusammenfassung: { type: 'string' },
  },
};
const SCHEMA_MAIL = { type: 'object', additionalProperties: false, required: ['betreff', 'text'], properties: { betreff: { type: 'string' }, text: { type: 'string' } } };

/* ---------- Helfer ---------- */
const main = document.getElementById('main');
const S = { status: null, settings: null, prompts: {}, job: null, cleanup: [] };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nowIso = () => new Date().toISOString();
const pad = (n) => String(n).padStart(2, '0');
const byId = (id) => document.getElementById(id);
const plzValid = (p) => /^\d{5}$/.test(String(p || '').trim());
const emailOk = (e) => /^[^@\s;,<>"]+@[^@\s;,<>"]+\.[^@\s;,<>"]+$/.test(String(e || '').trim());

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())} Uhr`;
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? `${m}:${pad(s)} Min.` : `${s} Sek.`;
}
function slug(s) {
  return String(s || '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
}
function rid(n) { return Array.from(crypto.getRandomValues(new Uint8Array(n || 3)), (b) => b.toString(16).padStart(2, '0')).join(''); }
function fill(tpl, vars) { return String(tpl).replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : '')); }
function safeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  return u;
}
function shortUrl(u) {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname !== '/' ? x.pathname : ''); } catch (e) { return String(u || ''); }
}

let toastTimer = null;
function toast(msg, err) {
  const t = byId('toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), err ? 7000 : 3500);
}
function showModal(html) { byId('modalBox').innerHTML = html; byId('modal').classList.remove('hidden'); }
function hideModal() { byId('modal').classList.add('hidden'); }
function confirmBox(title, text, yes, no) {
  return new Promise((resolve) => {
    showModal(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="actions"><button class="btn primary" id="cYes">${esc(yes)}</button><button class="btn" id="cNo">${esc(no || 'Abbrechen')}</button></div>`);
    byId('cYes').onclick = () => { hideModal(); resolve(true); };
    byId('cNo').onclick = () => { hideModal(); resolve(false); };
  });
}

/* ---------- Server ---------- */
async function api(path, body) {
  const opt = { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Tool-Token': TOKEN } };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json; charset=utf-8';
    opt.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  let r;
  try { r = await fetch(path, opt); } catch (e) {
    throw new Error('Das Tool im Hintergrund antwortet nicht. Bitte "Speditions-Anfragen starten" noch einmal doppelklicken.');
  }
  const t = await r.text();
  let d = {};
  try { d = t ? JSON.parse(t) : {}; } catch (e) { d = { fehler: t }; }
  if (r.status === 403 && d.fehler === 'TOKEN') {
    // The tool was restarted in the background: this page still has the old key. Reload once to get the new one.
    const last = Number(sessionStorage.getItem('neuGeladen') || 0);
    if (Date.now() - last > 15000) {
      sessionStorage.setItem('neuGeladen', String(Date.now()));
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      location.reload();
    }
    throw new Error('Das Tool wurde neu gestartet. Bitte die Seite neu laden (Taste F5).');
  }
  if (!r.ok) throw new Error(d.fehler || ('Fehler ' + r.status));
  return d;
}

function defaults(s) {
  s = s || {};
  return {
    signatur: typeof s.signatur === 'string' ? s.signatur : SIGNATUR_VORLAGE,
    email: s.email || '',
    mailWeg: s.mailWeg || '',
    testmodus: !!s.testmodus,
    modell: s.modell || 'opus',
    claudePfad: s.claudePfad || '',
    msClientId: s.msClientId || '',
    wunschAn: s.wunschAn || '',
    eingerichtet: !!s.eingerichtet,
    // guided setup: '' = not decided yet, 'offen' = not finished, 'fertig' = finished
    einrichtung: s.einrichtung === 'offen' || s.einrichtung === 'fertig' ? s.einrichtung : '',
    testmailOk: s.testmailOk || '',
    claudeOk: s.claudeOk || '',
  };
}
async function saveSettings() { await api('/api/settings', S.settings); }
function sigOk() {
  const t = String(S.settings.signatur || '').trim();
  return t.length >= 5 && !/^[^\n:]{1,20}:\s*$/m.test(t) && !/Vorname Nachname/.test(t);
}

/* ---------- Aufträge ---------- */
function normalizeJob(j) {
  j.auftrag = j.auftrag || {};
  j.auftrag.von = j.auftrag.von || { plz: '', ort: '', adresse: '' };
  j.auftrag.nach = j.auftrag.nach || { plz: '', ort: '', adresse: '' };
  j.auftrag.anforderungen = Array.isArray(j.auftrag.anforderungen) ? j.auftrag.anforderungen : [];
  j.speditionen = Array.isArray(j.speditionen) ? j.speditionen : [];
  j.versand = Array.isArray(j.versand) ? j.versand : [];
  j.mail = j.mail || { betreff: '', text: '' };
  j.mail.betreff = j.mail.betreff || '';
  j.mail.text = j.mail.text || '';
  j.mail_verlauf = Array.isArray(j.mail_verlauf) ? j.mail_verlauf : [];
  j.plz_korrektur = j.plz_korrektur || {};
  return j;
}
async function loadJob(id) {
  try { return normalizeJob(await api('/api/job?id=' + encodeURIComponent(id))); } catch (e) { toast(e.message, true); return null; }
}
let saveTimer = null;
let saveJobRef = null;
async function saveJob(job) {
  clearTimeout(saveTimer);
  saveTimer = null;
  job.geaendert = nowIso();
  await api('/api/job', JSON.stringify(job, null, 1));
}
function saveJobSoon(job) {
  clearTimeout(saveTimer);
  saveJobRef = job;
  saveTimer = setTimeout(() => { saveTimer = null; saveJob(job).catch((e) => toast('Speichern hat nicht geklappt: ' + e.message, true)); }, 700);
}
window.addEventListener('pagehide', () => {
  if (saveTimer && saveJobRef) {
    saveJobRef.geaendert = nowIso();
    fetch('/api/job', { method: 'POST', keepalive: true, headers: { 'X-Tool-Token': TOKEN, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(saveJobRef) }).catch(() => {});
  }
});

function newJob(a) {
  const d = new Date();
  const id = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${slug(a.von.ort)}-${slug(a.nach.ort)}-${rid(2)}`.replace(/-+/g, '-');
  return normalizeJob({ id, erstellt: nowIso(), geaendert: nowIso(), status: 'neu', auftrag: a });
}
function anfKurz(a) { return a.anforderungen.map((id) => (ANFORDERUNGEN.find((x) => x.id === id) || {}).kurz).filter(Boolean).join(', '); }
function adresse(x) { return [x.adresse, [x.plz, x.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '); }
function auftragVars(a) {
  return {
    ware: a.ware, menge: a.menge, verladung: a.verladung, von: adresse(a.von), nach: adresse(a.nach),
    von_plz: a.von.plz, von_ort: a.von.ort, nach_plz: a.nach.plz, nach_ort: a.nach.ort,
    zeitraum: a.zeitraum || 'noch offen', fahrzeug: a.fahrzeug || FAHRZEUGE[0],
    anforderungen: a.anforderungen.length ? a.anforderungen.map((id) => (ANFORDERUNGEN.find((x) => x.id === id) || {}).text).filter(Boolean).join('; ') : 'keine besonderen',
    hinweise: a.hinweise || 'keine', radius: String(a.radius || 50),
  };
}

/* ---------- Navigation ---------- */
function onLeave(fn) { S.cleanup.push(fn); }
function leave() { while (S.cleanup.length) { try { S.cleanup.pop()(); } catch (e) { /* weiter */ } } }
function setNav(p) {
  document.querySelectorAll('.navlink').forEach((a) => {
    const h = a.getAttribute('href');
    a.classList.toggle('active', (p === 'neu' && h === '#/neu') || (p === 'einstellungen' && h === '#/einstellungen') || ((p === '' || p === 'auftrag') && h === '#/'));
  });
}
async function route() {
  leave();
  hideModal();
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  setNav(parts[0]);
  window.scrollTo(0, 0);
  try {
    if (parts[0] === 'neu') return renderForm(null);
    if (parts[0] === 'einstellungen') return await renderSettings();
    if (parts[0] === 'einrichtung') return await renderSetup(Number(parts[1]) || 0);
    if (parts[0] === 'auftrag' && parts[1]) {
      const job = await loadJob(decodeURIComponent(parts[1]));
      if (!job) { location.hash = '#/'; return; }
      if (parts[2] === 'bearbeiten') return renderForm(job);
      return renderJob(job);
    }
    return await renderStart();
  } catch (e) {
    main.innerHTML = `<div class="notice err"><b>Fehler:</b> ${esc(e.message)}</div>`;
  }
}
function rerender(job) { leave(); renderJob(job); }

/* ---------- Updates und Wünsche ---------- */
function updateFehler(m) {
  m = String(m || '');
  if (/ERST_SUCHE_ABWARTEN/.test(m)) return 'Bitte warten, bis die laufende Suche fertig ist. Danach noch einmal versuchen.';
  if (/SIGNATUR|PRUEFSUMME|PAKET|FALSCHES_PROGRAMM|VERSION_PASST|VERSION_UNGUELTIG|ADRESSE_UNGUELTIG/.test(m)) return 'Die neue Version ließ sich nicht prüfen. Sie wird deshalb nicht installiert.';
  if (/UPDATE_NICHT_VERFUEGBAR/.test(m)) return 'In dieser Installation fehlt die Update-Funktion. Bitte Alex Bescheid geben.';
  return 'Der Update-Server ist gerade nicht erreichbar. Bitte später noch einmal versuchen.';
}
function notizenHtml(list) {
  const l = (list || []).filter(Boolean);
  return l.length ? `<ul class="neu">${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
}
function updateNoticeHtml(u) {
  if (!u) return '';
  const h = u.hinweis;
  if (h && h.art === 'neu') return `<div class="notice ok" id="updHinweis"><b>Das Tool wurde aktualisiert</b> auf Version ${esc(h.nach)}.${notizenHtml(h.notizen)}<div class="actions"><button class="btn" id="updOk">Verstanden</button></div></div>`;
  if (h && h.art === 'fehler') return `<div class="notice warn" id="updHinweis"><b>Ein Update hat nicht geklappt.</b> Version ${esc(h.version)} ließ sich nicht starten. Das Tool läuft weiter mit Version ${esc(h.nach)}, Ihre Aufträge sind unverändert.<div class="actions"><button class="btn" id="updMelden">Alex Bescheid geben</button><button class="btn" id="updOk">Verstanden</button></div></div>`;
  if (h && h.art === 'zurueck') return `<div class="notice info" id="updHinweis">Sie nutzen wieder Version ${esc(h.nach)}. Die neuere Version wird nicht mehr von selbst installiert.<div class="actions"><button class="btn" id="updOk">Verstanden</button></div></div>`;
  if (h && h.art === 'nichtGeladen') return `<div class="notice warn" id="updHinweis">Die neue Version ließ sich gerade nicht laden. Das Tool läuft weiter mit Version ${esc(h.nach)}. Bitte später noch einmal versuchen.<div class="actions"><button class="btn" id="updOk">Verstanden</button></div></div>`;
  if (u.verfuegbar) return `<div class="notice info"><b>Eine neue Version ist da (${esc(u.verfuegbar)}).</b>${notizenHtml(u.notizen)}<div class="actions"><button class="btn primary" id="updJetzt">Jetzt aktualisieren</button><span class="small muted">dauert nur einen Moment, Ihre Aufträge bleiben erhalten</span></div></div>`;
  return '';
}
// The update part of the settings page.
function updateBoxHtml(u, frisch) {
  if (!u || !u.aktiv) return '<p class="small muted">In dieser Installation fehlt die Update-Funktion. Bitte Alex Bescheid geben.</p>';
  if (u.verfuegbar) return `<div class="notice info"><b>Version ${esc(u.verfuegbar)} ist da.</b>${notizenHtml(u.notizen)}<div class="actions"><button class="btn primary" id="btnUpdNow">Jetzt aktualisieren</button></div></div>`;
  if (u.pruefFehler) return `<p class="small"${frisch ? ' style="color:var(--red)"' : ''}>${esc(updateFehler(u.pruefFehler))}</p>`;
  if (u.geprueft) return '<p class="small" style="color:var(--green-dark);font-weight:700">Sie haben die neueste Version.</p>';
  return '';
}
function bindUpdateNotice(u) {
  const ok = byId('updOk');
  if (ok) {
    ok.onclick = async () => {
      await api('/api/update/hinweis-weg', {}).catch(() => {});
      if (S.status && S.status.update) S.status.update.hinweis = null;
      const n = byId('updHinweis');
      if (n) n.remove();
    };
  }
  const m = byId('updMelden');
  if (m) m.onclick = () => openWunsch(`Das Update auf Version ${u.hinweis.version} hat nicht geklappt.`);
  const j = byId('updJetzt');
  if (j) j.onclick = () => runUpdate(false);
}
async function runUpdate(zurueck) {
  const st = S.status || {};
  const old = (st.update && st.update.version) || st.version || '';
  try { await api('/api/update/installieren', { zurueck: !!zurueck }); } catch (e) { toast(updateFehler(e.message), true); return; }
  showModal(`<h2>${zurueck ? 'Die vorherige Version wird eingerichtet' : 'Die neue Version wird installiert'}</h2>
    <p>Das dauert einen Moment. Die Seite lädt danach von selbst neu. Ihre Aufträge und Einstellungen bleiben erhalten.</p>
    <div class="actions" style="justify-content:center;margin-top:1rem"><span class="spin"></span></div>`);
  const started = Date.now();
  let down = false;
  while (Date.now() - started < 150000) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const r = await fetch('/api/ping', { cache: 'no-store' });
      const d = await r.json();
      if (down || d.version !== old) {
        // Back to the start page: that is where the notice about the update shows.
        history.replaceState(null, '', '/#/');
        location.reload();
        return;
      }
    } catch (e) { down = true; }
  }
  showModal('<h2>Das dauert zu lange</h2><p>Bitte das Tool über „Speditions-Anfragen“ auf dem Desktop neu starten.</p><div class="actions"><button class="btn" id="cNo">Schließen</button></div>');
  byId('cNo').onclick = hideModal;
}
function openWunsch(vorlage) {
  const s = S.settings || {};
  showModal(`<h2>Wunsch oder Problem an Alex</h2>
    <p class="muted">Schreiben Sie, was besser werden soll oder was nicht geklappt hat. Alex bekommt es als E-Mail.</p>
    <label>Ihre Nachricht<textarea id="wText" rows="6">${esc(vorlage || '')}</textarea></label>
    <label>E-Mail-Adresse von Alex<input id="wAn" type="email" value="${esc(s.wunschAn || '')}" placeholder="name@beispiel.de"></label>
    <div class="checks"><label><input type="checkbox" id="wLog" checked><span>Technische Angaben mitschicken (Version und die letzten Einträge im Protokoll). Das hilft Alex, wenn etwas nicht geklappt hat.</span></label></div>
    <div class="actions"><button class="btn primary" id="wSend">An Alex senden</button><button class="btn" id="wNo">Abbrechen</button></div>
    <div id="wRes" class="small" style="margin-top:.7rem"></div>`);
  byId('wNo').onclick = hideModal;
  byId('wText').focus();
  byId('wAn').addEventListener('input', (e) => e.target.classList.remove('bad'));
  byId('wSend').onclick = async () => {
    const text = byId('wText').value.trim();
    const an = byId('wAn').value.trim();
    const res = byId('wRes');
    if (!text) { res.innerHTML = '<span style="color:var(--red)">Bitte zuerst Ihre Nachricht schreiben.</span>'; return; }
    if (!emailOk(an)) { res.innerHTML = '<span style="color:var(--red)">Bitte die E-Mail-Adresse von Alex eintragen.</span>'; byId('wAn').classList.add('bad'); return; }
    if (S.settings && S.settings.wunschAn !== an) { S.settings.wunschAn = an; saveSettings().catch(() => {}); }
    const btn = byId('wSend');
    btn.disabled = true;
    res.innerHTML = '<span class="muted">wird gesendet …</span>';
    try {
      const r = await api('/api/wunsch', { an, text, protokoll: byId('wLog').checked });
      if (!r.ok) throw new Error(r.fehler);
      res.innerHTML = `<span style="color:var(--green-dark);font-weight:700">${r.weg === 'probe' ? 'Im Probebetrieb abgelegt, nicht gesendet.' : 'Gesendet. Alex meldet sich bei Ihnen.'}</span>`;
      setTimeout(hideModal, 2500);
    } catch (e) {
      btn.disabled = false;
      const mailto = `mailto:${an}?subject=${encodeURIComponent('Speditions-Tool: Wunsch oder Problem')}&body=${encodeURIComponent(text)}`;
      res.innerHTML = `<span style="color:var(--red)">${esc(mailError(e.message))}</span> <a href="${esc(mailto)}">Stattdessen im Mailprogramm öffnen</a>`;
    }
  };
}

/* ---------- Geführte Einrichtung ---------- */
const WZ_SCHRITTE = ['Ihre Angaben', 'E-Mail-Versand', 'Claude'];

// Reads or sets a line like "Telefon: 0911 123456" in the signature. An empty value removes the line.
function sigWert(sig, label) {
  const m = String(sig || '').match(new RegExp('^[ \\t]*' + label + '[ \\t]*:[ \\t]*(.*)$', 'im'));
  return m ? m[1].trim() : '';
}
function sigSetzen(sig, label, wert) {
  const lines = String(sig || '').replace(/\r/g, '').split('\n');
  const re = new RegExp('^[ \\t]*' + label + '[ \\t]*:', 'i');
  const i = lines.findIndex((l) => re.test(l));
  wert = String(wert || '').trim();
  if (!wert) {
    if (i >= 0) lines.splice(i, 1);
    return lines.join('\n');
  }
  const zeile = label + ': ' + wert;
  if (i >= 0) { lines[i] = zeile; return lines.join('\n'); }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const j = label === 'Telefon' ? lines.findIndex((l) => /^[ \t]*E-Mail[ \t]*:/i.test(l)) : -1;
  if (j >= 0) lines.splice(j, 0, zeile); else lines.push(zeile);
  return lines.join('\n');
}
function wzErledigt(k) {
  const s = S.settings;
  if (k === 1) return emailOk(s.email) && sigOk();
  if (k === 2) return !!s.testmailOk;
  if (k === 3) return !!s.claudeOk;
  return false;
}
function wzErsterOffen() {
  for (let k = 1; k <= 3; k++) if (!wzErledigt(k)) return k;
  return 4;
}
function wzGeheZu(k) { location.hash = '#/einrichtung/' + k; }

async function renderSetup(n) {
  const st = await api('/api/status');
  S.status = st;
  const s = S.settings;
  if (s.einrichtung !== 'fertig' && s.einrichtung !== 'offen') { s.einrichtung = 'offen'; saveSettings().catch(() => {}); }
  const erster = wzErsterOffen();
  if (!n || (n > erster && !(n === 4 && s.einrichtung === 'fertig'))) n = erster;
  const kopf = n === 4 ? '' : `<ol class="wz-steps">${WZ_SCHRITTE.map((t, i) => {
    const k = i + 1;
    const fertig = wzErledigt(k);
    const cls = k === n ? 'cur' : fertig ? 'done' : '';
    const darf = k === n || fertig || k <= erster;
    return `<li class="${cls}"><button type="button" data-wz="${k}"${darf ? '' : ' disabled'}><span class="step">${fertig && k !== n ? '✓' : k}</span>${esc(t)}</button></li>`;
  }).join('')}</ol>`;
  main.innerHTML = `
    <div class="wz">
      <h1>Einrichtung</h1>
      ${n === 4 ? '' : '<p class="muted">Drei kurze Schritte. Das Tool prüft jeden Schritt selbst und sagt Ihnen, was zu tun ist.</p>'}
      ${kopf}
      <section class="card" id="wzBody"></section>
      ${n === 4 ? '' : '<p class="small"><button type="button" class="linkbtn" id="wzSpaeter">Später einrichten</button></p>'}
    </div>`;
  const box = byId('wzBody');
  if (n === 1) wzAngaben(box);
  else if (n === 2) wzMail(box);
  else if (n === 3) wzClaude(box);
  else wzFertig(box);
  main.querySelectorAll('[data-wz]').forEach((b) => { b.onclick = () => wzGeheZu(b.dataset.wz); });
  const sp = byId('wzSpaeter');
  if (sp) sp.onclick = () => { sessionStorage.setItem('einrichtungSpaeter', '1'); location.hash = '#/'; };
}

function wzAngaben(box) {
  const s = S.settings;
  const vorlage = /Vorname Nachname/.test(s.signatur) || String(s.signatur || '').trim().length < 5;
  const mailVorher = s.email;
  const mail0 = s.email || sigWert(s.signatur, 'E-Mail');
  const tel0 = sigWert(s.signatur, 'Telefon');
  let sig = sigSetzen(sigSetzen(s.signatur, 'Telefon', tel0), 'E-Mail', mail0);
  box.innerHTML = `
    <h2><span class="step">1</span>Ihre Angaben</h2>
    <p>Diese Angaben stehen unter jeder Anfrage, damit die Speditionen Sie erreichen.</p>
    <label>Ihre E-Mail-Adresse<input id="wzMail" type="email" value="${esc(mail0)}" placeholder="vorname.nachname@firma.de" autocomplete="email"></label>
    <label>Ihre Telefonnummer <span class="hint">(für Rückfragen, darf auch leer bleiben)</span><input id="wzTel" type="text" value="${esc(tel0)}" placeholder="z. B. 0911 123456" autocomplete="tel"></label>
    <div class="sig"><span class="lbl">So steht es unter jeder Anfrage:</span><pre id="wzSigPrev"></pre></div>
    <p class="small${vorlage ? ' hidden' : ''}" id="wzSigLinkP"><button type="button" class="linkbtn" id="wzSigLink">Name oder Firma ändern</button></p>
    <label id="wzSigBox"${vorlage ? '' : ' class="hidden"'}>Signatur <span class="hint">(${vorlage ? 'bitte Ihren Namen und Ihre Firma eintragen' : 'hier können Sie alles ändern'})</span><textarea id="wzSig" rows="6"></textarea></label>
    <div id="wzErr" class="formerr"></div>
    <div class="actions"><button class="btn primary big" id="wzWeiter">Weiter</button></div>`;
  const mail = byId('wzMail');
  const tel = byId('wzTel');
  const ta = byId('wzSig');
  const zeigen = () => {
    byId('wzSigPrev').textContent = sig.trim() || '(noch leer)';
    if (document.activeElement !== ta) ta.value = sig;
  };
  const sigAuf = () => { byId('wzSigBox').classList.remove('hidden'); byId('wzSigLinkP').classList.add('hidden'); };
  zeigen();
  let t = null;
  const merken = () => {
    s.signatur = sig;
    s.email = mail.value.trim();
    clearTimeout(t);
    t = setTimeout(() => { t = null; saveSettings().catch(() => {}); }, 500);
  };
  onLeave(() => { if (t) { clearTimeout(t); saveSettings().catch(() => {}); } });
  mail.addEventListener('input', () => {
    mail.classList.remove('bad');
    sig = sigSetzen(sig, 'E-Mail', mail.value.trim());
    zeigen();
    merken();
  });
  tel.addEventListener('input', () => { sig = sigSetzen(sig, 'Telefon', tel.value); zeigen(); merken(); });
  ta.addEventListener('input', () => {
    sig = ta.value;
    tel.value = sigWert(sig, 'Telefon');
    zeigen();
    merken();
  });
  byId('wzSigLink').onclick = () => { sigAuf(); ta.focus(); };
  byId('wzWeiter').onclick = async () => {
    const err = byId('wzErr');
    err.textContent = '';
    s.email = mail.value.trim();
    s.signatur = sig;
    if (!emailOk(s.email)) {
      err.textContent = 'Bitte Ihre E-Mail-Adresse eintragen, zum Beispiel vorname.nachname@firma.de.';
      mail.classList.add('bad');
      mail.focus();
      return;
    }
    if (!sigOk()) {
      sigAuf();
      err.textContent = /Vorname Nachname/.test(sig)
        ? 'Bitte in der Signatur Ihren Namen und Ihre Firma eintragen.'
        : 'In der Signatur steht noch eine Zeile mit Doppelpunkt, aber ohne Angabe dahinter. Bitte ausfüllen oder die Zeile löschen.';
      ta.focus();
      return;
    }
    if (s.email !== mailVorher) s.testmailOk = '';
    clearTimeout(t);
    t = null;
    try { await saveSettings(); } catch (e) { err.textContent = 'Speichern hat nicht geklappt: ' + e.message; return; }
    wzGeheZu(2);
  };
  if (!mail.value) mail.focus();
}

function wzMail(box) {
  const st = S.status || {};
  const s = S.settings;
  const o = st.outlook || {};
  const ms = st.microsoft || {};
  const outlookDa = !!(st.windows && o.klassisch);
  let weg = s.mailWeg === 'outlook' || s.mailWeg === 'microsoft' ? s.mailWeg : (st.mailWeg === 'outlook' ? 'outlook' : 'microsoft');
  if (weg === 'outlook' && st.windows && !o.klassisch) weg = 'microsoft';
  if (s.mailWeg !== weg) { s.mailWeg = weg; s.testmailOk = ''; saveSettings().catch(() => {}); }
  const bereit = weg === 'outlook' || ms.verbunden || st.probe;
  const andererWeg = weg === 'outlook'
    ? 'Lieber über Ihr Microsoft-Konto im Browser senden'
    : (outlookDa ? 'Lieber das Outlook-Programm auf diesem Laptop nutzen' : '');
  box.innerHTML = `
    <h2><span class="step">2</span>E-Mail-Versand</h2>
    ${st.probe ? '<div class="notice info"><b>Probebetrieb:</b> Die Testmail wird nur als Datei abgelegt, nicht gesendet.</div>' : ''}
    ${weg === 'outlook' ? `
      <p>Ihre Anfragen gehen über <b>Outlook auf diesem Laptop</b>, mit Ihrer gewohnten Absenderadresse. Sie stehen danach in Outlook unter „Gesendete Elemente“, Antworten kommen wie immer in Ihr Postfach.</p>
      ${o.klassisch && !o.profil ? '<div class="notice warn">Outlook ist installiert, aber noch nicht eingerichtet. Bitte Outlook einmal öffnen und Ihr Postfach einrichten. Oder unten den Weg über Ihr Microsoft-Konto wählen.</div>' : ''}
      ${o.neuesOutlook ? '<div class="notice warn">Sie nutzen das neue Outlook. Damit klappt der Versand aus dem Tool oft nicht. Falls die Testmail nicht ankommt, unten den Weg über Ihr Microsoft-Konto wählen.</div>' : ''}` : `
      <p>Ihre Anfragen gehen über <b>Ihr Microsoft-Konto</b>, also aus demselben Postfach wie in Outlook. Sie stehen danach unter „Gesendete Elemente“, Antworten kommen wie immer in Ihr Postfach.</p>
      <div id="wzMs"></div>`}
    <div id="wzTestBox"${bereit ? '' : ' class="hidden"'}>
      <p>Jetzt einmal ausprobieren: Das Tool schickt eine kurze Testmail an <b>${esc(s.email)}</b>.</p>
      <div class="actions"><button class="btn primary big" id="wzTest">Testmail an mich senden</button></div>
      ${weg === 'outlook' ? '<p class="small muted">Outlook öffnet sich dabei vielleicht kurz. Fragt Outlook, ob ein Programm in Ihrem Namen E-Mails senden darf: „Zulassen“ klicken.</p>' : ''}
    </div>
    <div id="wzMailRes"></div>
    ${andererWeg ? `<p class="small"><button type="button" class="linkbtn" id="wzWeg">${esc(andererWeg)}</button></p>` : ''}
    <div class="actions wz-nav"><button type="button" class="btn ghost" data-wz="1">&larr; Zurück</button></div>`;

  const res = byId('wzMailRes');
  const gut = (r) => {
    const probe = r ? r.weg === 'probe' : st.probe;
    res.innerHTML = `<div class="notice ok"><b>✓ ${r ? (probe ? 'Die Testmail wurde als Datei abgelegt.' : 'Die Testmail ist unterwegs.') : 'Die Testmail hat geklappt.'}</b> ${r && !probe ? 'Sie kommt in ein bis zwei Minuten in Ihrem Posteingang an.' : ''}<div class="actions"><button class="btn primary big" id="wzWeiter">Weiter</button></div></div>`;
    byId('wzWeiter').onclick = () => wzGeheZu(3);
  };
  if (s.testmailOk && bereit) gut(null);

  const msBox = byId('wzMs');
  if (msBox) {
    if (ms.verbunden) msBox.innerHTML = `<div class="notice ok"><b>✓ Bei Microsoft angemeldet${ms.konto ? ' als ' + esc(ms.konto) : ''}.</b></div>`;
    else {
      msBox.innerHTML = `
        <p>Dafür melden Sie sich einmal bei Microsoft an:</p>
        <div class="actions"><button class="btn primary big" id="wzMsLogin">Mit Microsoft anmelden</button></div>
        <p class="small muted">Es öffnet sich ein neues Fenster. Dort Ihre Firmen-E-Mail-Adresse wählen und anmelden. Fragt Microsoft nach Berechtigungen: „Akzeptieren“ klicken.</p>
        <div id="wzMsWait"></div>`;
      byId('wzMsLogin').onclick = async () => {
        const btn = byId('wzMsLogin');
        let r;
        try { r = await api('/api/microsoft/login', {}); } catch (e) { toast(e.message, true); return; }
        const win = window.open(r.url, '_blank');
        btn.disabled = true;
        btn.textContent = 'Warte auf die Anmeldung …';
        byId('wzMsWait').innerHTML = `
          <p class="small">${win ? 'Kein neues Fenster zu sehen?' : 'Das Fenster hat sich nicht geöffnet.'} <a href="${esc(r.url)}" target="_blank" rel="noopener">Anmeldeseite hier öffnen</a></p>
          <div class="notice warn small">Zeigt Microsoft „Genehmigung erforderlich“ oder spricht von einem Administrator? Dann muss Ihre Firmen-IT das erst freigeben. ${outlookDa ? 'Bis dahin bitte unten das Outlook-Programm wählen.' : 'Bitte dann Alex Bescheid geben.'}</div>`;
        const started = Date.now();
        const iv = setInterval(async () => {
          if (Date.now() - started > 10 * 60 * 1000) { clearInterval(iv); btn.disabled = false; btn.textContent = 'Mit Microsoft anmelden'; return; }
          try {
            const st2 = await api('/api/status');
            if (st2.microsoft && st2.microsoft.verbunden) {
              clearInterval(iv);
              s.mailWeg = 'microsoft';
              s.testmailOk = '';
              await saveSettings().catch(() => {});
              route();
            }
          } catch (e) { /* weiter warten */ }
        }, 3000);
        onLeave(() => clearInterval(iv));
      };
    }
  }

  const btnT = byId('wzTest');
  btnT.onclick = async () => {
    btnT.disabled = true;
    res.innerHTML = `<p class="muted"><span class="spin sm"></span>Wird gesendet …${weg === 'outlook' ? ' Muss Outlook erst starten, dauert es bis zu einer Minute.' : ''}</p>`;
    try {
      const r = await api('/api/mail/send', { to: s.email, subject: 'Testmail aus dem Speditions-Tool', body: 'Diese Testmail zeigt, dass der Versand aus dem Speditions-Tool funktioniert.\n\n' + String(s.signatur || '').trim() + '\n' });
      if (!r.ok) throw new Error(r.fehler);
      s.testmailOk = nowIso();
      await saveSettings().catch(() => {});
      if (byId('wzMailRes') === res) { btnT.disabled = false; gut(r); }
    } catch (e) {
      if (byId('wzMailRes') !== res) return;
      btnT.disabled = false;
      const text = mailError(e.message).replace(/ in den Einstellungen/g, '');
      res.innerHTML = `<div class="notice err"><b>Das hat nicht geklappt.</b> ${esc(text)}<div class="actions"><button class="btn" id="wzHilfe2">Alex Bescheid geben</button></div></div>`;
      byId('wzHilfe2').onclick = () => openWunsch('Bei der Einrichtung hat die Testmail nicht geklappt (' + wegName(weg) + '). Meldung: ' + text);
    }
  };
  const wegBtn = byId('wzWeg');
  if (wegBtn) {
    wegBtn.onclick = async () => {
      s.mailWeg = weg === 'outlook' ? 'microsoft' : 'outlook';
      s.testmailOk = '';
      await saveSettings().catch(() => {});
      route();
    };
  }
}

// Asks Claude for a one-word answer. Gives { ok, fehler }, or { abgebrochen } when the page was left.
function claudeTesten(model) {
  return new Promise((resolve) => {
    api('/api/claude/start', { kind: 'test', prompt: 'Antworte nur mit dem Wort OK.', model }).then((r) => {
      const live = { searches: 0, fetches: 0, steps: [], result: null };
      let fertig = false;
      const w = watchTask(r.task, {
        onLines: (lines) => lines.forEach((l) => parseEvent(l, live)),
        onDone: (pr) => {
          fertig = true;
          const res = live.result;
          if (res && !res.is_error && /ok/i.test(String(res.result || ''))) resolve({ ok: true });
          else resolve({ ok: false, fehler: `${(res && res.result) || ''} ${pr.stderr || ''}`.trim() });
        },
      });
      onLeave(() => { if (!fertig) { w.stop(); resolve({ ok: false, abgebrochen: true }); } });
    }, (e) => resolve({ ok: false, fehler: e.message }));
  });
}
function claudeFehlerArt(t) {
  t = String(t || '');
  if (/CLAUDE_NICHT_GEFUNDEN/.test(t)) return 'fehlt';
  if (/authenticat|not logged in|log ?in|OAuth|API key|401|unauthori/i.test(t)) return 'anmelden';
  if (/usage limit|rate limit|limit reached|limit will reset|quota|429|overloaded|529/i.test(t)) return 'kontingent';
  if (/model/i.test(t) && /not (found|available|supported)|invalid|access|permission/i.test(t)) return 'modell';
  return 'sonst';
}

function wzClaude(box) {
  box.innerHTML = `
    <h2><span class="step">3</span>Claude</h2>
    <p>Claude sucht für Sie die Speditionen und schreibt die Anfrage. Das Tool prüft jetzt, ob Claude auf diesem Laptop bereit ist.</p>
    <div id="wzClaude"></div>
    <div class="actions wz-nav"><button type="button" class="btn ghost" data-wz="2">&larr; Zurück</button></div>`;
  wzClaudePruefen();
}
function wzClaudeZeigen(html) {
  const b = byId('wzClaude');
  if (!b) return false;
  b.innerHTML = html;
  const again = byId('wzCAgain');
  if (again) again.onclick = () => wzClaudePruefen();
  const trotzdem = byId('wzTrotzdem');
  if (trotzdem) trotzdem.onclick = async () => { S.settings.einrichtung = 'fertig'; await saveSettings().catch(() => {}); wzGeheZu(4); };
  return true;
}
function wzWarte(text) { wzClaudeZeigen(`<p class="muted"><span class="spin sm"></span>${esc(text)}</p>`); }
const WZ_TROTZDEM = '<p class="small"><button type="button" class="linkbtn" id="wzTrotzdem">Trotzdem abschließen und später noch einmal prüfen</button></p>';

async function wzClaudePruefen() {
  wzWarte('Es wird nachgesehen, ob Claude angemeldet ist …');
  let a = { gefunden: true, angemeldet: null };
  try { a = await api('/api/claude/anmeldung'); } catch (e) { /* dann direkt fragen */ }
  if (!byId('wzClaude')) return;
  if (!a.gefunden) return wzClaudeFehlt();
  if (a.angemeldet === false) return wzClaudeLogin();
  wzWarte('Claude wird kurz gefragt. Das dauert etwa 10 bis 30 Sekunden …');
  let r = await claudeTesten(S.settings.modell || 'opus');
  if (r.abgebrochen || !byId('wzClaude')) return;
  // The subscription does not include the chosen model: switch to Sonnet by itself and ask again.
  if (!r.ok && claudeFehlerArt(r.fehler) === 'modell' && S.settings.modell !== 'sonnet') {
    S.settings.modell = 'sonnet';
    await saveSettings().catch(() => {});
    wzWarte('Claude wird noch einmal mit dem Modell Sonnet gefragt …');
    r = await claudeTesten('sonnet');
    if (r.abgebrochen || !byId('wzClaude')) return;
  }
  if (r.ok) return wzClaudeOk(a, false);
  const art = claudeFehlerArt(r.fehler);
  if (art === 'anmelden') return wzClaudeLogin();
  if (art === 'kontingent') return wzClaudeOk(a, true);
  if (art === 'fehlt') return wzClaudeFehlt();
  return wzClaudeFehler(r.fehler);
}
async function wzClaudeOk(a, kontingent) {
  S.settings.claudeOk = nowIso();
  await saveSettings().catch(() => {});
  const konto = a && a.konto ? ' Angemeldet als ' + esc(a.konto) + '.' : '';
  const ok = wzClaudeZeigen(`<div class="notice ok"><b>✓ ${kontingent ? 'Claude ist angemeldet.' : 'Claude ist bereit.'}</b>${konto}${kontingent ? ' Ihr Claude-Kontingent ist nur gerade aufgebraucht. Es füllt sich nach einigen Stunden wieder auf, dann können Sie suchen.' : ''}<div class="actions"><button class="btn primary big" id="wzAbschluss">Einrichtung abschließen</button></div></div>`);
  if (ok) byId('wzAbschluss').onclick = async () => { S.settings.einrichtung = 'fertig'; await saveSettings().catch(() => {}); wzGeheZu(4); };
}
function wzClaudeFehlt() {
  const ok = wzClaudeZeigen(`<div class="notice err"><b>Claude Code ist auf diesem Laptop nicht zu finden.</b> Ohne Claude Code kann das Tool keine Speditionen suchen. Bitte Alex Bescheid geben, er hilft beim Installieren.<div class="actions"><button class="btn" id="wzCHilfe">Alex Bescheid geben</button><button class="btn" id="wzCAgain">Noch einmal prüfen</button></div></div>${WZ_TROTZDEM}`);
  if (ok) byId('wzCHilfe').onclick = () => openWunsch('Bei der Einrichtung wurde Claude Code auf meinem Laptop nicht gefunden.');
}
function wzClaudeFehler(fehler) {
  const t = explainError(fehler);
  const zusatz = t === 'Die Suche ist fehlgeschlagen.' ? '' : ' ' + esc(t);
  const detail = String(fehler || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const ok = wzClaudeZeigen(`<div class="notice err"><b>Claude hat nicht geantwortet.</b>${zusatz}${detail ? `<div class="small mono" style="margin-top:.4rem">${esc(detail)}</div>` : ''}<div class="actions"><button class="btn" id="wzCAgain">Noch einmal prüfen</button><button class="btn" id="wzCHilfe">Alex Bescheid geben</button></div></div>${WZ_TROTZDEM}`);
  if (ok) byId('wzCHilfe').onclick = () => openWunsch('Bei der Einrichtung hat Claude nicht geantwortet. Meldung: ' + (detail || t));
}
function wzClaudeLogin() {
  const win = !!(S.status || {}).windows;
  const ok = wzClaudeZeigen(`
    <div class="notice warn"><b>Claude ist auf diesem Laptop noch nicht angemeldet.</b> Das machen Sie einmal, es dauert etwa eine Minute.</div>
    ${win ? `
      <div class="actions"><button class="btn primary big" id="wzCLogin">Bei Claude anmelden</button></div>
      <p class="small muted">Es öffnet sich ein schwarzes Fenster und gleich danach die Anmeldeseite von Claude im Browser. Dort mit Ihrem Claude-Konto anmelden und „Autorisieren“ klicken. Das schwarze Fenster schließt sich danach von selbst, und hier geht es automatisch weiter.</p>`
    : '<p>Bitte ein Terminal öffnen, <code>claude auth login</code> eingeben und sich anmelden. Danach hier auf „Noch einmal prüfen“ klicken.</p>'}
    <div id="wzCState"></div>
    <div class="actions"><button class="btn" id="wzCAgain">Noch einmal prüfen</button><button class="btn ghost" id="wzCHilfe">Alex Bescheid geben</button></div>`);
  if (!ok) return;
  byId('wzCHilfe').onclick = () => openWunsch('Bei der Einrichtung klappt die Anmeldung bei Claude nicht.');
  const btn = byId('wzCLogin');
  if (!btn) return;
  btn.onclick = async () => {
    const state = byId('wzCState');
    btn.disabled = true;
    try { await api('/api/claude/anmelden', {}); } catch (e) {
      btn.disabled = false;
      const text = /CLAUDE_NICHT_GEFUNDEN/.test(e.message) ? explainError(e.message) : 'Das Anmeldefenster ließ sich nicht öffnen. Bitte Alex Bescheid geben.';
      state.innerHTML = `<div class="notice err">${esc(text)}</div>`;
      return;
    }
    state.innerHTML = '<p class="muted"><span class="spin sm"></span>Warte auf Ihre Anmeldung bei Claude …</p><p class="small muted">Kein schwarzes Fenster zu sehen? Unten in der Taskleiste nachsehen.</p>';
    const started = Date.now();
    let timer = null;
    const tick = async () => {
      if (byId('wzCState') !== state) return;
      if (Date.now() - started > 10 * 60 * 1000) {
        btn.disabled = false;
        state.innerHTML = '<p class="small">Die Anmeldung hat zu lange gedauert. Bitte noch einmal auf „Bei Claude anmelden“ klicken.</p>';
        return;
      }
      let a = null;
      try { a = await api('/api/claude/anmeldung'); } catch (e) { /* weiter warten */ }
      if (byId('wzCState') !== state) return;
      if (a && a.angemeldet) { wzClaudePruefen(); return; }
      timer = setTimeout(tick, 4000);
    };
    timer = setTimeout(tick, 5000);
    onLeave(() => clearTimeout(timer));
  };
}

function wzFertig(box) {
  const s = S.settings;
  if (s.einrichtung !== 'fertig') { s.einrichtung = 'fertig'; saveSettings().catch(() => {}); }
  const win = !!(S.status || {}).windows;
  box.innerHTML = `
    <h2>${s.claudeOk ? '✓ Alles eingerichtet' : 'Eingerichtet, nur Claude fehlt noch'}</h2>
    ${s.claudeOk ? '' : '<p>Claude hat bei der Prüfung noch nicht geantwortet. Unter <a href="#/einrichtung/3">Einrichtung, Schritt 3</a> können Sie das jederzeit noch einmal prüfen.</p>'}
    ${win ? '<p>Ab jetzt starten Sie das Tool über das grüne Symbol <b>„Speditions-Anfragen“</b> auf dem Desktop.</p>' : ''}
    <p>Zum Ausprobieren gibt es unter <a href="#/einstellungen">Einstellungen</a> den <b>Testmodus</b>: Dann gehen alle Anfragen nur an Sie selbst.</p>
    <div class="actions"><a class="btn primary big" href="#/neu">Erste Anfrage stellen</a><a class="btn big" href="#/">Zur Startseite</a></div>`;
}

/* ---------- Startseite ---------- */
function setupIssues() {
  const out = [];
  const st = S.status || {};
  if (st.claude && !st.claude.gefunden) out.push('Claude Code wurde auf diesem Computer nicht gefunden');
  if (!sigOk()) out.push('Ihre Signatur ist noch nicht vollständig');
  if (!emailOk(S.settings.email)) out.push('Ihre E-Mail-Adresse fehlt');
  return out;
}
function jobCard(j) {
  let pill = '<span class="pill grey">Neu</span>';
  if (j.status === 'suche') pill = '<span class="pill amber">Suche läuft</span>';
  else if (j.status === 'fehler' && !j.speditionen) pill = '<span class="pill red">Suche fehlgeschlagen</span>';
  else if (j.gesendet) pill = `<span class="pill">${j.gesendet} angeschrieben</span>`;
  else if (j.speditionen) pill = `<span class="pill grey">${j.speditionen} Speditionen gefunden</span>`;
  return `<a class="jobcard" href="#/auftrag/${encodeURIComponent(j.id)}">
    <div>
      <div class="t">${esc([j.menge, j.ware].filter(Boolean).join(' '))}</div>
      <div class="r">${esc(j.vonPlz)} ${esc(j.vonOrt)} &rarr; ${esc(j.nachPlz)} ${esc(j.nachOrt)}${j.zeitraum ? ' · ' + esc(j.zeitraum) : ''}</div>
      <div class="small muted">angelegt am ${esc(fmtDate(j.erstellt))}</div>
    </div>${pill}</a>`;
}
async function renderStart() {
  const [st, list] = await Promise.all([api('/api/status'), api('/api/jobs')]);
  S.status = st;
  const jobs = (list.jobs || []).sort((a, b) => String(b.geaendert || b.erstellt).localeCompare(String(a.geaendert || a.erstellt)));
  const issues = setupIssues();
  const offen = S.settings.einrichtung !== 'fertig';
  main.innerHTML = `
    ${updateNoticeHtml(st.update)}
    ${offen ? '<div class="notice warn"><b>Die Einrichtung ist noch nicht fertig.</b> Sie dauert nur ein paar Minuten, das Tool führt Sie Schritt für Schritt.<div class="actions"><a class="btn primary" href="#/einrichtung">Einrichtung fortsetzen</a></div></div>'
    : issues.length ? `<div class="notice warn"><b>Bitte einmal einrichten:</b> ${issues.map(esc).join(' · ')}.<div class="actions"><a class="btn" href="#/einstellungen">Zu den Einstellungen</a></div></div>` : ''}
    <div class="hero">
      <div>
        <h1>Speditions-Anfragen</h1>
        <p class="muted">Sie geben den Transport ein. Claude sucht passende Speditionen und schreibt eine Anfrage. Sie wählen aus, wen Sie anschreiben, und senden mit einem Klick.</p>
      </div>
      <a class="btn primary big" href="#/neu">Neue Anfrage</a>
    </div>
    <h2>Ihre Aufträge</h2>
    <div class="joblist">${jobs.length ? jobs.map(jobCard).join('') : '<div class="empty">Noch keine Aufträge. Klicken Sie auf „Neue Anfrage“.</div>'}</div>`;
  bindUpdateNotice(st.update);
}

/* ---------- Eingabemaske ---------- */
function defaultAuftrag() {
  return { ware: '', menge: '', verladung: VERLADUNG[0], von: { plz: '', ort: '', adresse: '' }, nach: { plz: '', ort: '', adresse: '' }, zeitraum: '', fahrzeug: FAHRZEUGE[0], anforderungen: [], hinweise: '', radius: 50 };
}
function readForm(f) {
  const g = (n) => (f.elements[n] ? String(f.elements[n].value || '').trim() : '');
  return {
    ware: g('ware'), menge: g('menge'), verladung: g('verladung'),
    von: { plz: g('von_plz'), ort: g('von_ort'), adresse: g('von_adresse') },
    nach: { plz: g('nach_plz'), ort: g('nach_ort'), adresse: g('nach_adresse') },
    zeitraum: g('zeitraum'), fahrzeug: g('fahrzeug'),
    anforderungen: Array.from(f.querySelectorAll('input[name=anf]:checked')).map((x) => x.value),
    hinweise: g('hinweise'), radius: Number(g('radius')) || 50,
  };
}
function validateAuftrag(v, f) {
  const bad = [];
  if (!v.ware) bad.push(['ware', 'Bitte die Ware eintragen.']);
  if (!v.menge) bad.push(['menge', 'Bitte die Menge eintragen.']);
  if (!plzValid(v.von.plz)) bad.push(['von_plz', 'Bitte die 5-stellige PLZ der Ladestelle eintragen.']);
  if (!v.von.ort) bad.push(['von_ort', 'Bitte den Ort der Ladestelle eintragen.']);
  if (!plzValid(v.nach.plz)) bad.push(['nach_plz', 'Bitte die 5-stellige PLZ der Entladestelle eintragen.']);
  if (!v.nach.ort) bad.push(['nach_ort', 'Bitte den Ort der Entladestelle eintragen.']);
  f.querySelectorAll('input').forEach((i) => i.classList.remove('bad'));
  bad.forEach(([n]) => { if (f.elements[n]) f.elements[n].classList.add('bad'); });
  if (bad.length && f.elements[bad[0][0]]) f.elements[bad[0][0]].focus();
  return bad.length ? bad[0][1] : '';
}
function renderForm(job) {
  const a = job ? job.auftrag : defaultAuftrag();
  const opts = (list, v) => list.map((x) => `<option${x === v ? ' selected' : ''}>${esc(x)}</option>`).join('');
  const ort = (side, label, ex) => `
    <fieldset><legend>${label}</legend>
      <div class="gridplz">
        <label>PLZ<input name="${side}_plz" value="${esc(a[side].plz)}" inputmode="numeric" maxlength="5" placeholder="${ex[0]}"></label>
        <label>Ort<input name="${side}_ort" value="${esc(a[side].ort)}" placeholder="${ex[1]}"></label>
      </div>
      <label>Firma oder Straße <span class="hint">(wenn bekannt)</span><input name="${side}_adresse" value="${esc(a[side].adresse)}"></label>
    </fieldset>`;
  main.innerHTML = `
    <a class="back" href="${job ? '#/auftrag/' + encodeURIComponent(job.id) : '#/'}">&larr; Zurück</a>
    <h1>${job ? 'Auftrag bearbeiten' : 'Neue Anfrage'}</h1>
    <p class="muted" style="margin-bottom:1rem">${job ? 'Die Änderungen gelten für die nächste Suche. Die Mail lassen Sie danach mit einem Klick anpassen.' : 'Füllen Sie aus, was Sie wissen. Pflicht sind Ware, Menge, Postleitzahl und Ort.'}</p>
    <form id="f" class="card" novalidate autocomplete="off">
      <div class="grid2">
        <label>Was soll transportiert werden?<input name="ware" value="${esc(a.ware)}" placeholder="z. B. Bio-Sojabohnen"></label>
        <label>Menge<input name="menge" value="${esc(a.menge)}" placeholder="z. B. 100 t"></label>
      </div>
      <label>Wie ist die Ware verladen?<select name="verladung">${opts(VERLADUNG, a.verladung)}</select></label>
      ${ort('von', 'Von wo? (Ladestelle)', ['z. B. 97070', 'z. B. Würzburg'])}
      ${ort('nach', 'Wohin? (Entladestelle)', ['z. B. 90451', 'z. B. Nürnberg'])}
      <div class="grid2">
        <label>Wann?<input name="zeitraum" value="${esc(a.zeitraum)}" placeholder="z. B. Dezember 2026 oder ab KW 50"></label>
        <label>Fahrzeug<select name="fahrzeug">${opts(FAHRZEUGE, a.fahrzeug)}</select></label>
      </div>
      <fieldset class="checks"><legend>Besondere Anforderungen</legend>
        ${ANFORDERUNGEN.map((x) => `<label><input type="checkbox" name="anf" value="${x.id}"${a.anforderungen.includes(x.id) ? ' checked' : ''}><span>${esc(x.text)}</span></label>`).join('')}
      </fieldset>
      <label>Weitere Hinweise für die Spedition <span class="hint">(optional, z. B. Ladezeiten, Wiegen vor Ort, Ansprechpartner)</span><textarea name="hinweise" rows="3">${esc(a.hinweise)}</textarea></label>
      <label>Wo soll Claude suchen?<select name="radius">${RADIEN.map((r) => `<option value="${r}"${Number(a.radius) === r ? ' selected' : ''}>im Umkreis von etwa ${r} km um die Ladestelle</option>`).join('')}</select></label>
      <div class="formerr" id="formErr"></div>
      <div class="actions">
        ${job ? `<button class="btn primary big" type="submit">Speichern</button><a class="btn" href="#/auftrag/${encodeURIComponent(job.id)}">Abbrechen</a>` : '<button class="btn primary big" type="submit">Speditionen suchen</button>'}
      </div>
    </form>`;
  const f = byId('f');
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const v = readForm(f);
    const err = validateAuftrag(v, f);
    byId('formErr').textContent = err;
    if (err) return;
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      if (job) {
        const key = (x) => JSON.stringify([x.ware, x.menge, x.verladung, x.von, x.nach, x.zeitraum, x.fahrzeug, x.anforderungen, x.hinweise]);
        if (key(job.auftrag) !== key(v) && job.mail.text) job.auftrag_geaendert = true;
        job.auftrag = v;
        await saveJob(job);
        location.hash = '#/auftrag/' + encodeURIComponent(job.id);
      } else {
        btn.innerHTML = '<span class="spin"></span> Suche wird gestartet …';
        const nj = newJob(v);
        await saveJob(nj);
        try { await startResearch(nj); } catch (e) {
          nj.status = 'fehler';
          nj.fehler = explainError(e.message);
          await saveJob(nj);
        }
        location.hash = '#/auftrag/' + encodeURIComponent(nj.id);
      }
    } catch (e) {
      byId('formErr').textContent = e.message;
      btn.disabled = false;
      btn.textContent = job ? 'Speichern' : 'Speditionen suchen';
    }
  });
}

/* ---------- Claude-Läufe ---------- */
function watchTask(taskId, h) {
  let offset = 0;
  let stopped = false;
  let timer = null;
  let fails = 0;
  const tick = async () => {
    if (stopped) return;
    let r;
    try {
      r = await api(`/api/claude/poll?task=${encodeURIComponent(taskId)}&offset=${offset}`);
      fails = 0;
    } catch (e) {
      fails += 1;
      if (fails === 4 && h.onError) h.onError(e);
      timer = setTimeout(tick, 3000);
      return;
    }
    if (stopped) return;
    if (r.text) {
      const lines = r.text.split('\n').filter(Boolean);
      if (lines.length) h.onLines(lines);
    }
    if (typeof r.offset === 'number') offset = r.offset;
    if (r.retry && r.retry !== taskId) {
      taskId = r.retry;
      offset = 0;
      if (h.onRetry) h.onRetry(taskId);
      timer = setTimeout(tick, 800);
      return;
    }
    if (r.done) {
      if (r.text) { timer = setTimeout(tick, 50); return; }
      stopped = true;
      h.onDone(r);
      return;
    }
    timer = setTimeout(tick, 1500);
  };
  tick();
  return { stop() { stopped = true; clearTimeout(timer); }, task: () => taskId };
}
function parseEvent(line, live) {
  let ev;
  try { ev = JSON.parse(line); } catch (e) { return; }
  if (ev.type === 'result') { live.result = ev; return; }
  if (ev.type !== 'assistant' || !ev.message || !Array.isArray(ev.message.content)) return;
  for (const b of ev.message.content) {
    if (b.type === 'tool_use') {
      const inp = b.input || {};
      if (b.name === 'WebSearch') { live.searches += 1; live.steps.push({ k: 'Suche', v: inp.query || '' }); }
      else if (b.name === 'WebFetch') { live.fetches += 1; live.steps.push({ k: 'Liest', v: shortUrl(inp.url) }); }
      else if (/structured|output/i.test(b.name || '')) live.steps.push({ k: 'Fertig', v: 'Ergebnis wird zusammengestellt' });
    } else if ((b.type === 'text' && b.text && b.text.trim()) || (b.type === 'thinking' && b.thinking && b.thinking.trim())) {
      const t = String(b.text || b.thinking).trim().replace(/\s+/g, ' ');
      if (t.startsWith('{')) continue;
      live.steps.push({ k: 'Stand', v: t.length > 280 ? t.slice(0, 277) + ' …' : t, note: true });
    }
  }
}
function extractJson(res) {
  if (res && res.structured_output && typeof res.structured_output === 'object') return res.structured_output;
  const t = String((res && res.result) || '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* unlesbar */ } }
  return null;
}
function explainError(t) {
  t = String(t || '');
  if (/CLAUDE_NICHT_GEFUNDEN/.test(t)) return 'Claude Code wurde auf diesem Computer nicht gefunden. Bitte Alex Bescheid geben.';
  if (/ZU_VIELE_LAEUFE/.test(t)) return 'Es laufen schon drei Suchen gleichzeitig. Bitte warten, bis eine fertig ist.';
  if (/authenticat|not logged in|log ?in|OAuth|API key|401|unauthori/i.test(t)) return 'Claude Code ist auf diesem Computer nicht angemeldet. Einmalig: Windows-Taste drücken, „cmd“ eingeben, Enter, dann „claude“ eingeben und anmelden. Danach hier erneut suchen.';
  if (/usage limit|rate limit|limit reached|limit will reset|quota|429|overloaded|529/i.test(t)) return 'Ihr Claude-Kontingent ist gerade aufgebraucht oder Claude ist überlastet. Bitte später erneut versuchen, das Kontingent füllt sich nach einigen Stunden wieder auf.';
  if (/model/i.test(t) && /not (found|available|supported)|invalid|access|permission/i.test(t)) return 'Das gewählte Claude-Modell ist in Ihrem Abo nicht verfügbar. Bitte in den Einstellungen „Sonnet“ wählen und erneut suchen.';
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|network|getaddrinfo|ETIMEDOUT|fetch failed/i.test(t)) return 'Claude ist gerade nicht erreichbar. Bitte die Internetverbindung prüfen und erneut versuchen.';
  return 'Die Suche ist fehlgeschlagen.';
}
async function startResearch(job) {
  const vars = Object.assign(auftragVars(job.auftrag), { heute: new Date().toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }) });
  const model = S.settings.modell || 'opus';
  const r = await api('/api/claude/start', { kind: 'recherche', prompt: fill(S.prompts.recherche, vars), schema: JSON.stringify(SCHEMA_RECHERCHE), model, effort: 'high' });
  job.status = 'suche';
  job.fehler = null;
  job.fehler_detail = null;
  job.suche = { task: r.task, gestartet: nowIso(), modell: model };
  await saveJob(job);
}
function applyResearch(job, d) {
  const old = job.speditionen || [];
  const byMail = new Map(old.filter((x) => x.email).map((x) => [x.email.toLowerCase(), x.id]));
  const stamp = Date.now().toString(36);
  const fresh = (d.speditionen || []).map((s, i) => {
    const o = {};
    SPED_FIELDS.forEach((f) => { o[f] = s[f] == null ? '' : s[f]; });
    o.email = String(o.email || '').trim();
    if (o.email && !emailOk(o.email)) { o.hinweis = [o.hinweis, `E-Mail unklar: ${o.email}`].filter(Boolean).join(' · '); o.email = ''; }
    o.id = (o.email && byMail.get(o.email.toLowerCase())) || `s${stamp}${i}`;
    o.ausgewaehlt = false;
    return o;
  });
  const seen = new Set(fresh.map((x) => x.id));
  old.filter((x) => x.manuell && !seen.has(x.id)).forEach((x) => { x.ausgewaehlt = false; fresh.push(x); });
  job.speditionen = fresh;
  job.plz_pruefung = d.plz_pruefung || null;
  job.zusammenfassung = d.zusammenfassung || '';
  job.plz_korrektur = {};
  [['ladestelle', 'von'], ['entladestelle', 'nach']].forEach(([key, side]) => {
    const p = d.plz_pruefung && d.plz_pruefung[key];
    if (p && p.passt === false && plzValid(p.richtige_plz) && p.richtige_plz !== job.auftrag[side].plz) {
      job.plz_korrektur[side] = { alt: job.auftrag[side].plz, neu: p.richtige_plz, hinweis: p.hinweis || '' };
      job.auftrag[side].plz = p.richtige_plz;
    }
  });
  if (d.mail && d.mail.text) {
    if (job.mail.text) job.mail_verlauf.push({ betreff: job.mail.betreff, text: job.mail.text, zeit: nowIso(), grund: 'vor der neuen Suche' });
    job.mail = { betreff: String(d.mail.betreff || ''), text: String(d.mail.text) };
  }
  job.auftrag_geaendert = false;
}
async function finishResearch(job, live, r) {
  const res = live.result;
  let data = null;
  let err = null;
  if (r.reason === 'abgebrochen') err = 'Die Suche wurde abgebrochen.';
  else if (r.reason === 'zeitlimit') err = 'Die Suche hat zu lange gedauert und wurde beendet. Bitte noch einmal suchen.';
  else if (!res) err = explainError(`${r.stderr || ''} exit ${r.exitCode}`);
  else if (res.is_error || (res.subtype && res.subtype !== 'success')) err = explainError(`${res.result || ''} ${res.subtype || ''} ${r.stderr || ''}`);
  else {
    data = extractJson(res);
    if (!data || !Array.isArray(data.speditionen)) err = 'Das Ergebnis der Suche war nicht lesbar. Bitte noch einmal suchen.';
  }
  if (err) {
    job.status = 'fehler';
    job.fehler = err;
    job.fehler_detail = String((res && res.result) || r.stderr || '').slice(0, 3000);
  } else {
    applyResearch(job, data);
    job.status = 'fertig';
    job.fehler = null;
    job.fehler_detail = null;
  }
  job.suche = Object.assign({}, job.suche, {
    beendet: nowIso(), dauer_s: res && res.duration_ms ? Math.round(res.duration_ms / 1000) : null,
    suchen: live.searches, seiten: live.fetches,
  });
  try { await saveJob(job); } catch (e) { toast('Speichern hat nicht geklappt: ' + e.message, true); }
  if (S.job === job) rerender(job);
}

/* ---------- Auftragsseite ---------- */
function renderJob(job) {
  S.job = job;
  onLeave(() => {
    if (saveTimer && saveJobRef === job) { clearTimeout(saveTimer); saveTimer = null; saveJob(job).catch(() => {}); }
    if (S.job === job) S.job = null;
  });
  const a = job.auftrag;
  const facts = [a.zeitraum, a.verladung, a.fahrzeug && a.fahrzeug !== FAHRZEUGE[0] ? a.fahrzeug : '', anfKurz(a)].filter(Boolean);
  main.innerHTML = `
    <a class="back" href="#/">&larr; Alle Aufträge</a>
    <div class="jobhead">
      <div>
        <h1>${esc([a.menge, a.ware].filter(Boolean).join(' '))}</h1>
        <div class="route"><b>${esc(a.von.plz)} ${esc(a.von.ort)}</b> &rarr; <b>${esc(a.nach.plz)} ${esc(a.nach.ort)}</b></div>
        <div class="facts">${facts.map((x) => `<span>${esc(x)}</span>`).join('<span>·</span>')}</div>
      </div>
      <div class="actions">
        <a class="btn" href="#/auftrag/${encodeURIComponent(job.id)}/bearbeiten">Auftrag bearbeiten</a>
        ${job.status !== 'suche' ? `<button class="btn" id="btnResearch">${job.speditionen.length ? 'Neu suchen' : 'Speditionen suchen'}</button>` : ''}
      </div>
    </div>
    <div id="jobBody"></div>`;
  const body = byId('jobBody');
  if (job.status === 'suche' && job.suche && job.suche.task) renderProgress(job, body);
  else if (job.speditionen.length) renderResults(job, body);
  else renderEmpty(job, body);
  const rb = byId('btnResearch');
  if (rb) {
    rb.onclick = async () => {
      if (job.speditionen.length && !(await confirmBox('Neu suchen?', 'Claude sucht noch einmal. Die Liste wird ersetzt, bereits gesendete Anfragen bleiben im Verlauf.', 'Neu suchen', 'Abbrechen'))) return;
      rb.disabled = true;
      try { await startResearch(job); } catch (e) { job.status = 'fehler'; job.fehler = explainError(e.message); job.fehler_detail = e.message; await saveJob(job).catch(() => {}); }
      rerender(job);
    };
  }
}
function failureHtml(job) {
  if (job.status !== 'fehler' || !job.fehler) return '';
  const sonnet = S.settings.modell !== 'sonnet' && /Modell|Kontingent|fehlgeschlagen/.test(job.fehler);
  return `<div class="notice err"><b>${esc(job.fehler)}</b>
    ${job.fehler_detail ? `<details style="margin-top:.5rem"><summary class="small">Technische Details</summary><pre class="mono small" style="white-space:pre-wrap">${esc(job.fehler_detail)}</pre></details>` : ''}
    <div class="actions"><button class="btn primary" id="btnRetry">Erneut suchen</button>${sonnet ? '<button class="btn" id="btnRetrySonnet">Mit Sonnet erneut suchen</button>' : ''}</div></div>`;
}
function bindFailure(job) {
  const go = async (model) => {
    if (model) { S.settings.modell = model; await saveSettings().catch(() => {}); }
    try { await startResearch(job); } catch (e) { job.fehler = explainError(e.message); job.fehler_detail = e.message; await saveJob(job).catch(() => {}); }
    rerender(job);
  };
  const r1 = byId('btnRetry');
  if (r1) r1.onclick = () => { r1.disabled = true; go(null); };
  const r2 = byId('btnRetrySonnet');
  if (r2) r2.onclick = () => { r2.disabled = true; go('sonnet'); };
}
function renderEmpty(job, el) {
  el.innerHTML = failureHtml(job) || `<div class="card"><h2>Noch keine Suche</h2><p class="muted">Klicken Sie auf „Speditionen suchen“, dann sucht Claude passende Firmen rund um die Ladestelle.</p></div>`;
  bindFailure(job);
}

function renderProgress(job, el) {
  const live = { searches: 0, fetches: 0, steps: [], result: null };
  const started = Date.parse(job.suche.gestartet) || Date.now();
  el.innerHTML = `
    <div class="card">
      <div class="progress-head"><div class="spin"></div><div>
        <h2 style="margin:0">Claude sucht Speditionen …</h2>
        <div class="muted">rund um ${esc(job.auftrag.von.plz)} ${esc(job.auftrag.von.ort)} · läuft seit <span id="elapsed">${fmtDur((Date.now() - started) / 1000)}</span> · dauert meist 10 bis 20 Minuten</div>
      </div></div>
      <div class="counts"><div><span>Suchen:</span> <b id="cS">0</b></div><div><span>Webseiten gelesen:</span> <b id="cF">0</b></div></div>
      <ul class="steps" id="steps"><li class="note"><span class="k">Start</span><span class="v">Claude Code wird gestartet …</span></li></ul>
      <div class="actions"><button class="btn danger" id="btnStop">Suche abbrechen</button></div>
      <p class="small muted" style="margin-top:1rem">Sie können dieses Fenster schließen. Die Suche läuft im Hintergrund weiter, solange der Computer an ist. Wenn Sie das Tool wieder öffnen, finden Sie das Ergebnis hier.</p>
    </div>`;
  const clock = setInterval(() => { const e = byId('elapsed'); if (e) e.textContent = fmtDur((Date.now() - started) / 1000); }, 1000);
  onLeave(() => clearInterval(clock));
  const draw = () => {
    const ul = byId('steps');
    if (!ul) return;
    byId('cS').textContent = live.searches;
    byId('cF').textContent = live.fetches;
    const last = live.steps.slice(-60).reverse();
    if (last.length) ul.innerHTML = last.map((s) => `<li class="${s.note ? 'note' : ''}"><span class="k">${esc(s.k)}</span><span class="v">${esc(s.v)}</span></li>`).join('');
  };
  const w = watchTask(job.suche.task, {
    onRetry: (id) => { job.suche.task = id; saveJobSoon(job); },
    onLines: (lines) => { lines.forEach((l) => parseEvent(l, live)); draw(); },
    onDone: (r) => { clearInterval(clock); finishResearch(job, live, r); },
    onError: (e) => toast(e.message, true),
  });
  onLeave(() => w.stop());
  byId('btnStop').onclick = async () => {
    if (!(await confirmBox('Suche abbrechen?', 'Was Claude bisher gefunden hat, geht dabei verloren.', 'Suche abbrechen', 'Weiter suchen'))) return;
    try { await api('/api/claude/stop', { task: w.task() }); } catch (e) { toast(e.message, true); }
  };
}

/* ---------- Ergebnis ---------- */
function lastSent(job, s) {
  const v = job.versand.filter((x) => x.ok && !x.test && x.spedition === s.id);
  return v.length ? v[v.length - 1] : null;
}
function selectable(job, s) { return !!s.email && (!lastSent(job, s) || !!s.erneut); }
function selectedList(job) { return job.speditionen.filter((s) => s.ausgewaehlt && selectable(job, s)); }
function plzProblems(job) {
  const a = job.auftrag;
  const out = [];
  [['von', 'Ladestelle'], ['nach', 'Entladestelle']].forEach(([side, label]) => {
    const p = a[side].plz;
    if (!plzValid(p)) return;
    if (!job.mail.text.includes(p)) out.push({ hard: true, msg: `Die PLZ der ${label} (${p}) fehlt im Text der Mail.` });
    else if (!job.mail.betreff.includes(p)) out.push({ hard: false, msg: `Die PLZ der ${label} (${p}) steht nicht im Betreff.` });
  });
  return out;
}
function plzNotices(job) {
  let out = '';
  [['von', 'Ladestelle', 'ladestelle'], ['nach', 'Entladestelle', 'entladestelle']].forEach(([side, label, key]) => {
    const k = job.plz_korrektur[side];
    const pp = job.plz_pruefung && job.plz_pruefung[key];
    if (k && !k.rueckgaengig && !k.bestaetigt) {
      out += `<div class="notice warn"><b>PLZ der ${label} korrigiert: ${esc(k.alt)} &rarr; ${esc(k.neu)} ${esc(job.auftrag[side].ort)}.</b> ${esc(k.hinweis)}
        <div class="actions"><button class="btn" data-plz-ok="${side}">Passt so</button><button class="btn ghost" data-plz-undo="${side}">Doch ${esc(k.alt)} verwenden</button></div></div>`;
    } else if (!k && pp && pp.hinweis && pp.passt === false) {
      out += `<div class="notice info"><b>Hinweis zur PLZ der ${label}:</b> ${esc(pp.hinweis)}</div>`;
    }
  });
  return out;
}
function spedHtml(job, s) {
  const sent = lastSent(job, s);
  const canSel = selectable(job, s);
  let km = '';
  if (typeof s.entfernung_km === 'number' && s.entfernung_km >= 0) km = s.entfernung_km < 2 ? ' · am Ort' : ` · ca. ${Math.round(s.entfernung_km)} km`;
  let tag = '';
  if (s.email) {
    if (s.manuell || s.email_selbst) tag = '<span class="tag grey">selbst eingetragen</span>';
    else if (s.email_von_eigener_webseite) tag = '<span class="tag ok">von der Firmen-Webseite</span>';
    else tag = '<span class="tag warn">nur aus Verzeichnis</span>';
  }
  const meta = [s.fahrzeuge ? 'Fahrzeuge: ' + s.fahrzeuge : '', s.zertifikate ? 'Zertifikate: ' + s.zertifikate : ''].filter(Boolean);
  return `<div class="sped${s.ausgewaehlt && canSel ? ' sel' : ''}${!s.email ? ' nomail' : ''}${sent ? ' sent' : ''}" data-id="${esc(s.id)}">
    <div class="box">${canSel ? `<input type="checkbox"${s.ausgewaehlt ? ' checked' : ''} aria-label="${esc(s.name)} auswählen">` : sent ? '<span class="dash ok" title="angeschrieben">✓</span>' : '<span class="dash"></span>'}</div>
    <div class="sped-main">
      <div class="sped-head"><span class="sped-name">${esc(s.name)}</span><span class="sped-ort">${esc([s.plz, s.ort].filter(Boolean).join(' '))}${km}</span></div>
      ${s.passt_weil ? `<div class="sped-why">${esc(s.passt_weil)}</div>` : ''}
      ${meta.length ? `<div class="sped-meta">${meta.map(esc).join(' · ')}</div>` : ''}
      <div class="sped-contact">
        ${s.telefon ? `<span><span class="lbl">Tel.</span> <a href="tel:${esc(String(s.telefon).replace(/[^\d+]/g, ''))}">${esc(s.telefon)}</a></span>` : ''}
        <span class="mailspot"><span class="lbl">E-Mail</span> ${s.email ? esc(s.email) + tag : '<span class="muted">keine gefunden, bitte anrufen</span>'} <button class="linkbtn" data-edit-mail="${esc(s.id)}">${s.email ? 'ändern' : 'eintragen'}</button></span>
        ${s.webseite ? `<span><a href="${esc(safeUrl(s.webseite))}" target="_blank" rel="noopener">Webseite</a></span>` : ''}
      </div>
      ${s.hinweis ? `<div class="sped-note">${esc(s.hinweis)}</div>` : ''}
      ${sent ? `<div class="sent-line">Angeschrieben am ${esc(fmtDate(sent.zeit))}${!s.erneut ? ` · <button class="linkbtn" data-resend="${esc(s.id)}">noch einmal anschreiben</button>` : ''}</div>` : ''}
    </div>
  </div>`;
}
function drawSpedList(job) {
  const box = byId('spedList');
  if (!box) return;
  const list = job.speditionen.filter((s) => s.email).concat(job.speditionen.filter((s) => !s.email));
  box.innerHTML = list.map((s) => spedHtml(job, s)).join('');
  box.querySelectorAll('.sped').forEach((row) => {
    const s = job.speditionen.find((x) => x.id === row.dataset.id);
    row.addEventListener('click', (ev) => {
      if (ev.target.closest('a, button, .emailedit')) return;
      if (!s || !selectable(job, s)) return;
      s.ausgewaehlt = !s.ausgewaehlt;
      saveJobSoon(job);
      drawSpedList(job);
      updateSendBar(job);
    });
  });
  box.querySelectorAll('[data-edit-mail]').forEach((b) => {
    b.onclick = () => {
      const s = job.speditionen.find((x) => x.id === b.dataset.editMail);
      const spot = b.closest('.mailspot');
      spot.innerHTML = `<span class="emailedit"><input type="email" value="${esc(s.email)}" placeholder="name@firma.de"><button class="btn" data-ok>Übernehmen</button><button class="btn ghost" data-cancel>Abbrechen</button></span>`;
      const inp = spot.querySelector('input');
      inp.focus();
      const ok = () => {
        const v = inp.value.trim();
        if (v && !emailOk(v)) { inp.classList.add('bad'); toast('Diese E-Mail-Adresse sieht nicht richtig aus.', true); return; }
        s.email = v;
        s.email_selbst = true;
        if (!v) s.ausgewaehlt = false;
        saveJobSoon(job);
        drawSpedList(job);
        updateSendBar(job);
      };
      spot.querySelector('[data-ok]').onclick = ok;
      spot.querySelector('[data-cancel]').onclick = () => drawSpedList(job);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } if (e.key === 'Escape') drawSpedList(job); });
    };
  });
  box.querySelectorAll('[data-resend]').forEach((b) => {
    b.onclick = () => {
      const s = job.speditionen.find((x) => x.id === b.dataset.resend);
      s.erneut = true;
      s.ausgewaehlt = true;
      saveJobSoon(job);
      drawSpedList(job);
      updateSendBar(job);
    };
  });
}
function bindAdd(job) {
  const area = byId('addArea');
  byId('btnAdd').onclick = () => {
    area.innerHTML = `<div class="addform">
      <h3>Spedition selbst hinzufügen</h3>
      <div class="grid2"><label>Firma<input id="aName"></label><label>E-Mail<input id="aMail" type="email" placeholder="name@firma.de"></label></div>
      <div class="grid2"><label>Ort <span class="hint">(optional)</span><input id="aOrt"></label><label>Telefon <span class="hint">(optional)</span><input id="aTel"></label></div>
      <div class="actions"><button class="btn primary" id="aOk">Hinzufügen</button><button class="btn" id="aNo">Abbrechen</button></div></div>`;
    byId('aName').focus();
    byId('aNo').onclick = () => rerender(job);
    byId('aOk').onclick = () => {
      const name = byId('aName').value.trim();
      const mail = byId('aMail').value.trim();
      if (!name) { byId('aName').classList.add('bad'); return; }
      if (!emailOk(mail)) { byId('aMail').classList.add('bad'); toast('Bitte eine gültige E-Mail-Adresse eintragen.', true); return; }
      const s = { id: 'm' + Date.now().toString(36), name, email: mail, ort: byId('aOrt').value.trim(), plz: '', telefon: byId('aTel').value.trim(), passt_weil: '', fahrzeuge: '', zertifikate: '', webseite: '', hinweis: '', quelle: '', manuell: true, ausgewaehlt: true };
      job.speditionen.push(s);
      saveJob(job).then(() => rerender(job)).catch((e) => toast(e.message, true));
    };
  };
}
function autoGrow(t) {
  if (!t) return;
  t.style.height = 'auto';
  t.style.height = Math.max(t.scrollHeight + 4, 220) + 'px';
}
function sigHtml() { return esc(String(S.settings.signatur || '').trim()) || '<span class="muted">noch keine Signatur</span>'; }
function fullBody(job) { return job.mail.text.replace(/\s+$/, '') + '\n\n' + String(S.settings.signatur || '').trim() + '\n'; }
function updatePlzWarn(job) {
  const el = byId('plzWarn');
  if (!el) return;
  const p = plzProblems(job);
  const hard = p.some((x) => x.hard);
  el.innerHTML = p.length ? `<div class="notice ${hard ? 'err' : 'warn'}">${p.map((x) => esc(x.msg)).join('<br>')}${hard ? '<br><b>So kann die Mail nicht raus.</b> Bitte die PLZ in den Text schreiben.' : ''}</div>` : '';
}
function updateSendBar(job) {
  const info = byId('sendInfo');
  const btn = byId('btnSend');
  if (!info || !btn) return;
  const sel = selectedList(job);
  const reasons = [];
  if (!sel.length) reasons.push('Bitte oben die Speditionen anklicken, die Sie anschreiben möchten.');
  if (!job.mail.betreff.trim() || !job.mail.text.trim()) reasons.push('Betreff oder Text der Mail fehlt.');
  if (plzProblems(job).some((x) => x.hard)) reasons.push('Die PLZ fehlt in der Mail.');
  if (!sigOk()) reasons.push('Bitte zuerst in den Einstellungen Ihre Signatur vervollständigen.');
  if (S.settings.testmodus && !emailOk(S.settings.email)) reasons.push('Für den Testmodus fehlt Ihre E-Mail-Adresse in den Einstellungen.');
  info.innerHTML = `<b>${sel.length}</b> ${sel.length === 1 ? 'Spedition' : 'Speditionen'} ausgewählt${S.settings.testmodus ? ' <span class="pill amber">Testmodus: alles geht an Sie</span>' : ''}${reasons.length ? `<div class="why">${esc(reasons[0])}</div>` : ''}`;
  btn.disabled = reasons.length > 0;
  btn.textContent = sel.length > 1 ? `Anfrage an ${sel.length} Speditionen senden` : 'Anfrage senden';
  btn.onclick = () => openSendDialog(job);
}
function wegName(w) { return { outlook: 'Outlook', microsoft: 'Microsoft 365', probe: 'Probe (nicht gesendet)' }[w] || w || ''; }
function mailError(m) {
  m = String(m || '');
  if (/OUTLOOK_FEHLT/.test(m)) return 'Das Outlook-Programm ist auf diesem Computer nicht installiert. Bitte in den Einstellungen „Microsoft 365“ wählen.';
  if (/OUTLOOK_NUR_WINDOWS/.test(m)) return 'Der Versand über Outlook geht nur unter Windows.';
  if (/MICROSOFT_NICHT_VERBUNDEN/.test(m)) return 'Bitte zuerst in den Einstellungen „Mit Microsoft anmelden“.';
  if (/MICROSOFT_ANMELDUNG_ABGELAUFEN/.test(m)) return 'Die Microsoft-Anmeldung ist abgelaufen. Bitte in den Einstellungen neu anmelden.';
  if (/MICROSOFT_SENDEN/.test(m)) return 'Microsoft 365 hat die Mail nicht angenommen. ' + m.replace(/^.*MICROSOFT_SENDEN\s*/, '').slice(0, 200);
  if (/ADRESSE_UNGUELTIG/.test(m)) return 'Die E-Mail-Adresse ist ungültig.';
  if (/0x80004004|abgebrochen|aborted|denied|verweigert/i.test(m)) return 'Outlook hat das Senden nicht erlaubt. Bitte erneut senden und bei der Outlook-Frage „Zulassen“ wählen.';
  if (/0x800|COM|RPC|Outlook/i.test(m)) return 'Outlook hat nicht reagiert. Bitte Outlook öffnen und erneut senden. (' + m.slice(0, 160) + ')';
  return m.slice(0, 300);
}
function logHtml(job) {
  return job.versand.slice().reverse().map((v) => `<li>
    <span class="when">${esc(fmtDate(v.zeit))}</span>
    <span style="flex:1">${esc(v.name)} · ${esc(v.an || v.email)}${v.test ? ' <span class="tag warn">Test</span>' : ''}</span>
    <span class="${v.ok ? '' : 'err'}">${v.ok ? 'gesendet' + (v.weg ? ' über ' + esc(wegName(v.weg)) : '') : 'nicht gesendet: ' + esc(v.fehler || '')}</span>
  </li>`).join('');
}
function renderResults(job, el) {
  const s = job.suche || {};
  let info = '';
  if (s.beendet) info = s.vorlage ? `, Liste vom ${fmtDate(s.beendet).split(',')[0]}` : `, gesucht am ${fmtDate(s.beendet)}`;
  el.innerHTML = `
    ${failureHtml(job)}
    ${plzNotices(job)}
    ${job.auftrag_geaendert ? `<div class="notice info"><b>Sie haben den Auftrag geändert.</b> Die Mail unten ist noch auf dem alten Stand.
      <div class="actions"><button class="btn primary" id="btnAdapt">Mail anpassen lassen</button><button class="btn ghost" id="btnAdaptNo">Ist schon in Ordnung</button></div></div>` : ''}
    <section class="card">
      <h2><span class="step">1</span> Speditionen auswählen</h2>
      ${job.zusammenfassung ? `<div class="summary">${esc(job.zusammenfassung)}</div>` : ''}
      <div class="toolbar">
        <div class="muted">${job.speditionen.length} Firmen${esc(info)}. Klicken Sie die Firmen an, die Sie anschreiben möchten.</div>
        <button class="btn ghost" id="selNone">Auswahl aufheben</button>
      </div>
      <div id="spedList"></div>
      <div id="addArea"><button class="btn ghost" id="btnAdd">+ Spedition selbst hinzufügen</button></div>
    </section>
    <section class="card">
      <h2><span class="step">2</span> Anfrage-Mail prüfen</h2>
      <p class="muted small" style="margin-top:-.4rem">Jede ausgewählte Spedition bekommt diese Mail einzeln. Sie können den Text direkt ändern.</p>
      <label class="mail-subject">Betreff<input id="mSubj" value="${esc(job.mail.betreff)}"></label>
      <label class="mail-text">Text<textarea id="mText" spellcheck="true">${esc(job.mail.text)}</textarea></label>
      <div class="sig"><div class="lbl">Signatur, wird automatisch angehängt · <a href="#/einstellungen">ändern</a></div><pre>${sigHtml()}</pre></div>
      <div id="plzWarn"></div>
      <div class="aibox">
        <div class="row">
          <label>Mit Claude ändern <span class="hint">(schreiben Sie, was anders sein soll)</span><input id="aiWish" placeholder="z. B. Bitte kürzer, und nach einem Festpreis pro Ladung fragen"></label>
          <button class="btn" id="aiGo">Ändern lassen</button>
        </div>
        <div class="actions" style="margin-top:.5rem"><button class="btn ghost" id="mUndo"${job.mail_verlauf.length ? '' : ' disabled'}>Letzte Änderung rückgängig</button></div>
      </div>
    </section>
    ${job.versand.length ? `<section class="card"><h2><span class="step">3</span> Gesendet</h2><ul class="log">${logHtml(job)}</ul></section>` : ''}
    <div class="sendbar"><div class="sendbar-inner"><div id="sendInfo"></div><button class="btn primary big" id="btnSend">Anfrage senden</button></div></div>`;

  bindFailure(job);
  drawSpedList(job);
  bindAdd(job);
  byId('selNone').onclick = () => { job.speditionen.forEach((x) => { x.ausgewaehlt = false; }); saveJobSoon(job); drawSpedList(job); updateSendBar(job); };
  el.querySelectorAll('[data-plz-undo]').forEach((b) => {
    b.onclick = async () => {
      const side = b.dataset.plzUndo;
      const k = job.plz_korrektur[side];
      job.auftrag[side].plz = k.alt;
      job.mail.betreff = job.mail.betreff.split(k.neu).join(k.alt);
      job.mail.text = job.mail.text.split(k.neu).join(k.alt);
      k.rueckgaengig = true;
      await saveJob(job);
      rerender(job);
    };
  });
  el.querySelectorAll('[data-plz-ok]').forEach((b) => {
    b.onclick = async () => { job.plz_korrektur[b.dataset.plzOk].bestaetigt = true; await saveJob(job); rerender(job); };
  });
  const adapt = byId('btnAdapt');
  if (adapt) adapt.onclick = () => runMailEdit(job, ANPASSEN_WUNSCH);
  const adaptNo = byId('btnAdaptNo');
  if (adaptNo) adaptNo.onclick = async () => { job.auftrag_geaendert = false; await saveJob(job); rerender(job); };

  const subj = byId('mSubj');
  const txt = byId('mText');
  const onEdit = () => { job.mail.betreff = subj.value; job.mail.text = txt.value; autoGrow(txt); saveJobSoon(job); updatePlzWarn(job); updateSendBar(job); };
  subj.addEventListener('input', onEdit);
  txt.addEventListener('input', onEdit);
  autoGrow(txt);
  const onResize = () => autoGrow(txt);
  window.addEventListener('resize', onResize);
  onLeave(() => window.removeEventListener('resize', onResize));
  byId('aiGo').onclick = () => runMailEdit(job, byId('aiWish').value.trim());
  byId('aiWish').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); byId('aiGo').click(); } });
  byId('mUndo').onclick = () => {
    const prev = job.mail_verlauf.pop();
    if (!prev) return;
    job.mail = { betreff: prev.betreff, text: prev.text };
    subj.value = job.mail.betreff;
    txt.value = job.mail.text;
    autoGrow(txt);
    byId('mUndo').disabled = !job.mail_verlauf.length;
    saveJobSoon(job);
    updatePlzWarn(job);
    updateSendBar(job);
    toast('Vorherige Fassung wiederhergestellt.');
  };
  updatePlzWarn(job);
  updateSendBar(job);
}

async function runMailEdit(job, wish) {
  if (!wish) { toast('Bitte zuerst hinschreiben, was an der Mail anders sein soll.', true); byId('aiWish').focus(); return; }
  const btn = byId('aiGo');
  const subj = byId('mSubj');
  const txt = byId('mText');
  const adapt = byId('btnAdapt');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span> Claude ändert die Mail …';
  subj.disabled = true;
  txt.disabled = true;
  if (adapt) adapt.disabled = true;
  const reset = () => {
    if (S.job !== job) return;
    btn.disabled = false;
    btn.textContent = 'Ändern lassen';
    subj.disabled = false;
    txt.disabled = false;
    if (adapt) adapt.disabled = false;
  };
  try {
    const vars = Object.assign(auftragVars(job.auftrag), { betreff: job.mail.betreff, text: job.mail.text, wunsch: wish });
    const r = await api('/api/claude/start', { kind: 'mail', prompt: fill(S.prompts.mail, vars), schema: JSON.stringify(SCHEMA_MAIL), model: S.settings.modell || 'opus' });
    const live = { searches: 0, fetches: 0, steps: [], result: null };
    const w = watchTask(r.task, {
      onLines: (lines) => lines.forEach((l) => parseEvent(l, live)),
      onError: (e) => toast(e.message, true),
      onDone: async (pr) => {
        reset();
        const res = live.result;
        if (!res || res.is_error) { toast(explainError(`${(res && res.result) || ''} ${pr.stderr || ''}`).replace('Die Suche ist', 'Die Änderung ist'), true); return; }
        const d = extractJson(res);
        if (!d || !d.text) { toast('Claude hat keine lesbare Mail geliefert. Bitte noch einmal versuchen.', true); return; }
        job.mail_verlauf.push({ betreff: job.mail.betreff, text: job.mail.text, zeit: nowIso(), grund: wish });
        job.mail = { betreff: String(d.betreff || job.mail.betreff), text: String(d.text) };
        if (wish === ANPASSEN_WUNSCH) job.auftrag_geaendert = false;
        try { await saveJob(job); } catch (e) { toast(e.message, true); }
        if (S.job === job) {
          if (wish === ANPASSEN_WUNSCH) { rerender(job); } else {
            subj.value = job.mail.betreff;
            txt.value = job.mail.text;
            autoGrow(txt);
            byId('aiWish').value = '';
            byId('mUndo').disabled = false;
            updatePlzWarn(job);
            updateSendBar(job);
          }
          toast('Mail geändert. Bitte kurz durchlesen.');
        }
      },
    });
    onLeave(() => w.stop());
  } catch (e) { reset(); toast(explainError(e.message) === 'Die Suche ist fehlgeschlagen.' ? e.message : explainError(e.message), true); }
}

async function openSendDialog(job) {
  const sel = selectedList(job);
  if (!sel.length) return;
  const test = !!S.settings.testmodus;
  try { S.status = await api('/api/status'); } catch (e) { /* alter Stand reicht */ }
  const weg = (S.status && S.status.mailWeg) || '';
  const konto = weg === 'microsoft' && S.status.microsoft && S.status.microsoft.konto ? ` (${S.status.microsoft.konto})` : '';
  showModal(`
    <h2>${test ? 'Test-Versand' : 'Anfrage jetzt senden?'}</h2>
    <p>${test ? `Der Testmodus ist an: Alle ${sel.length} Mails gehen an <b>${esc(S.settings.email)}</b>, nicht an die Speditionen.` : `Die Mail geht <b>einzeln</b> an ${sel.length === 1 ? 'diese Spedition' : `diese ${sel.length} Speditionen`}:`}</p>
    <ul class="recip" id="recip">${sel.map((s) => `<li data-id="${esc(s.id)}"><span>${esc(s.name)}<br><span class="small muted">${esc(test ? S.settings.email : s.email)}</span><span class="small err-line" style="color:var(--red)"></span></span><span class="st">bereit</span></li>`).join('')}</ul>
    <p class="small muted">Betreff: ${esc(job.mail.betreff)}<br>Versand über: ${esc(wegName(weg) + konto)}</p>
    ${weg === 'outlook' ? '<p class="small muted">Falls Outlook fragt, ob ein Programm E-Mails in Ihrem Namen senden darf: bitte „Zulassen“ wählen.</p>' : ''}
    <div class="actions" id="sendActions"><button class="btn primary big" id="goSend">${test ? 'Testmails senden' : 'Jetzt senden'}</button><button class="btn" id="noSend">Abbrechen</button></div>`);
  byId('noSend').onclick = hideModal;
  byId('goSend').onclick = async () => {
    byId('sendActions').innerHTML = '<span class="spin" style="width:1.4rem;height:1.4rem"></span><span>Wird gesendet …</span>';
    let ok = 0;
    for (const s of sel) {
      const li = document.querySelector(`#recip li[data-id="${CSS.escape(s.id)}"]`);
      const st = li.querySelector('.st');
      st.textContent = 'sendet …';
      const to = test ? S.settings.email : s.email;
      const subject = test ? `[TEST an ${s.name}] ${job.mail.betreff}` : job.mail.betreff;
      const entry = { spedition: s.id, name: s.name, email: s.email, an: to, betreff: subject, zeit: nowIso(), test };
      try {
        const r = await api('/api/mail/send', { to, subject, body: fullBody(job) });
        if (!r.ok) throw new Error(r.fehler || 'unbekannter Fehler');
        Object.assign(entry, { ok: true, weg: r.weg, konto: r.konto || '', zeit: r.zeit || entry.zeit });
        if (!test) { s.ausgewaehlt = false; s.erneut = false; }
        st.textContent = 'gesendet ✓';
        st.className = 'st ok';
        ok += 1;
      } catch (e) {
        Object.assign(entry, { ok: false, fehler: mailError(e.message) });
        st.textContent = 'Fehler';
        st.className = 'st err';
        li.querySelector('.err-line').innerHTML = '<br>' + esc(entry.fehler);
      }
      job.versand.push(entry);
      try { await saveJob(job); } catch (e) { /* nächster Versuch speichert mit */ }
    }
    byId('sendActions').innerHTML = `<div style="flex:1"><b>${ok} von ${sel.length}</b> ${test ? 'Testmails' : 'Anfragen'} gesendet.</div><button class="btn primary" id="closeSend">Fertig</button>`;
    byId('closeSend').onclick = () => { hideModal(); rerender(job); };
  };
}

/* ---------- Einstellungen ---------- */
function outlookText(st) {
  const o = st.outlook || {};
  if (!st.windows) return 'Nur unter Windows verfügbar.';
  if (!o.klassisch) return 'Das klassische Outlook-Programm wurde nicht gefunden.';
  if (!o.profil) return 'Outlook ist installiert, aber noch nicht eingerichtet.';
  if (o.neuesOutlook) return 'Gefunden. Hinweis: Sie nutzen das neue Outlook. Falls der Versand nicht klappt, bitte Microsoft 365 wählen.';
  return 'Gefunden. Die Mails erscheinen in Outlook unter „Gesendete Elemente“.';
}
async function renderSettings() {
  const st = await api('/api/status');
  S.status = st;
  const s = S.settings;
  const weg = s.mailWeg || (st.mailWeg !== 'probe' ? st.mailWeg : 'outlook');
  const ms = st.microsoft || {};
  const upd = st.update || {};
  main.innerHTML = `
    <a class="back" href="#/">&larr; Zurück</a>
    <h1>Einstellungen</h1>
    <p class="muted" style="margin-bottom:1rem">Änderungen werden sofort gespeichert. <span id="saved" class="small"></span></p>
    <p class="small" style="margin-top:-.4rem"><a href="#/einrichtung/1">Einrichtung noch einmal Schritt für Schritt durchgehen</a></p>
    ${st.probe ? '<div class="notice info"><b>Probebetrieb:</b> Mails werden nur als Datei abgelegt, nicht gesendet.</div>' : ''}
    <section class="card">
      <h2>Ihre Angaben</h2>
      <label>Signatur <span class="hint">(steht unter jeder Anfrage, bitte Telefon und E-Mail ergänzen)</span><textarea id="sSig" rows="6">${esc(s.signatur)}</textarea></label>
      <label>Ihre E-Mail-Adresse <span class="hint">(für Testmails und den Testmodus)</span><input id="sEmail" type="email" value="${esc(s.email)}" placeholder="vorname.nachname@firma.de"></label>
    </section>
    <section class="card">
      <h2>Mailversand</h2>
      <label class="radio${weg === 'outlook' ? ' on' : ''}"><input type="radio" name="weg" value="outlook"${weg === 'outlook' ? ' checked' : ''}><span><b>Outlook-Programm auf diesem Computer</b><span class="muted small">${esc(outlookText(st))}</span></span></label>
      <label class="radio${weg === 'microsoft' ? ' on' : ''}"><input type="radio" name="weg" value="microsoft"${weg === 'microsoft' ? ' checked' : ''}><span><b>Microsoft 365 (Anmeldung im Browser)</b><span class="muted small">${ms.verbunden ? 'Verbunden' + (ms.konto ? ' als ' + esc(ms.konto) : '') + '.' : 'Für das neue Outlook oder Outlook im Browser. Noch nicht angemeldet.'}</span></span></label>
      <div id="msBox" class="actions" style="margin-bottom:1rem">${ms.verbunden ? '<button class="btn" id="msLogout">Bei Microsoft abmelden</button>' : '<button class="btn" id="msLogin">Mit Microsoft anmelden</button>'}</div>
      <div class="checks"><label><input type="checkbox" id="sTest"${s.testmodus ? ' checked' : ''}><span><b>Testmodus:</b> Alle Anfragen gehen an Ihre eigene E-Mail-Adresse, nichts geht an Speditionen.</span></label></div>
      <div class="actions"><button class="btn" id="btnTestMail">Testmail an mich senden</button><span id="testMailRes" class="small"></span></div>
    </section>
    <section class="card">
      <h2>Claude</h2>
      <div class="kv"><div>Claude Code</div><div>${st.claude.gefunden ? '<span class="pill">gefunden</span> <span class="mono small">' + esc(st.claude.pfad) + '</span>' : '<span class="pill red">nicht gefunden</span>'}</div></div>
      <label>Modell für Suche und Mail<select id="sModel">${Object.entries(MODELLE).map(([k, v]) => `<option value="${k}"${s.modell === k ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <div class="actions"><button class="btn" id="btnClaudeTest">Verbindung zu Claude testen</button><span id="claudeRes" class="small"></span></div>
    </section>
    <section class="card">
      <h2>Programm</h2>
      <div class="kv"><div>Version</div><div>${esc(st.version)}</div><div>Zuletzt nachgesehen</div><div id="updGeprueft">${esc(fmtDate(upd.geprueft) || 'noch nie')}</div></div>
      <p class="small muted">Neue Versionen kommen von selbst: Das Tool sieht bei jedem Start nach und spielt sie ein. Ihre Aufträge und Einstellungen bleiben dabei erhalten.</p>
      <div id="updBox">${updateBoxHtml(upd, false)}</div>
      <div class="actions"><button class="btn" id="btnUpdCheck"${upd.aktiv ? '' : ' disabled'}>Nach Updates suchen</button>${upd.vorherige ? `<button class="btn ghost" id="btnUpdBack">Zurück zu Version ${esc(upd.vorherige)}</button>` : ''}</div>
      <div class="actions"><button class="btn" id="btnWunsch">Wunsch oder Problem an Alex schreiben</button></div>
    </section>
    <section class="card">
      <h2>Daten</h2>
      <div class="kv"><div>Aufträge gespeichert in</div><div class="mono">${esc(st.datenOrdner)}</div></div>
      <div class="actions"><button class="btn" id="btnFolder">Ordner öffnen</button><button class="btn danger" id="btnQuit">Tool beenden</button></div>
    </section>`;

  const bindUpdNow = () => { const b = byId('btnUpdNow'); if (b) b.onclick = () => runUpdate(false); };
  bindUpdNow();
  byId('btnUpdCheck').onclick = async () => {
    const btn = byId('btnUpdCheck');
    btn.disabled = true;
    byId('updBox').innerHTML = '<p class="small muted">Es wird nachgesehen …</p>';
    try {
      const nu = await api('/api/update/pruefen', {});
      if (S.status) S.status.update = nu;
      byId('updBox').innerHTML = updateBoxHtml(nu, true);
      byId('updGeprueft').textContent = fmtDate(nu.geprueft) || 'noch nie';
      bindUpdNow();
    } catch (e) {
      byId('updBox').innerHTML = `<p class="small" style="color:var(--red)">${esc(updateFehler(e.message))}</p>`;
    }
    btn.disabled = false;
  };
  const back = byId('btnUpdBack');
  if (back) {
    back.onclick = async () => {
      if (!(await confirmBox(`Zurück zu Version ${upd.vorherige}?`, 'Das Tool startet dafür kurz neu. Ihre Aufträge und Einstellungen bleiben erhalten. Die neuere Version wird danach nicht mehr von selbst installiert.', 'Zurück zur vorherigen Version', 'Abbrechen'))) return;
      runUpdate(true);
    };
  }
  byId('btnWunsch').onclick = () => openWunsch('');

  let t = null;
  const persist = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      try { await saveSettings(); byId('saved') && (byId('saved').textContent = 'Gespeichert ✓'); } catch (e) { toast('Speichern hat nicht geklappt: ' + e.message, true); }
    }, 400);
  };
  onLeave(() => { if (t) { clearTimeout(t); saveSettings().catch(() => {}); } });
  byId('sSig').addEventListener('input', (e) => { s.signatur = e.target.value; persist(); });
  byId('sEmail').addEventListener('input', (e) => { s.email = e.target.value.trim(); e.target.classList.toggle('bad', !!s.email && !emailOk(s.email)); persist(); });
  byId('sTest').addEventListener('change', (e) => { s.testmodus = e.target.checked; persist(); });
  byId('sModel').addEventListener('change', (e) => { s.modell = e.target.value; persist(); });
  document.querySelectorAll('input[name=weg]').forEach((r) => r.addEventListener('change', () => {
    s.mailWeg = r.value;
    s.testmailOk = '';
    document.querySelectorAll('.radio').forEach((x) => x.classList.toggle('on', x.querySelector('input').checked));
    persist();
  }));

  const login = byId('msLogin');
  if (login) {
    login.onclick = async () => {
      try {
        const r = await api('/api/microsoft/login', {});
        window.open(r.url, '_blank');
        login.disabled = true;
        login.textContent = 'Warte auf die Anmeldung im neuen Fenster …';
        const started = Date.now();
        const iv = setInterval(async () => {
          if (Date.now() - started > 10 * 60 * 1000) { clearInterval(iv); return; }
          try {
            const st2 = await api('/api/status');
            if (st2.microsoft && st2.microsoft.verbunden) {
              clearInterval(iv);
              s.mailWeg = 'microsoft';
              await saveSettings().catch(() => {});
              toast('Mit Microsoft verbunden.');
              leave();
              renderSettings();
            }
          } catch (e) { /* weiter warten */ }
        }, 3000);
        onLeave(() => clearInterval(iv));
      } catch (e) { toast(e.message, true); }
    };
  }
  const logout = byId('msLogout');
  if (logout) logout.onclick = async () => { await api('/api/microsoft/logout', {}); toast('Abgemeldet.'); leave(); renderSettings(); };

  byId('btnTestMail').onclick = async () => {
    const out = byId('testMailRes');
    if (!emailOk(s.email)) { out.innerHTML = '<span style="color:var(--red)">Bitte oben zuerst Ihre E-Mail-Adresse eintragen.</span>'; return; }
    await saveSettings().catch(() => {});
    out.innerHTML = '<span class="muted">wird gesendet …</span>';
    try {
      const r = await api('/api/mail/send', { to: s.email, subject: 'Testmail aus dem Speditions-Tool', body: 'Diese Testmail zeigt, dass der Versand aus dem Speditions-Tool funktioniert.\n\n' + String(s.signatur || '').trim() + '\n' });
      if (!r.ok) throw new Error(r.fehler);
      s.testmailOk = nowIso();
      saveSettings().catch(() => {});
      out.innerHTML = `<span style="color:var(--green-dark);font-weight:700">Gesendet über ${esc(wegName(r.weg))}${r.konto ? ' (' + esc(r.konto) + ')' : ''}. Bitte im Posteingang nachsehen.</span>`;
    } catch (e) { out.innerHTML = `<span style="color:var(--red)">${esc(mailError(e.message))}</span>`; }
  };

  byId('btnClaudeTest').onclick = async () => {
    const out = byId('claudeRes');
    const btn = byId('btnClaudeTest');
    btn.disabled = true;
    out.innerHTML = '<span class="muted">Claude wird gefragt, das dauert etwa 10 bis 30 Sekunden …</span>';
    const r = await claudeTesten(s.modell || 'opus');
    if (r.abgebrochen || !byId('claudeRes')) return;
    btn.disabled = false;
    if (r.ok) {
      s.claudeOk = nowIso();
      saveSettings().catch(() => {});
      out.innerHTML = '<span style="color:var(--green-dark);font-weight:700">Claude antwortet. Alles bereit.</span>';
    } else {
      const login = claudeFehlerArt(r.fehler) === 'anmelden';
      out.innerHTML = `<span style="color:var(--red)">${login ? 'Claude ist auf diesem Computer nicht angemeldet.' : esc(explainError(r.fehler).replace('Die Suche ist fehlgeschlagen.', 'Claude hat nicht geantwortet.'))}</span>${login ? ' <a href="#/einrichtung/3">Zur Anmeldung</a>' : ''}`;
    }
  };

  byId('btnFolder').onclick = () => api('/api/open-folder', {}).catch((e) => toast(e.message, true));
  byId('btnQuit').onclick = async () => {
    if (!(await confirmBox('Tool beenden?', 'Laufende Suchen werden dabei abgebrochen. Zum Starten wieder „Speditions-Anfragen“ doppelklicken.', 'Beenden', 'Abbrechen'))) return;
    try { await api('/api/quit', {}); } catch (e) { /* beendet */ }
    main.innerHTML = '<div class="card"><h2>Das Tool ist beendet.</h2><p>Sie können dieses Fenster schließen. Zum Starten wieder „Speditions-Anfragen“ doppelklicken.</p></div>';
  };
}

/* ---------- Start ---------- */
async function boot() {
  try {
    const [st, settings] = await Promise.all([api('/api/status'), api('/api/settings')]);
    S.status = st;
    S.settings = defaults(settings);
    const [p1, p2] = await Promise.all([fetch('/prompts/recherche.md').then((r) => r.text()), fetch('/prompts/mail-aendern.md').then((r) => r.text())]);
    S.prompts.recherche = p1;
    S.prompts.mail = p2;
  } catch (e) {
    main.innerHTML = `<div class="notice err"><b>Das Tool antwortet nicht.</b> ${esc(e.message)}</div>`;
    return;
  }
  const erstesMal = !S.settings.eingerichtet;
  let speichern = false;
  if (erstesMal) {
    S.settings.eingerichtet = true;
    if (!S.settings.mailWeg && S.status.mailWeg && S.status.mailWeg !== 'probe') S.settings.mailWeg = S.status.mailWeg;
    speichern = true;
  }
  // Installations from before the guided setup that are already filled in count as set up.
  if (!S.settings.einrichtung) {
    S.settings.einrichtung = !erstesMal && sigOk() && emailOk(S.settings.email) ? 'fertig' : 'offen';
    speichern = true;
  }
  if (speichern) await saveSettings().catch(() => {});
  const fv = byId('footVersion');
  if (fv) fv.textContent = 'Version ' + (S.status.version || '');
  const fw = byId('footWunsch');
  if (fw) fw.onclick = () => openWunsch('');
  // Not set up yet: open the guided setup instead of the start page.
  if (S.settings.einrichtung !== 'fertig' && !sessionStorage.getItem('einrichtungSpaeter') && /^(#\/?)?$/.test(location.hash)) {
    history.replaceState(null, '', '#/einrichtung');
  }
  window.addEventListener('hashchange', route);
  await route();
  setInterval(() => { api('/api/status').then((st) => { S.status = st; }).catch(() => {}); }, 120000);
}
boot();

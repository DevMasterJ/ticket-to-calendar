/**
 * ticket2cal Gmail add-on: Apps Script side (Google APIs over REST, cards, settings).
 * Parsing lives in Parsers.js / Core.js.
 */

// ------------------------------------------------------------------ platform for Parsers.js / Core.js

var PLATFORM = {
  b64ToText: function (s, websafe) {
    return Utilities.newBlob(decodeB64(s, websafe)).getDataAsString('UTF-8');
  },
  b64ToBytes: function (s) {
    return decodeB64(s, false);
  },
  bytesToText: function (bytes, charset) {
    try {
      return Utilities.newBlob(bytes).getDataAsString(charset);
    } catch (err) {
      return Utilities.newBlob(bytes).getDataAsString('UTF-8');
    }
  },
  formatInZone: function (date, tz) {
    return Utilities.formatDate(date, tz, "yyyy-MM-dd'T'HH:mm");
  },
  pdfTexts: function (pdfs) {
    return drivePdfTexts(pdfs);
  }
};

function decodeB64(s, websafe) {
  if (Array.isArray(s)) return s;
  s = String(s);
  while (s.length % 4) s += '=';
  return websafe ? Utilities.base64DecodeWebSafe(s) : Utilities.base64Decode(s);
}

// ------------------------------------------------------------------ REST helpers

var DRIVE_API = 'https://www.googleapis.com/drive/v3/';
var DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
var CAL_API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
var PEOPLE_API = 'https://people.googleapis.com/v1/';

function request(method, url, payload, contentType) {
  var r = {method: method, url: url, muteHttpExceptions: true,
           headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}};
  if (payload !== undefined) {
    r.payload = typeof payload === 'string' || Array.isArray(payload) ? payload : JSON.stringify(payload);
    r.contentType = contentType || 'application/json';
  }
  return r;
}

function check(resp, what) {
  var code = resp.getResponseCode();
  if (code >= 300) throw new Error(what + ' failed (' + code + '): ' + resp.getContentText().slice(0, 300));
  var t = resp.getContentText('UTF-8');
  return t ? JSON.parse(t) : {};
}

function api(method, url, payload, contentType) {
  return check(UrlFetchApp.fetchAll([request(method, url, payload, contentType)])[0], method.toUpperCase() + ' ' + url.split('?')[0]);
}

function apiAll(requests, what) {
  if (!requests.length) return [];
  return UrlFetchApp.fetchAll(requests).map(function (resp) { return check(resp, what); });
}

// ------------------------------------------------------------------ Gmail (only the open email)

/** The add-on may only read the email that's open, via its raw source (parsed by Mime.js). No search. */
var MAIL = {
  messages: {},
  get: function (id) {
    if (!this.messages[id]) throw new Error('Only the open email can be read');
    return this.messages[id];
  }
};

/** Loads the open email (contextual trigger or a card action) and returns its id. */
function loadCurrent(e) {
  GmailApp.setCurrentMessageAccessToken(e.gmail.accessToken);
  var m = GmailApp.getMessageById(e.gmail.messageId);
  var id = m.getId();
  if (!MAIL.messages[id]) MAIL.messages[id] = parseRawMessage(m.getRawContent(), id);
  return id;
}

/** pdf refs {msgId, partId, name} -> byte arrays, from the open email. */
function pdfBytes(pdfs) {
  return pdfs.map(function (p) {
    var part = walkParts(MAIL.get(p.msgId).payload, []).filter(function (x) { return x.partId === p.partId; })[0];
    var body = part && part.body || {};
    if (body.b64) return decodeB64(body.b64, false);
    if (body.latin1) return body.latin1.split('').map(function (c) { return c.charCodeAt(0); });
    throw new Error('Attachment ' + p.name + ' not found');
  });
}

// ------------------------------------------------------------------ Drive

function multipart(meta, bytes, mime) {
  var b = 'ticket2cal' + Date.now();
  var head = Utilities.newBlob('--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'
    + JSON.stringify(meta) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n').getBytes();
  var tail = Utilities.newBlob('\r\n--' + b + '--').getBytes();
  return {payload: head.concat(bytes, tail), contentType: 'multipart/related; boundary=' + b};
}

/** PDF text via Drive's PDF -> Google Doc conversion (free), cached per attachment for 6 hours. */
function drivePdfTexts(pdfs) {
  var cache = CacheService.getUserCache();
  var keys = pdfs.map(function (p) { return 'pdf:' + p.msgId + ':' + p.partId; });
  var hit = cache.getAll(keys);
  var todo = pdfs.map(function (p, i) { return i; }).filter(function (i) { return hit[keys[i]] === undefined; });
  var texts = keys.map(function (k) { return hit[k]; });
  if (!todo.length) return texts;
  var bytes = pdfBytes(todo.map(function (i) { return pdfs[i]; }));
  // Each PDF becomes a temporary Google Doc; whatever happens, every Doc that got created is deleted again.
  var made = UrlFetchApp.fetchAll(todo.map(function (i, k) {
    var mp = multipart({name: 'ticket2cal-tmp-' + pdfs[i].name, mimeType: 'application/vnd.google-apps.document'},
                       bytes[k], 'application/pdf');
    return request('post', DRIVE_UPLOAD + '?uploadType=multipart&ocrLanguage=hr&fields=id', mp.payload, mp.contentType);
  })).map(function (r) { return r.getResponseCode() < 300 ? JSON.parse(r.getContentText()).id : null; });
  var ids = made.filter(Boolean);
  try {
    var exported = UrlFetchApp.fetchAll(ids.map(function (id) {
      return request('get', DRIVE_API + 'files/' + id + '/export?mimeType=text/plain');
    }));
    var n = 0;
    todo.forEach(function (i, k) {
      if (!made[k]) { texts[i] = ''; return; }
      var r = exported[n++];
      var t = r.getResponseCode() < 300 ? r.getContentText('UTF-8').replace(/^\uFEFF/, '') : '';
      texts[i] = t;
      try { if (t.length < 40000) cache.put(keys[i], t, 21600); } catch (err) { /* cache full / too big */ }
    });
  } finally {
    if (ids.length) UrlFetchApp.fetchAll(ids.map(function (id) { return request('delete', DRIVE_API + 'files/' + id); }));
  }
  if (made.indexOf(null) >= 0 && !ids.length) throw new Error('Drive couldn\'t read the ticket PDF');
  return texts;
}

function driveFolder() {
  var props = PropertiesService.getUserProperties();
  var id = props.getProperty('folderId');
  if (id) {
    var f = UrlFetchApp.fetchAll([request('get', DRIVE_API + 'files/' + id + '?fields=id,trashed')])[0];
    if (f.getResponseCode() < 300 && !JSON.parse(f.getContentText()).trashed) return id;
  }
  // The folder this add-on made before (drive.file only lists the add-on's own files), e.g. after "Delete saved data".
  var q = "name = 'Ulaznice' and mimeType = 'application/vnd.google-apps.folder' and trashed = false";
  var found = api('get', DRIVE_API + 'files?pageSize=1&orderBy=createdTime&fields=files(id)&q=' + encodeURIComponent(q)).files || [];
  id = found.length ? found[0].id
    : api('post', DRIVE_API + 'files?fields=id', {name: 'Ulaznice', mimeType: 'application/vnd.google-apps.folder'}).id;
  props.setProperty('folderId', id);
  return id;
}

/** Email PDFs -> the Drive folder (private until the event exists). -> [{id, fileUrl, title, mimeType}] */
function uploadPdfs(pdfs) {
  if (!pdfs.length) return [];
  var folder = driveFolder();
  var bytes = pdfBytes(pdfs);
  var resp = UrlFetchApp.fetchAll(pdfs.map(function (p, i) {
    var mp = multipart({name: p.name, parents: [folder]}, bytes[i], 'application/pdf');
    return request('post', DRIVE_UPLOAD + '?uploadType=multipart&fields=id,name,webViewLink', mp.payload, mp.contentType);
  }));
  var files = resp.map(function (r) { return r.getResponseCode() < 300 ? JSON.parse(r.getContentText()) : null; });
  if (files.indexOf(null) >= 0) {
    trashFiles(files.filter(Boolean).map(function (f) { return f.id; }));
    check(resp.filter(function (r) { return r.getResponseCode() >= 300; })[0], 'Drive upload');
  }
  return files.map(attachment);
}

/** PDFs uploaded through the upload page: already in Drive. */
function uploadedFiles(ids) {
  return ids.map(function (id) { return attachment(api('get', DRIVE_API + 'files/' + id + '?fields=id,name,webViewLink')); });
}

function attachment(f) {
  return {id: f.id, fileUrl: f.webViewLink, title: f.name, mimeType: 'application/pdf'};
}

function trashFiles(ids) {
  if (ids.length) UrlFetchApp.fetchAll(ids.map(function (id) { return request('patch', DRIVE_API + 'files/' + id, {trashed: true}); }));
}

/**
 * Gives the guests read access. Without invitations, Drive mustn't email anyone either, so guests without a
 * Google account (Drive can only share with them by email) are skipped. -> list of problems, for the result card.
 */
/** Google's own reason from a failed Drive call, short. */
function driveError(resp) {
  var e = safeJson(resp.getContentText(), {}).error || {};
  var msg = e.message || ('HTTP ' + resp.getResponseCode());
  return msg.length > 160 ? msg.slice(0, 157) + '...' : msg;
}

function shareFiles(ids, guests, invite) {
  var problems = {};
  guests.forEach(function (g) {
    var perm = {type: 'user', role: 'reader', emailAddress: g};
    var url = function (id, mail) { return DRIVE_API + 'files/' + id + '/permissions?sendNotificationEmail=' + mail; };
    var resp = UrlFetchApp.fetchAll(ids.map(function (id) { return request('post', url(id, false), perm); }));
    ids.forEach(function (id, i) {
      if (resp[i].getResponseCode() < 300) return;
      if (!invite) {
        problems[g] = g + ': not shared (' + driveError(resp[i]) + '). With invitations on, the tickets are shared by email.';
        return;
      }
      var r = UrlFetchApp.fetchAll([request('post', url(id, true), perm)])[0];
      if (r.getResponseCode() >= 300) problems[g] = g + ': couldn\'t share the tickets (' + driveError(r) + ')';
    });
  });
  return Object.keys(problems).map(function (g) { return problems[g]; });
}

// ------------------------------------------------------------------ Calendar

/** The most recently created event made from this email, or null. */
function findExisting(eventKey) {
  var r = api('get', CAL_API + '?maxResults=20&privateExtendedProperty=' + encodeURIComponent('gmailMessageId=' + eventKey));
  return (r.items || []).sort(function (a, b) { return a.created < b.created ? 1 : -1; })[0] || null;
}

// ------------------------------------------------------------------ contacts & settings

function settings() {
  var p = PropertiesService.getUserProperties().getProperties();
  // an Anthropic key saved by an older version (with the Claude fallback): not used any more, don't keep it
  if (p.claudeKey) PropertiesService.getUserProperties().deleteProperty('claudeKey');
  return {
    nicknames: safeJson(p.nicknames, {}),
    duration: +(p.duration || 120),
    reminder: p.reminder || 'default'
  };
}

function safeJson(s, fallback) {
  try { return s ? JSON.parse(s) : fallback; } catch (err) { return fallback; }
}

function searchContacts(query) {
  var found = {}, list = [];
  var bases = [PEOPLE_API + 'people:searchContacts', PEOPLE_API + 'otherContacts:search'];
  var cache = CacheService.getUserCache();
  if (!cache.get('contactsWarm')) {           // the API wants an empty "warm-up" search before real ones
    apiAll(bases.map(function (b) { return request('get', b + '?query=&readMask=names,emailAddresses'); }), 'Contacts');
    cache.put('contactsWarm', '1', 1800);
  }
  apiAll(bases.map(function (b) {
    return request('get', b + '?pageSize=10&readMask=names,emailAddresses&query=' + encodeURIComponent(query));
  }), 'Contacts search').forEach(function (r) {
    (r.results || []).forEach(function (res) {
        var p = res.person, name = ((p.names || [])[0] || {}).displayName || '';
        (p.emailAddresses || []).forEach(function (e) {
          if (!found[e.value.toLowerCase()]) { found[e.value.toLowerCase()] = 1; list.push({name: name, email: e.value}); }
        });
    });
  });
  return list;
}

/** names / emails -> emails. Throws a user-readable Error when a name can't be resolved. */
function resolveGuests(items) {
  var s = settings(), emails = [], learned = false;
  items.forEach(function (n) {
    n = n.trim();
    if (!n) return;
    var picked = /<([^<>\s]+@[^<>\s]+)>/.exec(n);
    if (picked) { emails.push(picked[1]); return; }
    if (n.indexOf('@') >= 0) { emails.push(n); return; }
    if (s.nicknames[n.toLowerCase()]) { emails.push(s.nicknames[n.toLowerCase()]); return; }
    var c = searchContacts(n);
    if (!c.length) throw new Error('No contact found for "' + n + '". Type their email address instead.');
    if (c.length > 1) {
      throw new Error('Several contacts match "' + n + '": ' + c.slice(0, 5).map(function (x) {
        return x.name + ' (' + x.email + ')';
      }).join(', ') + '. Pick one from the suggestions while typing.');
    }
    emails.push(c[0].email);
    s.nicknames[n.toLowerCase()] = c[0].email;
    learned = true;
  });
  if (learned) PropertiesService.getUserProperties().setProperty('nicknames', JSON.stringify(s.nicknames));
  return uniq(emails);
}

/** Suggestions for the "Add guest" field. */
function onGuestSuggest(e) {
  var q = (formValue(e, 'guest')[0] || '').trim(), prefix = '';
  var out = [];
  if (q.length >= 2 && q.indexOf('<') < 0) {
    var s = settings(), ql = q.toLowerCase(), seen = {};
    Object.keys(s.nicknames).forEach(function (n) {
      if (n.indexOf(ql) === 0) { out.push(cap(n) + ' <' + s.nicknames[n] + '>'); seen[s.nicknames[n].toLowerCase()] = 1; }
    });
    try {
      searchContacts(q).forEach(function (c) {
        if (!seen[c.email.toLowerCase()]) out.push((c.name || c.email) + ' <' + c.email + '>');
      });
    } catch (err) { console.warn(err); }
  }
  var sug = CardService.newSuggestions();
  out.slice(0, 10).forEach(function (x) { sug.addSuggestion(prefix + x); });
  return CardService.newSuggestionsResponseBuilder().setSuggestions(sug).build();
}

function cap(n) {
  return n.charAt(0).toUpperCase() + n.slice(1);
}

// ------------------------------------------------------------------ cards: helpers

function fmtInput(L, allday) {
  return pad2(L.d) + '.' + pad2(L.mo) + '.' + L.y + (allday ? '' : ' ' + fmtTime(L));
}

/** "19.06.2027 19:30", "19.6.2027.", "2027-06-19 19:30"; base = start, for end fields that only have a time. */
function parseInput(s, allday, base) {
  s = String(s || '').trim();
  var m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?(?:\s*(?:u\s*)?(\d{1,2})[:.](\d{2}))?$/.exec(s);
  var L = null;
  if (m) L = {y: +m[3], mo: +m[2], d: +m[1], h: m[4] ? +m[4] : null, mi: m[5] ? +m[5] : 0};
  m = m || /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(s);
  if (!L && m) L = {y: +m[1], mo: +m[2], d: +m[3], h: m[4] ? +m[4] : null, mi: m[5] ? +m[5] : 0};
  if (!L && base) {
    m = /^(\d{1,2})[:.](\d{2})$/.exec(s);
    if (m) L = {y: base.y, mo: base.mo, d: base.d, h: +m[1], mi: +m[2]};
  }
  if (!L) return null;
  if (allday) { L.h = 0; L.mi = 0; }
  if (L.h === null || !validLocal(L)) return null;
  return L;
}

function input(name, title, value, hint, multiline) {
  var w = CardService.newTextInput().setFieldName(name).setTitle(title).setValue(value || '');
  if (hint) w.setHint(hint);
  if (multiline) w.setMultiline(true);
  return w;
}

function button(text, fn, params, filled) {
  var a = CardService.newAction().setFunctionName(fn);
  if (params) a.setParameters(params);
  var b = CardService.newTextButton().setText(text).setOnClickAction(a);
  if (filled) b.setTextButtonStyle(CardService.TextButtonStyle.FILLED);
  return b;
}

function textPara(html) {
  return CardService.newTextParagraph().setText(html);
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function notify(text) {
  return CardService.newActionResponseBuilder().setNotification(CardService.newNotification().setText(text)).build();
}

function replaceCard(card) {
  return CardService.newActionResponseBuilder().setNavigation(CardService.newNavigation().updateCard(card)).build();
}

function formValue(e, name) {
  var f = e.commonEventObject.formInputs || {};
  return f[name] && f[name].stringInputs ? f[name].stringInputs.value : [];
}

function pdfRef(p) {
  return {name: p.name, msgId: p.msgId, partId: p.partId};
}

// ------------------------------------------------------------------ cards

/** Google lets people untick permissions on the consent screen; ask again for all of them (not inside a try). */
function requireAllScopes() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
}

function onHomepage() {
  requireAllScopes();
  var s = settings();
  var names = Object.keys(s.nicknames);
  return CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('Ticket to Calendar'))
    .addSection(CardService.newCardSection()
      .addWidget(textPara('Open a ticket email (Eventim, Entrio, mojekarte, Lisinski, CoreEvent, …) and this panel '
        + 'shows the event it found. Check it, add guests, and press <b>Create event</b>. The ticket PDFs go to '
        + 'Drive folder "Ulaznice" and are shared with the guests.'))
      .addWidget(textPara('Nicknames: ' + (names.length ? esc(names.join(', ')) : '<i>none yet</i>')))
      .addWidget(button('Settings', 'onSettingsButton')))
    .build();
}

function onGmailMessage(e) {
  requireAllScopes();
  try {
    var res = extract(loadCurrent(e));
    if (!res.ev) return [noTicketCard(res)];
    return [eventCard(res, res.ev, res.notes, e)];
  } catch (err) {
    return [errorCard('Couldn\'t read this email', err)];
  }
}

function errorCard(title, err) {
  console.error(err && err.stack || err);
  return CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle(title))
    .addSection(CardService.newCardSection().addWidget(textPara(esc(err && err.message || err))))
    .build();
}

function noTicketCard(res) {
  var params = {msgId: res.msgId};
  var section = CardService.newCardSection()
    .addWidget(textPara('No ticket found in this email.' + res.notes.map(function (n) {
      return '<br><br><i>' + esc(n) + '</i>';
    }).join('')))
    .addWidget(button('Create event anyway', 'onManual', params));
  return CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('Ticket to Calendar').setSubtitle(res.subject))
    .addSection(section).build();
}

function onManual(e) {
  try {
    var res = extract(loadCurrent(e));
    return replaceCard(eventCard(res, null, ['Fill in the details below.'], e));
  } catch (err) {
    console.error(err && err.stack || err);
    return notify('Couldn\'t read this email: ' + (err && err.message || err));
  }
}

/** The editable event form for a freshly read email. ev may be null (manual entry). */
function eventCard(res, ev, notes, e) {
  var s = settings();
  var f = ev ? finalizeEvent(ev, s.duration) : null;
  var allday = f ? f.allday : false;
  var userTz = e && e.commonEventObject && e.commonEventObject.timeZone && e.commonEventObject.timeZone.id;
  var base = {msgId: res.msgId, eventKey: res.eventKey, subject: res.subject,
              pdfs: res.pdfs.map(pdfRef), notes: notes || [], tz: ev ? TZ_NAME : (userTz || TZ_NAME)};
  return buildEventCard(base, {
    title: f ? f.title : res.subject,
    allday: allday,
    start: f ? fmtInput(f.start, allday) : '',
    end: f ? (allday || !sameDay(f.start, f.end) ? fmtInput(f.end, allday) : fmtTime(f.end)) : '',
    location: f ? f.location : '',
    details: f ? f.details : '',
    tickets: res.pdfs.map(function (p, i) { return String(i); })
      .concat(uploadsFor(res.msgId).map(function (u) { return 'u:' + u.id; })),
    people: [],
    added: [],
    invite: true,
    reminder: s.reminder
  });
}

/** Current form values (to rebuild the card after adding/removing a guest). */
function formState(e) {
  var p = e.commonEventObject.parameters;
  var one = function (n) { return formValue(e, n)[0] || ''; };
  return {
    title: one('title'), allday: formValue(e, 'allday').length > 0, start: one('start'), end: one('end'),
    location: one('location'), details: one('details'), tickets: formValue(e, 'tickets'),
    people: formValue(e, 'people'), added: JSON.parse(p.added || '[]'), invite: formValue(e, 'invite').length > 0,
    guest: one('guest'), reminder: formValue(e, 'reminder').join(',')
  };
}

function buildEventCard(base, st) {
  var s = settings();
  var card = CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle(st.title || 'New event')
      .setSubtitle(st.start ? st.start + (st.end ? ' – ' + st.end : '') : base.subject));

  var top = CardService.newCardSection();
  var existing = null;
  try { existing = findExisting(base.eventKey); } catch (err) { console.warn(err); }
  if (existing) {
    top.addWidget(CardService.newDecoratedText().setTopLabel('Already in your calendar')
      .setText(esc(existing.summary || '')).setWrapText(true)
      .setButton(CardService.newTextButton().setText('Open')
        .setOpenLink(CardService.newOpenLink().setUrl(existing.htmlLink))));
  }
  base.notes.forEach(function (n) { top.addWidget(textPara('<i>' + esc(n) + '</i>')); });
  if (existing || base.notes.length) card.addSection(top);

  card.addSection(CardService.newCardSection().setHeader('Event')
    .addWidget(input('title', 'Title', st.title))
    .addWidget(CardService.newDecoratedText().setText('All day')
      .setSwitchControl(CardService.newSwitch().setFieldName('allday').setValue('1').setSelected(st.allday)))
    .addWidget(input('start', 'Start', st.start, st.allday ? 'dd.mm.yyyy' : 'dd.mm.yyyy hh:mm'))
    .addWidget(input('end', 'End', st.end, 'hh:mm, or a date. Empty = ' + s.duration + ' min'))
    .addWidget(input('location', 'Where', st.location))
    .addWidget(input('details', 'Details', st.details, null, true))
    .addWidget(reminderInput(st.reminder))
    .addWidget(textPara('<font color="#5f6368">Pick up to 5. None picked = no reminder.</font>')));

  var tickets = CardService.newCardSection().setHeader('Tickets');
  var uploads = uploadsFor(base.msgId);
  if (base.pdfs.length || uploads.length) {
    var sel = CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('tickets');
    base.pdfs.forEach(function (p, i) { sel.addItem(p.name, String(i), st.tickets.indexOf(String(i)) >= 0); });
    uploads.forEach(function (u) { sel.addItem(u.name + ' (uploaded)', 'u:' + u.id, st.tickets.indexOf('u:' + u.id) >= 0); });
    tickets.addWidget(sel);
  } else {
    tickets.addWidget(textPara('<i>No ticket PDF in this email.</i>'));
  }
  var seen = uploads.map(function (u) { return u.id; });
  var upUrl = uploadUrl(base.msgId);
  if (upUrl) {
    tickets.addWidget(CardService.newButtonSet()
      .addButton(CardService.newTextButton().setText('Upload ticket PDF')
        .setOpenLink(CardService.newOpenLink().setUrl(upUrl)
          .setOpenAs(CardService.OpenAs.OVERLAY).setOnClose(CardService.OnClose.RELOAD_ADD_ON)))
      .addButton(CardService.newTextButton().setText('Refresh').setOnClickAction(CardService.newAction()
        .setFunctionName('onRefreshTickets')
        .setParameters({base: JSON.stringify(base), added: JSON.stringify(st.added), seen: JSON.stringify(seen)}))));
  } else {
    tickets.addWidget(textPara('<i>Uploading a ticket needs the upload page deployed in this copy '
      + '(see README: Script property UPLOAD_DEPLOYMENT).</i>'));
  }
  card.addSection(tickets);

  var params = {base: JSON.stringify(base), added: JSON.stringify(st.added)};
  var guests = CardService.newCardSection().setHeader('Guests');
  var nick = Object.keys(s.nicknames).sort();
  if (nick.length) {
    var people = CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('people');
    nick.forEach(function (n) { people.addItem(cap(n), s.nicknames[n], st.people.indexOf(s.nicknames[n]) >= 0); });
    guests.addWidget(people);
  }
  st.added.forEach(function (g, i) {
    var m = /^(.*?)\s*<(.+)>$/.exec(g);
    guests.addWidget(CardService.newDecoratedText().setText(esc(m ? m[1] || m[2] : g)).setBottomLabel(m ? m[2] : '')
      .setButton(CardService.newTextButton().setText('✕').setOnClickAction(CardService.newAction()
        .setFunctionName('onRemoveGuest').setParameters({base: params.base, added: params.added, idx: String(i)}))));
  });
  guests.addWidget(input('guest', 'Add guest', st.guest || '', 'Type a name, pick a suggestion, or an email address')
      .setSuggestionsAction(CardService.newAction().setFunctionName('onGuestSuggest'))
      .setOnChangeAction(CardService.newAction().setFunctionName('onAddGuest').setParameters(params)))
    .addWidget(CardService.newDecoratedText().setText('Email invitations to guests')
      .setSwitchControl(CardService.newSwitch().setFieldName('invite').setValue('1').setSelected(st.invite)));
  card.addSection(guests);

  card.setFixedFooter(CardService.newFixedFooter()
    .setPrimaryButton(button(existing ? 'Create another event' : 'Create event', 'onCreate', params, true)));
  return card.build();
}

function onAddGuest(e) {
  var p = e.commonEventObject.parameters, st = formState(e);
  var v = st.guest.trim();
  // Gmail also fires this when the empty field loses focus (e.g. clicking a reminder): an empty response is an
  // error there, so redraw the card with what's on it now.
  if (!v) return replaceCard(buildEventCard(JSON.parse(p.base), st));
  var email;
  try { email = resolveGuests([v])[0]; } catch (err) { return notify(err.message); }
  var label = /<.+>/.test(v) ? v : (v.indexOf('@') >= 0 ? v : cap(v) + ' <' + email + '>');
  var already = st.added.concat(st.people).some(function (g) {
    var m = /<([^<>]+)>\s*$/.exec(g);
    return (m ? m[1] : g).trim().toLowerCase() === email.toLowerCase();
  });
  if (!already) st.added.push(label);
  st.guest = '';
  return replaceCard(buildEventCard(JSON.parse(p.base), st));
}

/** After uploading: rebuild with the form as it is, newly uploaded tickets ticked. */
function onRefreshTickets(e) {
  var p = e.commonEventObject.parameters, st = formState(e), base = JSON.parse(p.base);
  var seen = JSON.parse(p.seen || '[]');
  var fresh = uploadsFor(base.msgId).filter(function (u) { return seen.indexOf(u.id) < 0; });
  fresh.forEach(function (u) { st.tickets.push('u:' + u.id); });
  var card = buildEventCard(base, st);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(card))
    .setNotification(CardService.newNotification().setText(fresh.length
      ? fresh.length + ' uploaded ticket' + (fresh.length > 1 ? 's' : '') + ' added' : 'No new uploads'))
    .build();
}

function onRemoveGuest(e) {
  var p = e.commonEventObject.parameters, st = formState(e);
  st.added.splice(+p.idx, 1);
  return replaceCard(buildEventCard(JSON.parse(p.base), st));
}

// ------------------------------------------------------------------ reminder

/** Reminder choices: value = minutes before the start; 'default' = the calendar's own default reminders.
 *  A choice is stored as a comma list ("1440,120"); empty = no reminder. */
var REMINDERS = [['default', 'Calendar default'], ['30', '30 minutes before'], ['60', '1 hour before'],
  ['120', '2 hours before'], ['180', '3 hours before'], ['1440', '1 day before'], ['2880', '2 days before'],
  ['10080', '1 week before']];

function reminderList(value) {
  if (value === 'none') return [];                       // older single choice
  return String(value || '').split(',').filter(function (v) {
    return REMINDERS.some(function (r) { return r[0] === v; });
  });
}

function reminderInput(value) {
  var chosen = reminderList(value);
  var sel = CardService.newSelectionInput().setType(CardService.SelectionInputType.MULTI_SELECT)
    .setTitle('Reminders').setFieldName('reminder').setMultiSelectMaxSelectedItems(5);
  REMINDERS.forEach(function (r) { sel.addItem(r[1], r[0], chosen.indexOf(r[0]) >= 0); });
  return sel;
}

/** Calendar API "reminders" for a choice. The calendar default can't be mixed with own reminders, so picked
 *  times win over it. All-day events start at midnight: day reminders go off at 9:00 (1 day before = 9:00 the
 *  day before), shorter ones at 9:00 the day before too. */
function reminders(value, allday) {
  var list = reminderList(value);
  var mins = list.filter(function (v) { return v !== 'default'; }).map(function (v) {
    var m = parseInt(v, 10);
    return allday ? Math.ceil(m / 1440) * 1440 - 9 * 60 : m;
  }).filter(function (m, i, a) { return a.indexOf(m) === i; }).slice(0, 5);
  if (!mins.length) return list.length ? {useDefault: true} : {useDefault: false, overrides: []};
  return {useDefault: false, overrides: mins.map(function (m) { return {method: 'popup', minutes: m}; })};
}

function onCreate(e) {
  requireAllScopes();
  var p = e.commonEventObject.parameters, st = formState(e), base = JSON.parse(p.base);
  loadCurrent(e);
  var allday = st.allday;
  var start = parseInput(st.start, allday);
  if (!start) return notify(allday ? 'Start: use a real date, dd.mm.yyyy' : 'Start: use a real date and time, dd.mm.yyyy hh:mm');
  var endText = st.end.trim();
  var end = endText ? parseInput(endText, allday, start) : (allday ? start : addMinutes(start, settings().duration));
  if (!end) return notify('End: use hh:mm or a real date, dd.mm.yyyy hh:mm');
  var order = function (L) { return localIso(L); };
  if (!allday && /^\d{1,2}[:.]\d{2}$/.test(endText) && order(end) <= order(start)) end = addMinutes(end, 24 * 60);  // 22:00 – 01:00
  if (allday ? localDate(end) < localDate(start) : order(end) <= order(start)) return notify('End is before the start');
  var title = st.title.trim() || base.subject;

  // A second press while the first one is still running (or right after) would make a duplicate event
  // and share the tickets twice. Deliberately adding another event later is still possible.
  var lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return notify('Already creating the event…');
  try {
    var dup = findExisting(base.eventKey);
    if (dup && Date.now() - new Date(dup.created).getTime() < 120000) {
      return notify('An event from this email was created less than 2 minutes ago, so this looks like a double click. To add another one, try again in a minute.');
    }
    return createEvent(base, st, start, end, allday, title);
  } finally {
    lock.releaseLock();
  }
}

function createEvent(base, st, start, end, allday, title) {
  var tz = base.tz || TZ_NAME;
  var guests;
  try {
    guests = resolveGuests(st.people.concat(st.added, st.guest ? [st.guest] : []));
  } catch (err) {
    return notify(err.message);
  }
  var pdfs = st.tickets.filter(function (i) { return !/^u:/.test(i); }).map(function (i) { return base.pdfs[+i]; });
  var uploaded = st.tickets.filter(function (i) { return /^u:/.test(i); }).map(function (i) { return i.slice(2); });
  var invite = st.invite;

  // 1. tickets into Drive, still private  2. the event  3. only then share the tickets with the guests.
  // If the event can't be created, the new uploads are removed again and nobody got anything.
  var created, files = [], fresh = [], problems = [];
  try {
    fresh = uploadPdfs(pdfs);
    files = fresh.concat(uploadedFiles(uploaded));
    var body = {
      summary: title,
      location: st.location.trim(),
      description: [st.details.trim(), 'Iz emaila: ' + base.subject].filter(Boolean).join('\n\n'),
      start: allday ? {date: localDate(start)} : {dateTime: localIso(start), timeZone: tz},
      end: allday ? {date: localDate(addMinutes(end, 24 * 60))} : {dateTime: localIso(end), timeZone: tz},
      attendees: guests.map(function (g) { return {email: g}; }),
      attachments: files.map(function (f) { return {fileUrl: f.fileUrl, title: f.title, mimeType: f.mimeType}; }),
      extendedProperties: {private: {gmailMessageId: base.eventKey}},
      reminders: reminders(st.reminder, allday)
    };
    created = api('post', CAL_API + '?supportsAttachments=true&sendUpdates=' + (guests.length && invite ? 'all' : 'none'), body);
  } catch (err) {
    console.error(err.stack || err);
    try { trashFiles(fresh.map(function (f) { return f.id; })); } catch (e2) { console.warn(e2); }
    return notify('Failed: ' + err.message);
  }
  setUploads(base.msgId, uploadsFor(base.msgId).filter(function (u) { return uploaded.indexOf(u.id) < 0; }));
  try { PropertiesService.getUserProperties().setProperty('reminder', st.reminder || 'none'); } catch (err) { console.warn(err); }
  if (guests.length && files.length) {
    try {
      problems = shareFiles(files.map(function (f) { return f.id; }), guests, invite);
    } catch (err) {
      console.error(err.stack || err);
      problems = ['Tickets not shared: ' + err.message];
    }
  }

  var f = {start: start, end: end, allday: allday};
  var n = files.length;
  var card = CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('✓ Event created'))
    .addSection(CardService.newCardSection()
      .addWidget(CardService.newDecoratedText().setTopLabel(whenText(f)).setText('<b>' + esc(title) + '</b>').setWrapText(true))
      .addWidget(textPara((guests.length ? (invite ? 'Invited: ' : 'Guests (not emailed): ') + esc(guests.join(', '))
                                         : 'No guests') + '<br>'
        + (n ? n + ' ticket PDF' + (n > 1 ? 's' : '') + ' attached' : 'No PDF attached')
        + problems.map(function (x) { return '<br><font color="#d93025">' + esc(x) + '</font>'; }).join('')))
      .addWidget(CardService.newTextButton().setText('Open in Calendar')
        .setOpenLink(CardService.newOpenLink().setUrl(created.htmlLink))))
    .build();
  return replaceCard(card);
}

// ------------------------------------------------------------------ settings

function onSettings() {
  requireAllScopes();
  return CardService.newUniversalActionResponseBuilder().displayAddOnCards([settingsCard()]).build();
}

function onSettingsButton() {
  return CardService.newActionResponseBuilder().setNavigation(CardService.newNavigation().pushCard(settingsCard())).build();
}

function settingsCard() {
  var s = settings();
  var lines = Object.keys(s.nicknames).sort().map(function (n) { return n + ' = ' + s.nicknames[n]; }).join('\n');
  return CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('Settings'))
    .addSection(CardService.newCardSection().setHeader('Nicknames')
      .addWidget(textPara('One per line: <b>name = email</b>. Typing the name under Guests suggests that address. '
        + 'Guests you pick from your contacts are added here automatically.'))
      .addWidget(input('nicknames', 'Nicknames', lines, 'ana = ana@example.com', true)))
    .addSection(CardService.newCardSection().setHeader('Event')
      .addWidget(input('duration', 'Length when the email has no end time (minutes)', String(s.duration))))
    .addSection(CardService.newCardSection().setHeader('Your data')
      .addWidget(textPara('Deletes the nicknames, settings and the list of uploaded tickets this add-on keeps for you. '
        + 'Your calendar events and the files in your Ulaznice Drive folder stay; delete those in Calendar and Drive.'))
      .addWidget(button('Delete saved data', 'onForgetData')))
    .setFixedFooter(CardService.newFixedFooter().setPrimaryButton(button('Save', 'onSaveSettings', null, true)))
    .build();
}

function onForgetData() {
  PropertiesService.getUserProperties().deleteAllProperties();
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText('Saved data deleted'))
    .setNavigation(CardService.newNavigation().updateCard(settingsCard()))
    .build();
}

function onSaveSettings(e) {
  var nick = {}, bad = [];
  (formValue(e, 'nicknames')[0] || '').split('\n').forEach(function (line) {
    if (!line.trim()) return;
    var m = /^\s*(.+?)\s*[=:]\s*(\S+@\S+)\s*$/.exec(line);
    if (m) nick[m[1].toLowerCase()] = m[2];
    else bad.push(line.trim());
  });
  if (bad.length) return notify('Not "name = email": ' + bad.join(', '));
  var duration = parseInt(formValue(e, 'duration')[0], 10);
  if (!(duration > 0)) return notify('Length must be a number of minutes');
  var props = PropertiesService.getUserProperties();
  props.setProperties({nicknames: JSON.stringify(nick), duration: String(duration)});
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText('Saved'))
    .setNavigation(CardService.newNavigation().updateCard(settingsCard()))
    .build();
}

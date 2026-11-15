/**
 * ticket2cal: event extraction, ported from ~/.local/share/ticket2cal/ticket2cal.py.
 * Pure JavaScript: no Apps Script services here, so test/run.js can run it in Node against real emails.
 * Platform-specific bits (base64, time zones, PDF text) come from the global PLATFORM object
 * (set in Addon.js for Apps Script, in test/run.js for Node).
 *
 * Times are "local" objects {y, mo, d, h, mi} in TZ_NAME, or absolute Date objects converted with zagrebLocal().
 * Every parser returns null or {title, start, end, allday?, location, details, pdfs?, order?}.
 */

var TZ_NAME = 'Europe/Zagreb';

// ------------------------------------------------------------------ small helpers

function plural(n) {
  return n + ' ulaznic' + (n === 1 ? 'a' : 'e');
}

function local(y, mo, d, h, mi) {
  return {y: +y, mo: +mo, d: +d, h: +(h || 0), mi: +(mi || 0)};
}

function pad2(n) {
  return (n < 10 ? '0' : '') + n;
}

/** {y,mo,d,h,mi} -> "2026-10-06T20:00:00" (wall time in TZ_NAME) */
function localIso(L) {
  return L.y + '-' + pad2(L.mo) + '-' + pad2(L.d) + 'T' + pad2(L.h) + ':' + pad2(L.mi) + ':00';
}

function localDate(L) {
  return L.y + '-' + pad2(L.mo) + '-' + pad2(L.d);
}

/** Wall-clock arithmetic (no DST involved, fine for event lengths). */
function addMinutes(L, minutes) {
  var t = new Date(Date.UTC(L.y, L.mo - 1, L.d, L.h, L.mi) + minutes * 60000);
  return local(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes());
}

function sameDay(a, b) {
  return a.y === b.y && a.mo === b.mo && a.d === b.d;
}

var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function weekday(L) {
  return WEEKDAYS[new Date(Date.UTC(L.y, L.mo - 1, L.d)).getUTCDay()];
}

/** "Sat 19.06.2027" */
function fmtDay(L) {
  return weekday(L) + ' ' + pad2(L.d) + '.' + pad2(L.mo) + '.' + L.y;
}

function fmtTime(L) {
  return pad2(L.h) + ':' + pad2(L.mi);
}

/** Absolute Date -> wall time in TZ_NAME. */
function zagrebLocal(date) {
  return zoneLocal(date, TZ_NAME);
}

function zoneLocal(date, tz) {
  var s = PLATFORM.formatInZone(date, tz);           // "2026-10-06T20:00"
  var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s);
  return local(m[1], m[2], m[3], m[4], m[5]);
}

/** Wall time in time zone tz -> absolute Date. */
function zonedToDate(L, tz) {
  var guess = Date.UTC(L.y, L.mo - 1, L.d, L.h, L.mi);
  for (var i = 0; i < 2; i++) {
    var seen = zoneLocal(new Date(guess), tz);
    guess += Date.UTC(L.y, L.mo - 1, L.d, L.h, L.mi) - Date.UTC(seen.y, seen.mo - 1, seen.d, seen.h, seen.mi);
  }
  return new Date(guess);
}

/** ISO 8601 string; with an offset/Z it's converted to TZ_NAME, without one it's taken as TZ_NAME wall time. */
function parseIsoLocal(s) {
  s = String(s).trim().replace(/\.\d+(?=[+-]|Z|$)/, '');
  var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!m) return null;
  if (!m[7]) return local(m[1], m[2], m[3], m[4], m[5]);
  var off = m[7] === 'Z' ? '+00:00' : m[7].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  return zagrebLocal(new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + (m[6] || '00') + off));
}

function titleCase(s) {
  return s.split(/\s+/).filter(Boolean).map(function (w) {
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ');
}

function uniq(arr) {
  var seen = {}, out = [];
  arr.forEach(function (x) {
    if (!seen.hasOwnProperty(x)) { seen[x] = 1; out.push(x); }
  });
  return out;
}

function nonEmptyLines(text) {
  return text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
}

/** Python's str.strip() + split on \n, with \r normalized. */
function norm(text) {
  return String(text || '').replace(/\r\n?/g, '\n');
}

// ------------------------------------------------------------------ HTML -> text

var ENTITIES = {
  nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", euro: '€', copy: '©', reg: '®',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’', sbquo: '‚', bull: '•', middot: '·', deg: '°', times: '×', shy: '\u00ad',
  scaron: 'š', Scaron: 'Š', ccaron: 'č', Ccaron: 'Č', zcaron: 'ž', Zcaron: 'Ž', cacute: 'ć', Cacute: 'Ć',
  dstrok: 'đ', Dstrok: 'Đ', auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü', szlig: 'ß',
  aacute: 'á', Aacute: 'Á', eacute: 'é', Eacute: 'É', iacute: 'í', Iacute: 'Í', oacute: 'ó', Oacute: 'Ó',
  uacute: 'ú', Uacute: 'Ú', agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  ecirc: 'ê', ocirc: 'ô', acirc: 'â', ccedil: 'ç', ntilde: 'ñ', oslash: 'ø', aring: 'å', odblac: 'ő', udblac: 'ű',
  zwnj: '\u200c', zwj: '\u200d', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009'
};

function decodeEntities(s) {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);?/g, function (all, ent) {
    if (ent.charAt(0) === '#') {
      var code = /^#[xX]/.test(ent) ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      try { return String.fromCodePoint(code); } catch (err) { return all; }
    }
    return ENTITIES.hasOwnProperty(ent) ? ENTITIES[ent] : all;
  });
}

/**
 * One pass over the HTML (the regex version took seconds on broken HTML full of unclosed "<" or "<!--"):
 * comments and script/style blocks dropped, block tags -> newline, other tags removed.
 */
function htmlToText(html) {
  var s = String(html || ''), out = [], i = 0, n = s.length, noClose = {};
  while (i < n) {
    var j = s.indexOf('<', i);
    if (j < 0) { out.push(s.slice(i)); break; }
    out.push(s.slice(i, j));
    if (s.substr(j, 4) === '<!--') {
      var c = s.indexOf('-->', j + 4);
      if (c < 0) break;                                  // unclosed comment: the rest is comment
      i = c + 3;
      continue;
    }
    var k = s.indexOf('>', j + 1);
    if (k < 0) { out.push(s.slice(j)); break; }          // a lone "<" is text
    var m = /^([a-zA-Z][a-zA-Z0-9]*)/.exec(s.slice(j + 1, Math.min(k, j + 20)));
    var name = m ? m[1].toLowerCase() : '';
    i = k + 1;
    if ((name === 'script' || name === 'style') && !noClose[name]) {
      var end = closingTag(s, name, i);
      if (end < 0) noClose[name] = true;                 // never closed: just drop the tag (as before)
      else i = end;
    } else if (/^(?:br|p|div|tr|li|h[1-6]|table)$/.test(name)) {
      out.push('\n');
    }
  }
  s = decodeEntities(out.join('')).replace(/[ \t\u00a0]+/g, ' ');
  return s.replace(/\n\s*\n+/g, '\n\n').trim();
}

/** Index just after "</name ... >" from position from, or -1. */
function closingTag(s, name, from) {
  for (var p = s.indexOf('</', from); p >= 0; p = s.indexOf('</', p + 2)) {
    if (s.substr(p + 2, name.length).toLowerCase() === name && !/[a-zA-Z0-9]/.test(s.charAt(p + 2 + name.length))) {
      var gt = s.indexOf('>', p);
      return gt < 0 ? -1 : gt + 1;
    }
  }
  return -1;
}

// ------------------------------------------------------------------ PDF text (lazy, batched, cached on the pdf object)

function pdfTexts(pdfs) {
  var todo = pdfs.filter(function (p) { return p.text === undefined; });
  if (todo.length) {
    var texts = PLATFORM.pdfTexts(todo);
    todo.forEach(function (p, i) { p.text = norm(texts[i] || '').replace(/[ \t\u00a0]+$/gm, ''); });
  }
  return pdfs.map(function (p) { return p.text; });
}

function pdfText(pdf) {
  return pdfTexts([pdf])[0];
}

// ------------------------------------------------------------------ sellers

/** mojekarte.hr (Kerempuh, HGZ): full ticket data as base64 JSON in the Google Wallet link. */
function parseMojekarte(html) {
  var m = /wallet\.php\?[^"'\s>]*?data=([A-Za-z0-9+\/=_%-]+)/.exec(html || '');
  if (!m) return null;
  var raw = decodeURIComponent(m[1]).replace(/-/g, '+').replace(/_/g, '/');
  while (raw.length % 4) raw += '=';
  var tickets = JSON.parse(PLATFORM.b64ToText(raw, false)).tickets;
  var t = tickets[0];
  var seats = tickets.map(function (x) {
    var section = String(x.ticketSegment).replace(/^[^,]*,\s*/, '');
    return section + ', red ' + x.ticketRow + ', sjedalo ' + x.ticketSeat;
  });
  return {
    title: titleCase(t.perf_name) + ' – ' + t.venueName,
    start: parseIsoLocal(t.eventStartTime),
    end: null,
    location: [t.eventOrganisator || t.venueName, t.venueAddress].filter(Boolean).join(', '),
    details: plural(tickets.length) + ':\n' + seats.join('\n')
  };
}

/** Older mojekarte.hr emails: e-ticket-<order>.pdf, theatre on the first line, "Četvrtak, 05.06.2025. u 20:00 h". */
function parseMojekartePdf(pdfs) {
  var tickets = pdfs.filter(function (p) { return /^e-ticket-\d+\.pdf$/.test(p.name); });
  if (!tickets.length) return null;
  var text = norm(pdfTexts(tickets).join('\n'));
  var lines = nonEmptyLines(text);
  var m = null, i;
  for (i = 0; i < lines.length; i++) {
    m = /^[\p{L}\p{N}_]+, (\d{1,2})\.(\d{1,2})\.(\d{4})\.? u (\d{1,2}):(\d{2})(?: h)?$/u.exec(lines[i]);
    if (m) break;
  }
  if (!m) return null;
  var title = '';
  for (var k = i - 1; k >= 0; k--) {
    if (lines[k].length > 3) { title = lines[k]; break; }
  }
  var seats = [], re = /^(.+)\n(Red \d+, Sjedalo \d+)/gm, s;
  while ((s = re.exec(text))) seats.push(s[1].trim().replace(/\s+CIJENA$/, '') + ', ' + s[2].toLowerCase());
  var theatre = lines.filter(function (l) { return /,\s*OIB/.test(l); })[0] || lines[0];
  return {
    title: title,
    start: local(m[3], m[2], m[1], m[4], m[5]),
    end: null,
    location: theatre.replace(/,\s*OIB.*/, ''),
    details: seats.length ? plural(seats.length) + ':\n' + seats.join('\n') : '',
    pdfs: tickets
  };
}

/** Biletra (Lisinski, CZK Čakovec): everything is in the PDFs. *POT-* = confirmation, tickets.pdf = seats. */
function parseBiletra(sender, pdfs) {
  var lisinski = sender.toLowerCase().indexOf('lisinski.hr') >= 0;
  var names = pdfs.map(function (p) { return p.name.toLowerCase(); });
  if (!lisinski && !(names.indexOf('tickets.pdf') >= 0 && names.some(function (n) { return /pot-\d/.test(n); }))) {
    return null;
  }
  var texts = pdfTexts(pdfs).map(norm);
  if (!lisinski && !texts.some(function (t) { return t.indexOf('Biletra') >= 0; })) return null;
  var title = null, start = null, i, m;
  for (i = 0; i < pdfs.length; i++) {
    var flat = texts[i].split(/\s+/).filter(Boolean).join(' ');
    m = /Ukup\. cij\.\s+\d+\s+(.+?)\s+-\s+(\d{1,2})\.(\d{1,2})\.(\d{4})\.?\s+(\d{1,2}):(\d{2})/.exec(flat);
    if (/POT-\d/.test(pdfs[i].name.toUpperCase()) && m) {
      title = m[1];
      start = local(m[4], m[3], m[2], m[5], m[6]);
      break;
    }
  }
  var seats = [];
  texts.forEach(function (text) {
    var re = /DATUM:\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\.?\s+SAT:\s*(\d{1,2}):(\d{2})([^\n]*)\n\s*(.+)/g, s, n = 0;
    while ((s = re.exec(text))) {
      start = start || local(s[3], s[2], s[1], s[4], s[5]);
      var rest = s[6].replace(/^.*?CIJENA:\s*[\d.,]+\s*EUR\s*/, '').replace(/\s*Operater:.*$/, '').trim();
      seats.push(titleCase(rest || s[7].trim()));
      n++;
    }
    var t = n && biletraTitle(text);
    if (t && (!title || t.indexOf(title) >= 0)) title = t;    // "Jazz Fair Čakovec - Al Di Meola" over "Al Di Meola"
  });
  if (!start) return null;
  var details = seats.length ? plural(seats.length) + ':\n' + seats.join('\n') : '';
  var tickets = pdfs.filter(function (p) { return /^(tickets|ulaznice)\.pdf$/i.test(p.name); });
  if (lisinski) {
    var rest = pdfs.filter(function (p) { return !/KDVL|POT-/.test(p.name.toUpperCase()); });
    return {
      title: title + ' – Lisinski',
      start: start,
      end: null,
      location: 'Koncertna dvorana Vatroslava Lisinskog, Trg Stjepana Radića 4, Zagreb',
      details: details,
      pdfs: tickets.length ? tickets : (rest.length ? rest : pdfs)
    };
  }
  var ticketsText = tickets.map(function (p) { return p.text; }).join('');
  var op = /Operater:\s*[\p{L}\p{N}_]+,\s*(.+?)\s+PDV/u.exec(ticketsText.split(/\s+/).filter(Boolean).join(' '));
  return {
    title: title,
    start: start,
    end: null,
    location: op ? op[1] : '',
    details: details,
    pdfs: tickets.length ? tickets : pdfs
  };
}

/** Event name on a Biletra ticket: after the 12-hex code line, else just before "DATUM:", else the first line. */
function biletraTitle(text) {
  var lines = nonEmptyLines(text);
  var label = /^(?:DATUM|SAT|JIR|ZKI|Operater|Br\. ra|Vrijeme|Powered|PDV|Ulaznica vrijedi|\d)|OIB:|^[0-9a-f]{12}$/i;
  for (var i = 0; i + 1 < lines.length; i++) {
    if (/^[0-9a-f]{12}$/.test(lines[i]) && !label.test(lines[i + 1])) return lines[i + 1].replace(/\.+$/, '');
  }
  for (i = 1; i < lines.length; i++) {
    if (/^DATUM:/.test(lines[i]) && !label.test(lines[i - 1])) return lines[i - 1].replace(/\.+$/, '');
  }
  return lines.length ? lines[0].replace(/\.+$/, '') : '';
}

/** core-event.co: "Datum i vrijeme početka eventa DD. MM. YYYY. HH:MM", address under "Lokacija". */
function parseCoreevent(sender, text) {
  if (sender.toLowerCase().indexOf('core-event') < 0) return null;
  var m = /(?:Datum i vrijeme po\S* eventa|Date and time)\s+(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})\.?\s+(?:u\s+)?(\d{1,2}):(\d{2})/.exec(text);
  if (!m) return null;
  var before = nonEmptyLines(text.slice(0, m.index));
  var heading = before.length ? before[before.length - 1] : '';
  var title = heading, venue = '';
  var cut = heading.lastIndexOf(' / ');
  if (cut >= 0) { title = heading.slice(0, cut); venue = heading.slice(cut + 3); }
  var loc = /(?:Lokacija|Location)\s+([\s\S]+?)\s+(?:Pogledaj na karti|Look on the map)/.exec(text);
  var address = loc ? nonEmptyLines(loc[1]) : [];
  address = address.filter(function (a, i) {
    return !address.slice(0, i).some(function (b) { return b.indexOf(a) >= 0; });
  });
  var order = /(?:Narudžba|Order)\s+#\s*(\d+)/.exec(text);
  var tickets = [], count = 0, re = /^[ \t]*(\d+)x (?!CoreEvent)(.+)$/gm, t;
  while ((t = re.exec(text))) { tickets.push(t[1] + 'x ' + t[2].trim()); count += +t[1]; }
  var details = [];
  if (tickets.length) details.push(plural(count) + ':\n' + tickets.join('\n'));
  if (order) details.push('Narudžba #' + order[1]);
  return {
    title: venue ? title + ' – ' + venue : (title || 'CoreEvent'),
    start: local(m[3], m[2], m[1], m[4], m[5]),
    end: null,
    location: [venue].concat(address).filter(Boolean).join(', '),
    details: details.join('\n')
  };
}

/** Hangtime / Klub Močvara: "Događanje: <title> (DD/MM/YYYY, HH:MM)", venue in EventTicket_*.pdf. */
function parseEventticket(text, pdfs) {
  var tickets = pdfs.filter(function (p) { return p.name.indexOf('EventTicket_') === 0; });
  var m = /Događanje:\s*([\s\S]+?)\s*\((\d{1,2})\/(\d{1,2})\/(\d{4}),\s*(\d{1,2}):(\d{2})\)/.exec(text);
  if (!tickets.length || !m) return null;
  var ticketText = norm(pdfText(tickets[0]));
  var venue = /^(.+)\n(.*\d.*),\n([^\n:\d]+)$/m.exec(ticketText);
  var old = /^Lokacija\n(.+)/m.exec(ticketText);
  var kinds = [], re = /^[ \t]*(\d+) x\s*\n\s*(\S.*?)\s*\n/gm, k;
  while ((k = re.exec(text))) kinds.push(k[1] + 'x ' + k[2].trim());
  var order = /Broj narudžbe:\s*(\d+)/.exec(text);
  var details = [];
  if (kinds.length) details.push(plural(tickets.length) + ':\n' + kinds.join('\n'));
  if (order) details.push('Narudžba #' + order[1]);
  return {
    title: m[1].split(/\s+/).filter(Boolean).join(' '),
    start: local(m[4], m[3], m[2], m[5], m[6]),
    end: null,
    location: venue ? [venue[1], venue[2], venue[3]].map(function (x) { return x.trim(); }).join(', ')
      : old ? old[1].trim().replace(/\s*,\s*/g, ', ') : '',
    details: details.join('\n'),
    pdfs: tickets
  };
}

var MONTHS = {
  sij: 1, vel: 2, 'ožu': 3, tra: 4, svi: 5, lip: 6, srp: 7, kol: 8, ruj: 9, lis: 10, stu: 11, pro: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  maj: 5, okt: 10, dez: 12, dic: 12,
  'már': 3, 'ápr': 4, 'máj': 5, 'jún': 6, 'júl': 7, sze: 9, avg: 8   // hr, en, hu, sl (old Eventim emails)
};

function ticketsSummary(lines) {
  var counts = {}, order = [];
  lines.forEach(function (l) {
    if (!counts[l]) { counts[l] = 0; order.push(l); }
    counts[l]++;
  });
  return plural(lines.length) + ':\n' + order.map(function (l) {
    return counts[l] > 1 ? counts[l] + 'x ' + l : l;
  }).join('\n');
}

/** Eventim family: eventim.hr / .si, oeticket.com, ticketone.it. Current layout first, then the 2022–2025 one. */
function parseEventim(sender, text, html) {
  if (!/eventim|ticketone|oeticket/i.test(sender)) return null;
  return eventimNew(text) || eventimOld(html ? htmlToText(html) : text);
}

function eventimNew(text) {
  var m = /^[ \t]*(?:Datum|Date|Data):\s*\p{L}+\.?,\s*(\d{1,2})[./](\d{1,2})[./](\d{4})(?:,?\s*(\d{1,2})[:.](\d{2})\s*(am|pm)?)?(?:\s*[─–-]\s*(?:\p{L}+\.?,\s*)?(\d{1,2})[./](\d{1,2})[./](\d{4}))?/imu.exec(text);
  if (!m) return null;
  var allday = m[4] === undefined;
  var h = allday ? 0 : +m[4], mi = allday ? 0 : +m[5];
  var ampm = (m[6] || '').toLowerCase();
  if (ampm === 'pm' && h < 12) h += 12;
  else if (ampm === 'am' && h === 12) h = 0;
  var end = m[7] ? local(m[9], m[8], m[7]) : null;
  var before = nonEmptyLines(text.slice(0, m.index));
  var after = text.slice(m.index + m[0].length);
  var cut = /^[ \t]*(?:-{10,}|={10,})/m.exec(after);
  var section = cut ? after.slice(0, cut.index) : after;
  var venue = /^[ \t]*(?:Mjesto održavanja|Venue|Luogo|Veranstaltungsort|Ort|Prizorišče|Kraj):\s*(.+?)\s*$/m.exec(section);
  var kinds = [], re = /^[ \t]*(.+?):\s*(?:(\d+)\s*x\s*)?€/gm, k;
  while ((k = re.exec(section))) {
    if (/naknad|fee|gebühr|commission|strošek/i.test(k[1])) continue;
    kinds.push(k[1].trim().replace(/,\s*(?:Cijena|Price|Prezzo|Preis)\b.*$/, '') + (k[2] && k[2] !== '1' ? ' (' + k[2] + 'x)' : ''));
  }
  var seats = uniq(section.split('\n').filter(function (l) {
    return /\b(?:Red|Row|Fila|Reihe)\b.*\b(?:Mjesto|Seat|Posto|Platz)\b/.test(l);
  }).map(function (l) { return l.trim(); }));
  var links = [], lre = /^[ \t]*(?:E-ulaznica|Download|eTicket|E-Ticket|ticketdirect|E-vstopnic[ae]):\s*(https:\/\/\S+)/gim, l;
  while ((l = lre.exec(text))) links.push(l[1]);
  links = uniq(links);
  var order = /(?:Broj narudžbe|Order number|Numero ordine|Bestellnummer|Številka naročila):\s*(\d+)/.exec(text);
  var details = [];
  if (seats.length || kinds.length) {
    var t = seats.length ? ticketsSummary(seats) : 'Ulaznice: ' + kinds.join(', ');
    if (seats.length && kinds.length) t = t.replace(':\n', ' (' + kinds.join(', ') + '):\n');
    details.push(t);
  }
  if (order) details.push('Narudžba #' + order[1]);
  if (links.length) details.push('Ulaznice (preuzimanje):\n' + links.join('\n'));
  return {
    title: before.length ? before[before.length - 1] : 'Eventim',
    start: local(m[3], m[2], m[1], h, mi),
    end: end,
    allday: allday,
    location: venue ? venue[1].replace(/[\s,.]+$/, '') : '',
    details: details.join('\n\n'),
    order: order ? order[1] : null
  };
}

function eventimOld(text) {
  var start = /Ulaznice za dostavu|Podatki o vstopnicah/.exec(text);
  if (!start) return null;
  var sec = text.slice(start.index);
  var stop = /Najbliži datum isteka|Dodatne usluge|Sažetak|Povzetek/.exec(sec);
  if (stop) sec = sec.slice(0, stop.index);
  var lines = nonEmptyLines(sec).filter(function (l) { return !/^-{5,}$/.test(l); });
  var dateRe = /^\p{L}+,\s*(\d{1,2})\.\s*(\p{L}+)\.?\s+(\d{4}),\s*(\d{1,2}):(\d{2})$/u;
  var idx = [];
  lines.forEach(function (l, i) { if (dateRe.test(l)) idx.push(i); });
  if (!idx.length || idx[0] < 2) return null;
  var tickets = idx.map(function (i, k) {
    var block = lines.slice(i + 1, k + 1 < idx.length ? idx[k + 1] - 2 : lines.length)
      .filter(function (b) { return !/organizator/i.test(b); });
    var kind = block.length && !/^(?:Cijena\b|.* w$)/.test(block[0]) ? block[0] : 'ulaznica';
    var seat = /Sektor:\s*(.+?)\s+Red:\s*(\S+)\s*\/\s*Sjedalo:\s*(\S+)/.exec(block.join(' '));
    return seat ? seat[1] + ', Red ' + seat[2] + ', Sjedalo ' + seat[3] : kind;
  });
  var d = dateRe.exec(lines[idx[0]]);
  var mo = MONTHS[d[2].slice(0, 3).toLowerCase()];
  if (!mo) return null;
  var order = /(?:ID narudžbe|Številka nakupa):?\s*(\d+)/.exec(text);
  var details = [ticketsSummary(tickets)];
  if (order) details.push('Narudžba #' + order[1]);
  return {
    title: lines[idx[0] - 2].replace(/,\s*\d{1,2}\.\d{1,2}\.\d{4}\.?$/, ''),
    start: local(d[3], mo, d[1], d[4], d[5]),
    end: null,
    location: lines[idx[0] - 1],
    details: details.join('\n\n'),
    order: order ? order[1] : null
  };
}

var EN_MONTHS = {january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12};

/** tickets.xtix.ai: "Event will begin at: 22 March 2026 20:00", Place, Address. */
function parseXtix(sender, text) {
  if (sender.toLowerCase().indexOf('xtix') < 0) return null;
  var m = /Event will begin at:\s*(\d{1,2}) ([\p{L}]+) (\d{4}) (\d{1,2}):(\d{2})/u.exec(text);
  if (!m || !EN_MONTHS[m[2].toLowerCase()]) return null;
  var title = /for event «(.+?)»/.exec(text);
  var place = /Place:\s*(.+)/.exec(text);
  var address = /Address:\s*(.+?)\.?\s*$/m.exec(text);
  var cats = [], re = /Category:\s*(.+?)\s*$/gm, c;
  while ((c = re.exec(text))) cats.push(c[1]);
  var order = /Order #(\d+)/.exec(text);
  var details = cats.length ? [plural(cats.length) + ':\n' + cats.join('\n')] : [];
  if (order) details.push('Narudžba #' + order[1]);
  return {
    title: title ? title[1] : 'XTIX',
    start: local(m[3], EN_MONTHS[m[2].toLowerCase()], m[1], m[4], m[5]),
    end: null,
    location: [place, address].filter(Boolean).map(function (x) { return x[1].trim(); }).join(', '),
    details: details.join('\n')
  };
}

function icsTime(value, params) {
  var day = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (day) return {y: +day[1], mo: +day[2], d: +day[3]};   // all-day (festival passes, multi-day events)
  var m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(value);
  if (!m) return null;
  var L = local(m[1], m[2], m[3], m[4], m[5]);
  if (/Z$/.test(value)) return zagrebLocal(new Date(Date.UTC(L.y, L.mo - 1, L.d, L.h, L.mi)));
  var tz = /TZID="?([^;:"]+)/.exec(params);
  if (tz && tz[1] !== TZ_NAME) {
    try { return zagrebLocal(zonedToDate(L, tz[1])); } catch (err) { /* unknown zone: take it as local */ }
  }
  return L;
}

/** Any email with a calendar invite attached (.ics): Entrio, newer Lisinski, ... */
function parseIcs(icsFiles, text) {
  for (var f = 0; f < icsFiles.length; f++) {
    var lines = norm(icsFiles[f]).replace(/\n[ \t]/g, '').split('\n');
    var start = null, end = null, fields = {}, inEvent = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line === 'BEGIN:VEVENT') inEvent = true;
      else if (line === 'END:VEVENT') break;
      else if (inEvent && line.indexOf(':') >= 0) {
        var key = line.slice(0, line.indexOf(':')), value = line.slice(line.indexOf(':') + 1);
        var name = key.split(';')[0], params = key.slice(name.length + 1);
        value = value.replace(/\\n/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
        if (name === 'DTSTART') start = icsTime(value, params);
        else if (name === 'DTEND') end = icsTime(value, params);
        else if (!fields.hasOwnProperty(name)) fields[name] = value;
      }
    }
    if (!start) continue;
    var allday = start.h === undefined;
    if (allday) {
      // DTEND of an all-day event is the day after the last day; ours is the last day itself.
      if (end && end.h === undefined) {
        var last = new Date(Date.UTC(end.y, end.mo - 1, end.d) - 86400000);
        end = {y: last.getUTCFullYear(), mo: last.getUTCMonth() + 1, d: last.getUTCDate()};
        if (Date.UTC(end.y, end.mo - 1, end.d) < Date.UTC(start.y, start.mo - 1, start.d)) end = null;
      } else {
        end = null;
      }
    } else if (end && end.h === undefined) {
      end = null;   // timed start with a date-only end: use the default length
    }
    var kinds = [], re = /^[ \t]*(\S.*?)\s*\(\s*[\d.,]+ EUR\s*\)\s*$/gm, k;
    while ((k = re.exec(text))) kinds.push(k[1].trim());
    return {
      title: (fields.SUMMARY || '').trim(),
      start: start,
      end: end,
      allday: allday,
      location: (fields.LOCATION || '').trim(),
      details: kinds.length ? plural(kinds.length) + ':\n' + kinds.join('\n') : ''
    };
  }
  return null;
}

var INVOICE_PDF = /ra[cč]un|receipt|invoice|PaymentOverview/i;

/** Attach only the tickets: leave out receipts/invoices, unless that would leave nothing. */
function dropInvoices(pdfs) {
  var t = pdfs.filter(function (p) { return !INVOICE_PDF.test(p.name); });
  return t.length ? t : pdfs;
}

if (typeof module !== 'undefined') module.exports = {};   // loaded via vm in tests

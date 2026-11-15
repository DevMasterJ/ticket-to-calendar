/**
 * ticket2cal: from a Gmail message id to an event proposal. Port of main() in ticket2cal.py, minus the CLI.
 * Talks to Gmail only through the MAIL object (Gmail API JSON format=full, or the same shape from Mime.js):
 *   MAIL.get(id) -> message,  MAIL.attachment(msgId, attId) -> base64url,
 *   MAIL.search(query, max) -> [ids]   (optional: missing when the add-on may only read the open email)
 */

function header(msg, name) {
  var hs = (msg.payload && msg.payload.headers) || [];
  name = name.toLowerCase();
  for (var i = 0; i < hs.length; i++) if (hs[i].name.toLowerCase() === name) return hs[i].value;
  return '';
}

function walkParts(part, out) {
  out.push(part);
  (part.parts || []).forEach(function (p) { walkParts(p, out); });
  return out;
}

/** -> {html, text, pdfs: [{name, msgId, partId, attId, data}], ics: [string]} ; PDF bytes are fetched lazily. */
function readMessage(msg) {
  var r = {html: '', text: '', pdfs: [], ics: []};
  walkParts(msg.payload, []).forEach(function (p) {
    var mime = p.mimeType || '', body = p.body || {}, name = p.filename || '';
    var isPdf = name && (mime === 'application/pdf' || /\.pdf$/i.test(name));
    var isIcs = mime === 'text/calendar' || /\.ics$/i.test(name);
    if (isPdf) {
      r.pdfs.push({name: name, msgId: msg.id, partId: p.partId, attId: body.attachmentId || null,
                   data: body.data || null, b64: body.b64 || null, latin1: body.latin1 || null});
    } else if (isIcs) {
      if (body.text !== undefined) r.ics.push(body.text);
      else if (body.b64) r.ics.push(PLATFORM.bytesToText(PLATFORM.b64ToBytes(body.b64), 'utf-8'));
      else if (body.latin1) r.ics.push(bytesStringToText(body.latin1, 'utf-8'));
      else {
        var data = body.data || (body.attachmentId ? MAIL.attachment(msg.id, body.attachmentId) : '');
        if (data) r.ics.push(PLATFORM.b64ToText(data, true));
      }
    } else if (!name && (body.data || body.text)) {
      var t = body.text !== undefined ? body.text : PLATFORM.b64ToText(body.data, true);
      if (mime === 'text/html') r.html += t;
      else if (mime === 'text/plain') r.text += t;
    }
  });
  // Huge emails (newsletters, long threads) would make the parsers slow; tickets are near the top anyway.
  r.html = norm(r.html.slice(0, 1000000));
  r.text = norm(r.text.slice(0, 200000));
  return r;
}

/** 2022–2025 Eventim orders: confirmation ("potvrda"/"potrdilo") and "print@home" email share the order no. */
function eventimCompanion(order, excludeId, wantTickets) {
  if (!MAIL.search) return null;
  var ids = MAIL.search('"' + order + '"', 10);
  for (var i = 0; i < ids.length; i++) {
    if (ids[i] === excludeId) continue;
    var full = MAIL.get(ids[i]);
    var subj = header(full, 'Subject').toLowerCase();
    if (header(full, 'From').toLowerCase().indexOf('eventim') < 0 || /^(re|fwd?):/.test(subj)) continue;
    if (wantTickets ? subj.indexOf('print@home') >= 0 : /potv?rd/.test(subj)) return full;
  }
  return null;
}

/** Ticket PDFs named after the order no. in any email (print@home email, a downloaded ticket I mailed someone). */
function orderPdfs(order) {
  var found = {}, list = [], subjects = [];
  if (!MAIL.search) return {pdfs: [], subjects: []};
  MAIL.search('"' + order + '" has:attachment', 10).forEach(function (id) {
    var full = MAIL.get(id);
    readMessage(full).pdfs.forEach(function (p) {
      if (p.name.indexOf(order) >= 0 && !found[p.name]) {
        found[p.name] = 1;
        list.push(p);
        subjects.push(header(full, 'Subject'));
      }
    });
  });
  return {pdfs: list, subjects: uniq(subjects)};
}

/**
 * Runs the seller parsers on a message. Returns
 *   {msgId, eventKey, subject, sent, sender, notes: [], ev: {...} | null, pdfs: [...], bodyText}
 * ev.start/end are local {y,mo,d,h,mi}; ev.end may be null. ev is null when no parser matched.
 */
function extract(msgId) {
  var msg = MAIL.get(msgId);
  var subject = header(msg, 'Subject'), sent = header(msg, 'Date'), sender = header(msg, 'From');
  var r = readMessage(msg);
  var html = r.html, text = r.text, pdfs = r.pdfs;
  var bodyText = (text || htmlToText(html)).slice(0, 200000);
  var eventKey = msg.id, notes = [];
  var subjL = subject.toLowerCase();

  if (/eventim/i.test(sender + ' ' + subject) && !(/potv?rd/.test(subjL) && !/^(re|fwd?):/.test(subjL))) {
    // An Eventim email that isn't the order confirmation (print@home tickets, invoice, a forward):
    // take the details from the confirmation with the same order no.
    var om = /#\s*(\d{6,})/.exec(bodyText)
      || /(?:narudžb|naročil|nakup)[\p{L}]*\s*(?:broj\s*|številka\s*)?:?\s*#?(\d{6,})/iu.exec(bodyText)
      || /(\d{6,})/.exec(subject);
    var conf = om && eventimCompanion(om[1], msg.id, false);
    if (conf) {
      var cr = readMessage(conf);
      html = cr.html;
      text = cr.text;
      bodyText = (text || htmlToText(html)).slice(0, 200000);
      eventKey = conf.id;
      sender = header(conf, 'From');
      if (subjL.indexOf('print@home') < 0) pdfs = [];
      notes.push('Details from the order confirmation of ' + header(conf, 'Date').slice(0, 25));
    } else if (!MAIL.search && /print@home|ra[cč]un/i.test(subject)) {
      notes.push('Older Eventim order: the event details are in the separate order confirmation email '
        + '("Vaša potvrda o narudžbi"), this one only has the ' + (pdfs.length ? 'ticket PDF.' : 'invoice.'));
    }
  }

  // One seller's parser failing on an odd email must not stop the others (or the sidebar).
  var parsers = [
    function () { return parseMojekarte(html); },
    function () { return parseBiletra(sender, pdfs); },
    function () { return parseCoreevent(sender, bodyText); },
    function () { return parseEventticket(bodyText, pdfs); },
    function () { return parseXtix(sender, bodyText); },
    function () { return parseEventim(sender, bodyText, html); },
    function () { return parseIcs(r.ics, bodyText); },
    function () { return parseMojekartePdf(pdfs); }
  ];
  var ev = null;
  for (var i = 0; i < parsers.length && !ev; i++) {
    try {
      ev = parsers[i]();
      if (ev && !validLocal(ev.start)) ev = null;   // a date like 31.06. or a missing start
      if (ev && ev.end && !validLocal(ev.end)) ev.end = null;
    } catch (err) {
      if (typeof console !== 'undefined') console.warn('parser ' + i + ': ' + (err && err.stack || err));
      ev = null;
    }
  }

  if (ev) {
    if (ev.order && !pdfs.length) {
      var op = orderPdfs(ev.order);
      pdfs = op.pdfs;
      if (pdfs.length) notes.push('Ticket PDF found in: ' + op.subjects.join(', '));
    }
    pdfs = dropInvoices(ev.pdfs !== undefined ? ev.pdfs : pdfs);
    delete ev.pdfs;
    delete ev.order;
  } else {
    pdfs = dropInvoices(pdfs);
  }
  return {msgId: msg.id, eventKey: eventKey, subject: subject, sent: sent, sender: sender,
          notes: notes, ev: ev, pdfs: pdfs, bodyText: bodyText};
}

/** A real calendar date (and time, if it has one): rejects 31.06., 29.02. in a normal year, 24:00. */
function validLocal(L) {
  if (!L || typeof L.y !== 'number' || typeof L.mo !== 'number' || typeof L.d !== 'number') return false;
  if (L.y < 2000 || L.y > 2100 || L.mo < 1 || L.mo > 12 || L.d < 1) return false;
  var days = [31, (L.y % 4 === 0 && L.y % 100 !== 0) || L.y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (L.d > days[L.mo - 1]) return false;
  if (L.h !== undefined && L.h !== null && (L.h < 0 || L.h > 23)) return false;
  if (L.mi !== undefined && L.mi !== null && (L.mi < 0 || L.mi > 59)) return false;
  return true;
}

/** Fills in end/allday defaults. duration in minutes. */
function finalizeEvent(ev, duration) {
  var allday = !!ev.allday;
  var end = ev.end || (allday ? ev.start : addMinutes(ev.start, duration));
  return {title: ev.title, start: ev.start, end: end, allday: allday, location: ev.location || '', details: ev.details || ''};
}

/** The same summary lines the CLI prints (used by the tests and the card). */
function whenText(f) {
  if (f.allday) return fmtDay(f.start) + (sameDay(f.start, f.end) ? '' : ' – ' + fmtDay(f.end)) + ' (all day)';
  return fmtDay(f.start) + ' ' + fmtTime(f.start) + ' – ' + (sameDay(f.start, f.end) ? '' : fmtDay(f.end) + ' ') + fmtTime(f.end);
}

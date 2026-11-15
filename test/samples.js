#!/usr/bin/env node
// Made-up ticket emails (raw source, no real people or orders) through the same code the add-on runs:
// src/Mime.js -> src/Core.js extract() -> finalizeEvent().   node test/samples.js
// Your own recorded emails (test/run.js) stay private; these work for anyone who clones the repo.
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..');

const ctx = {console, Intl, Date, JSON, Math, BigInt, TextDecoder, unescape, encodeURIComponent};
ctx.PLATFORM = {
  b64ToText: (s, websafe) => Buffer.from(s, websafe ? 'base64url' : 'base64').toString('utf8'),
  b64ToBytes: s => Array.from(Buffer.from(s, 'base64')),
  bytesToText: (bytes, cs) => {
    let dec;
    try { dec = new TextDecoder(String(cs).toLowerCase()); } catch (e) { dec = new TextDecoder('utf-8'); }
    return dec.decode(Uint8Array.from(bytes, b => b & 0xff));
  },
  formatInZone: (d, tz) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: tz, year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(d).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  },
  pdfTexts: pdfs => pdfs.map(() => ''),
};
const raw = {};
ctx.MAIL = {get: id => ctx.parseRawMessage(raw[id], id), attachment: () => ''};
vm.createContext(ctx);
for (const f of ['Parsers.js', 'Core.js', 'Mime.js']) vm.runInContext(fs.readFileSync(path.join(root, 'src', f), 'utf8'), ctx, {filename: f});

function email(id, subject, body, ics) {
  const b = 'BOUNDARY42';
  raw[id] = [
    'From: Tickets <noreply@tickets.example>', 'To: you@example.com', `Subject: ${subject}`,
    'Date: Sat, 14 Nov 2026 10:00:00 +0100', 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${b}"`, '',
    `--${b}`, 'Content-Type: text/plain; charset=utf-8', '', body, '',
    ...(ics ? [`--${b}`, 'Content-Type: text/calendar; charset=utf-8; method=PUBLISH',
               'Content-Disposition: attachment; filename="event.ics"', '', ics, ''] : []),
    `--${b}--`, ''].join('\r\n');
}

function check(id, expect) {
  const res = ctx.extract(id);
  if (expect === null) return assert.strictEqual(res.ev, null, id + ': expected no event');
  assert.ok(res.ev, id + ': no event found');
  const f = ctx.finalizeEvent(res.ev, 120);
  const got = {title: f.title, when: ctx.whenText(f), where: f.location};
  for (const k of Object.keys(expect)) assert.strictEqual(got[k], expect[k], `${id} ${k}: ${got[k]}`);
}

email('ics1', 'Your tickets: Jazz Night', 'Thank you for your order. See you there!', [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN', 'BEGIN:VEVENT', 'UID:order-1@tickets.example',
  'DTSTART;TZID=Europe/Zagreb:20261205T200000', 'DTEND;TZID=Europe/Zagreb:20261205T223000',
  'SUMMARY:Jazz Night', 'LOCATION:Example Hall\\, Zagreb', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
check('ics1', {title: 'Jazz Night', where: 'Example Hall, Zagreb'});

email('ics2', 'Festival pass', 'Your festival pass is attached.', [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:order-2@tickets.example',
  'DTSTART;VALUE=DATE:20270710', 'DTEND;VALUE=DATE:20270713', 'SUMMARY:Summer Festival',
  'LOCATION:Riverside Park', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
check('ics2', {title: 'Summer Festival', where: 'Riverside Park'});

email('none', 'Newsletter', 'Nothing to see here, no event in this email.');
check('none', null);

for (const id of ['ics1', 'ics2']) {
  const f = ctx.finalizeEvent(ctx.extract(id).ev, 120);
  console.log(id.padEnd(5), ctx.whenText(f), '|', f.title);
}
console.log('samples OK');

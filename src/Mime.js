/**
 * Minimal RFC 822 / MIME parser: raw email source -> the same shape as a Gmail API message (format=full),
 * so Core.js works unchanged with only the "current message" permission (GmailMessage.getRawContent()).
 *   - partIds like the Gmail API: "" for the root, "0", "1", "0.1", ...
 *   - text parts: body.text (decoded to a JS string using the part's charset)
 *   - other parts: body.b64 (standard base64 of the transfer-decoded bytes)
 * Needs PLATFORM.bytesToText(bytes, charset) and PLATFORM.b64ToBytes(b64).
 *
 * raw: the email as a string. Either one char per byte (latin1) or already decoded text; both are handled.
 */

function parseRawMessage(raw, id) {
  var payload = parseMimePart(String(raw), '');
  return {id: id, payload: payload};
}

function splitHeaderBody(src) {
  var m = /\r?\n\r?\n/.exec(src);
  if (!m) return {head: src, body: ''};
  return {head: src.slice(0, m.index), body: src.slice(m.index + m[0].length)};
}

function parseHeaders(head) {
  var out = [];
  head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach(function (line) {
    var i = line.indexOf(':');
    if (i > 0) out.push({name: line.slice(0, i).trim(), value: decodeWords(rawHeaderText(line.slice(i + 1).trim()))});
  });
  return out;
}

function getHeader(headers, name) {
  name = name.toLowerCase();
  for (var i = 0; i < headers.length; i++) if (headers[i].name.toLowerCase() === name) return headers[i].value;
  return '';
}

/** 8-bit header bytes (UTF-8 subjects without encoded-words) */
function rawHeaderText(s) {
  return /[\u0080-ÿ]/.test(s) && !/[^\u0000-ÿ]/.test(s) ? bytesStringToText(s, 'utf-8') : s;
}

/** RFC 2047 encoded words: =?UTF-8?B?...?=  =?iso-8859-2?Q?...?= (whitespace between words is dropped). */
function decodeWords(s) {
  return s.replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[bBqQ]\?)/g, '$1')
    .replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, function (all, charset, enc, text) {
      try {
        var bytes = enc.toUpperCase() === 'B' ? PLATFORM.b64ToBytes(text)
          : qpBytes(text.replace(/_/g, ' '));
        return PLATFORM.bytesToText(bytes, charset.replace(/\*.*$/, ''));
      } catch (err) {
        return all;
      }
    });
}

/** Content-Type / Content-Disposition: value + params (incl. RFC 2231 name*=UTF-8''..., name*0*=...). */
function parseParams(value) {
  var parts = [], cur = '', q = false;
  for (var i = 0; i < value.length; i++) {
    var c = value.charAt(i);
    if (c === '"' && value.charAt(i - 1) !== '\\') q = !q;
    if (c === ';' && !q) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  var res = {value: parts.shift().trim().toLowerCase(), params: {}}, ext = {};
  parts.forEach(function (p) {
    var eq = p.indexOf('=');
    if (eq < 0) return;
    var k = p.slice(0, eq).trim().toLowerCase(), v = p.slice(eq + 1).trim();
    if (/^".*"$/.test(v)) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    var m = /^([^*]+)\*(\d+)?(\*)?$/.exec(k);
    if (m) {
      (ext[m[1]] = ext[m[1]] || []).push({n: +(m[2] || 0), v: v, enc: !!m[3] || !m[2]});
    } else {
      res.params[k] = v;
    }
  });
  Object.keys(ext).forEach(function (k) {
    var pieces = ext[k].sort(function (a, b) { return a.n - b.n; });
    var charset = 'utf-8', text = '';
    pieces.forEach(function (p, i) {
      var v = p.v;
      if (p.enc && i === 0) {
        var m = /^([^']*)'[^']*'(.*)$/.exec(v);
        if (m) { charset = m[1] || charset; v = m[2]; }
      }
      text += p.enc ? v : encodeURIComponent(v);
    });
    try {
      res.params[k] = PLATFORM.bytesToText(percentBytes(text), charset);
    } catch (err) {
      res.params[k] = text;
    }
  });
  return res;
}

function percentBytes(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) {
    if (s.charAt(i) === '%' && /^[0-9a-fA-F]{2}$/.test(s.substr(i + 1, 2))) {
      out.push(parseInt(s.substr(i + 1, 2), 16));
      i += 2;
    } else {
      out.push(s.charCodeAt(i) & 0xff);
    }
  }
  return out;
}

function qpBytes(s) {
  s = s.replace(/=\r?\n/g, '');
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === '=' && /^[0-9a-fA-F]{2}$/.test(s.substr(i + 1, 2))) {
      out.push(parseInt(s.substr(i + 1, 2), 16));
      i += 2;
    } else {
      var code = s.charCodeAt(i);
      if (code < 0x100) out.push(code);
      else utf8Bytes(c).forEach(function (b) { out.push(b); });
    }
  }
  return out;
}

function utf8Bytes(str) {
  var out = [], u = unescape(encodeURIComponent(str));
  for (var i = 0; i < u.length; i++) out.push(u.charCodeAt(i));
  return out;
}

/** A string that is either one-char-per-byte or already decoded text -> text. */
function bytesStringToText(s, charset) {
  if (/[^\u0000-ÿ]/.test(s)) return s;                    // already decoded
  var bytes = [];
  for (var i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
  return PLATFORM.bytesToText(bytes, charset || 'utf-8');
}

function parseMimePart(src, partId) {
  var hb = splitHeaderBody(src);
  var headers = parseHeaders(hb.head);
  var ct = parseParams(getHeader(headers, 'Content-Type') || 'text/plain; charset=us-ascii');
  var cd = parseParams(getHeader(headers, 'Content-Disposition') || '');
  var mime = ct.value || 'text/plain';
  var filename = cd.params.filename || ct.params.name || '';
  if (filename) filename = decodeWords(filename);
  var part = {partId: partId, mimeType: mime, filename: filename, headers: headers, body: {size: 0}};

  if (/^multipart\//.test(mime) && ct.params.boundary) {
    var b = ct.params.boundary.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
    var chunks = hb.body.split(new RegExp('(?:^|\\r?\\n)--' + b + '(?:--)?[ \\t]*(?=\\r?\\n|$)'));
    chunks = chunks.slice(1, chunks.length - 1);                // drop preamble and epilogue
    part.parts = chunks.map(function (c, i) {
      return parseMimePart(c.replace(/^\r?\n/, ''), partId === '' ? String(i) : partId + '.' + i);
    });
    return part;
  }

  var enc = (getHeader(headers, 'Content-Transfer-Encoding') || '7bit').toLowerCase().trim();
  var isText = /^text\//.test(mime) && !filename || mime === 'text/calendar';
  var body = hb.body;
  if (isText) {
    var charset = ct.params.charset || 'utf-8';
    var text;
    if (enc === 'base64') text = PLATFORM.bytesToText(PLATFORM.b64ToBytes(body.replace(/[^A-Za-z0-9+\/=]/g, '')), charset);
    else if (enc === 'quoted-printable') text = PLATFORM.bytesToText(qpBytes(bytesStringToLatin1(body)), charset);
    else text = bytesStringToText(body, charset);
    part.body = {size: text.length, text: text};
  } else if (enc === 'base64') {
    var b64 = body.replace(/[^A-Za-z0-9+\/=]/g, '');
    part.body = {size: Math.floor(b64.length * 3 / 4), b64: b64};
  } else {
    part.body = {size: body.length, latin1: bytesStringToLatin1(body)};
  }
  return part;
}

/** QP / 7bit content as a one-char-per-byte string, whatever form the raw source came in. */
function bytesStringToLatin1(s) {
  if (!/[^\u0000-ÿ]/.test(s)) return s;
  return utf8Bytes(s).map(function (b) { return String.fromCharCode(b); }).join('');
}

/**
 * Ticket upload page. Gmail's sidebar can't take files, so "Upload ticket PDF" opens this small web page
 * (same Apps Script project, runs as the signed-in user). The PDF goes straight into the user's "Ulaznice"
 * Drive folder and is remembered for that email; the sidebar lists it under Tickets after it reloads.
 */

function uploadsFor(msgId) {
  return JSON.parse(PropertiesService.getUserProperties().getProperty('up:' + msgId) || '[]');
}

function setUploads(msgId, list) {
  var props = PropertiesService.getUserProperties();
  if (list.length) props.setProperty('up:' + msgId, JSON.stringify(list));
  else props.deleteProperty('up:' + msgId);
}

/**
 * The upload page is a separate web app deployment of this project (`clasp create-deployment`). Inside the
 * add-on, ScriptApp.getService().getUrl() returns the add-on's deployment instead, so its id is configured:
 * Script property UPLOAD_DEPLOYMENT (Project Settings -> Script properties), or UPLOAD_CONFIG in an optional
 * src/Config.js (not in the public repo): var UPLOAD_CONFIG = {deployment: 'AKfy...', scriptId: '<this project>'};
 * scriptId keeps a copy of the project ("Make a copy") from using the original's page.
 */
function uploadDeployment() {
  var id = PropertiesService.getScriptProperties().getProperty('UPLOAD_DEPLOYMENT');
  if (id) return id;
  var c = typeof UPLOAD_CONFIG !== 'undefined' ? UPLOAD_CONFIG : null;
  return c && c.deployment && c.scriptId === ScriptApp.getScriptId() ? c.deployment : null;
}

/** URL of the upload page for an email, or null when this copy has no upload page set up yet. */
function uploadUrl(msgId) {
  var id = uploadDeployment();
  return id ? 'https://script.google.com/macros/s/' + id + '/exec?m=' + encodeURIComponent(msgId) : null;
}

function doGet(e) {
  requireAllScopes();
  var msgId = String((e.parameter || {}).m || '');
  if (!/^[0-9a-f]{10,20}$/i.test(msgId)) {
    return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Open this from the add-on in Gmail.</p>');
  }
  var html = UPLOAD_PAGE.replace('%MSG%', msgId);
  return HtmlService.createHtmlOutput(html).setTitle('Upload ticket')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Called from the page: saves one PDF to Drive and remembers it for the email. */
function uploadTicket(msgId, name, b64) {
  if (!/^[0-9a-f]{10,20}$/i.test(msgId)) throw new Error('Bad request');
  var bytes = Utilities.base64Decode(b64);
  if (String.fromCharCode.apply(null, bytes.slice(0, 4).map(function (b) { return b & 0xff; })) !== '%PDF') {
    throw new Error(name + ' is not a PDF');
  }
  name = String(name).replace(/[\\/]/g, '_').slice(0, 200);
  var mp = multipart({name: name, parents: [driveFolder()]}, bytes, 'application/pdf');
  var f = api('post', DRIVE_UPLOAD + '?uploadType=multipart&fields=id,name', mp.payload, mp.contentType);
  var list = uploadsFor(msgId).filter(function (u) {
    if (u.name !== f.name) return true;
    try { api('patch', DRIVE_API + 'files/' + u.id, {trashed: true}); } catch (err) { console.warn(err); }   // same file again
    return false;
  });
  list.push({id: f.id, name: f.name});
  setUploads(msgId, list);
  return f.name;
}

var UPLOAD_PAGE = '<!doctype html><html><head><base target="_top"><style>'
  + 'body{font-family:Roboto,Arial,sans-serif;margin:24px;color:#202124;max-width:520px}'
  + 'h2{font-weight:500;font-size:20px}label.pick{display:block;border:2px dashed #1a73e8;border-radius:12px;'
  + 'padding:32px 16px;text-align:center;color:#1a73e8;cursor:pointer;font-size:16px}'
  + 'input{display:none}#log div{margin:8px 0}.ok{color:#188038}.err{color:#d93025}'
  + '#done{display:none;margin-top:20px;padding:12px;background:#e6f4ea;border-radius:8px}</style></head><body>'
  + '<h2>Upload ticket PDF</h2>'
  + '<label class="pick">Choose PDF file(s)<input id="f" type="file" accept="application/pdf,.pdf" multiple></label>'
  + '<div id="log"></div><div id="done">Done. Close this window and press <b>Refresh</b> under '
  + '<b>Tickets</b> in the Gmail sidebar (on a phone: go back to Gmail and press Refresh).</div>'
  + '<script>'
  + 'var msg="%MSG%";'
  + 'document.getElementById("f").onchange=function(){var files=[].slice.call(this.files);var left=files.length;'
  + 'files.forEach(function(file){var row=document.createElement("div");row.textContent="Uploading "+file.name+"…";'
  + 'document.getElementById("log").appendChild(row);var r=new FileReader();r.onload=function(){'
  + 'var b64=String(r.result).split(",")[1];google.script.run.withSuccessHandler(function(n){'
  + 'row.className="ok";row.textContent="✓ "+n;if(!--left)document.getElementById("done").style.display="block";})'
  + '.withFailureHandler(function(e){row.className="err";row.textContent="✗ "+file.name+": "+e.message;--left;})'
  + '.uploadTicket(msg,file.name,b64);};r.readAsDataURL(file);});};'
  + '</script></body></html>';

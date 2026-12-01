# Ticket to Calendar

A Gmail add-on (Google Apps Script) that turns a ticket email into a Google Calendar event: open the email,
check the title, date, time and venue it found, add the friends you're going with and a reminder, and press
**Create event**. The ticket PDFs are saved to a Drive folder, attached to the event and shared with the guests.
Works in Gmail on the web and in the Gmail app on phones.

Made for **Croatian ticket sellers** (and a few from neighbouring countries). Any email with a calendar (.ics)
invitation works from anywhere, and you can always type an event in by hand. See
[Adapting it to your country](#adapting-it-to-your-country).

**Install:** [Ticket to Calendar on the Google Workspace Marketplace](https://workspace.google.com/marketplace/app/ticket_to_calendar/478655721029)

Website, privacy policy and terms: <https://webmasterj.dev/ticket-to-calendar/>

## How it works

| File | What it does |
|---|---|
| `src/Parsers.js` | One parser per ticket seller, plus `.ics` invitations. Pure JavaScript (no Apps Script services), so it also runs in Node for the tests. |
| `src/Core.js` | `extract(msgId)`: reads the email, runs the parsers, picks the ticket PDFs. |
| `src/Mime.js` | Raw email source → the Gmail API message shape. The add-on may only read the **open** email (`gmail.addons.current.message.readonly`), so it parses `getRawContent()` itself. |
| `src/Addon.js` | The sidebar cards, Calendar/Drive/People calls over REST (`UrlFetchApp` + `ScriptApp.getOAuthToken()`), settings. |
| `src/Upload.js` | A small web page for uploading a ticket PDF yourself (a card can't take files). |

Text inside ticket PDFs comes from Drive's PDF-to-Google-Doc conversion: the add-on uploads the PDF as a
temporary Doc, exports the text and deletes the Doc straight away.

Supported sellers: mojekarte.hr (incl. Kerempuh, HGZ), Biletra (Lisinski, CZK Čakovec), core-event.co,
EventTicket (Hangtime, Močvara), Eventim (eventim.hr, eventim.si, oeticket.com, ticketone.it), xtix, and any
email with an `.ics` invitation (Entrio, …).

## Run your own copy

You need Node.js and a Google account.

```sh
npm install
npx clasp login
npx clasp create --type standalone --title "Ticket to Calendar" --rootDir src   # or copy .clasp.json.example to
                                                                                # .clasp.json and fill in an existing project id
git checkout src/appsscript.json   # clasp create overwrites the manifest with a blank one
npx clasp push --force
```

Then in the Apps Script editor (`npx clasp open-script`): **Deploy → Test deployments → Gmail → Install**.
Open Gmail and the add-on appears in the side panel (on phones: under an email). Google will show an
"unverified app" warning for your own copy; that's normal for personal Apps Script projects.

**Upload page (optional).** To get the "Upload ticket PDF" button, deploy the project as a web app once:

```sh
npx clasp create-deployment -d "ticket upload page"
```

and put the deployment id it prints into the Script property `UPLOAD_DEPLOYMENT` (Project Settings → Script
properties). Web app deployments are frozen versions: after changing `src/Upload.js` or the Drive code, run
`npx clasp create-deployment -i <that id> -d "ticket upload page"` again. The sidebar itself always runs the
latest pushed code.

## Tests

```sh
node test/samples.js
```

runs made-up ticket emails through the same code the add-on uses (`Mime.js` → `Core.js`). Add a sample for
every seller you add.

## Adapting it to your country

1. **Ticket sellers** – add a `parseYourSeller(...)` to `src/Parsers.js` (see the existing ones: each returns
   `null` or `{title, start, end, allday?, location, details}` with local times `{y, mo, d, h, mi}`) and add it to
   the list in `extract()` in `src/Core.js`. Add a made-up email for it to `test/samples.js`.
2. **Time zone** – `TZ_NAME` at the top of `src/Parsers.js` (`Europe/Zagreb`) is the zone parsed times are in;
   `timeZone` in `src/appsscript.json` too.
3. **Croatian text** – a few strings are Croatian: the Drive folder name `Ulaznice` (= tickets; `src/Addon.js`,
   `src/Upload.js`), `Iz emaila:` (= from the email) in the event description, `plural()` and the
   `Ulaznice`/details lines in `src/Parsers.js`, and `ocrLanguage=hr` for the PDF text in `src/Addon.js`.
4. **Dates you type** – the event form uses `dd.mm.yyyy hh:mm` (`parseInput`/`fmtInput` in `src/Addon.js`).

## Permissions

`src/appsscript.json` asks only for what the add-on uses: the open email (not the mailbox), events in calendars you own,
Drive files the add-on creates (`drive.file`), read-only contacts for guest suggestions, and external requests to
Google's own APIs. The privacy policy explains each one: <https://webmasterj.dev/ticket-to-calendar/privacy>.

## Licence

MIT, see [LICENSE](LICENSE).

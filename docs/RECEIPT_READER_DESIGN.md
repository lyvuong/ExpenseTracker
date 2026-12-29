# Receipt Reader: Immich companion container

**Status:** DRAFT. Built so far: the reading test, the endpoint (`worker/index.ts`), "To review" in the app and the container (`receipt-reader/`, set up per its README). The container image has not run on Unraid yet. Written 2026-12-28. Server: Immich v4.0.1 on Unraid (Compose Manager Plus).

## Goal

Snap a receipt, let Immich store it, and find a filled-in draft expense in ExpenseTracker to check and save.

**Not in scope:** saving expenses without review, showing the photo inside ExpenseTracker (it links to Immich instead), changing anything in Immich from the container.

## Overview

```
phone ─▶ Immich ─▶ OCR workflow ─▶ album "Receipts"
                                        │ (checked every 5 min)
                                  receipt-reader (container on Unraid)
                                        │ download photo, Tesseract + parser
                                        ▼ HTTPS, outbound only
                          ExpenseTracker Worker  POST /api/receipts
                                        ▼
                          households/{code}/receiptDrafts
                                        ▼
                          App: "To review" ─▶ expense form ─▶ Save
```

| Part | Where | Job |
|---|---|---|
| Workflow | Immich | Put receipt photos in the album |
| `receipt-reader` | Unraid | Turn new album photos into text and fields |
| `/api/receipts` | Cloudflare Worker | Check the secret, create the draft |
| "To review" | ExpenseTracker | Fill the form, flag duplicates, save or dismiss |

## 1. Immich setup

Workflow:

1. Trigger: asset OCR extraction.
2. Filter: OCR text, regex, something like `total|amount due`. Tune it on real receipts.
3. Action: add to album `Receipts`.

You can also add photos to the album by hand, and the container treats them the same.

**More than one person.** One person owns an album named `Receipts` and shares it with the others as editors, so everyone can add photos and open them all. Only the owner needs an API key, with only: `album.read`, `asset.read`, `asset.download`. Each draft goes to whoever uploaded the photo, through the `uploaders` names below. Each person may also set up the workflow; whether it can add to an album someone else owns is not verified, and adding by hand always works.

The keys go in one file, readable only by the container, with the household member each belongs to:

```json
// /mnt/user/appdata/receipt-reader/accounts.json
[
  { "member": "<owner's name in ExpenseTracker>", "apiKey": "...", "album": "Receipts",
    "uploaders": { "<their Immich email or name>": "<their name in ExpenseTracker>" } }
]
```

Such a key can read its owner's whole library, not only the album. The container only ever asks for the album.

*Alternative:* separate albums, one entry and one key per person. Links then open only for the photo's owner.

## 2. The container

A small Node service. It opens no ports.

**Each cycle**, for every entry in `accounts.json`, with that person's key. One failing key is logged and does not stop the others.

1. Find their album: `GET /api/albums?name=Receipts&isOwned=true`.
2. List its assets: `POST /api/search/metadata` with `{"filter":{"albumIds":{"any":["<id>"]}},"size":250}`, following `nextCursor`.
3. Skip IDs already in `state.json`, and anything that is not an image.
4. For each new one: `GET /api/assets/{id}` for the photo's place and local time (below), `GET /api/assets/{id}/original`, read it, post the draft.
5. Record the ID only after the Worker accepts it, so failures retry next cycle.

It lists the whole album each time instead of asking for "changed since". Adding an old photo to an album may not change the photo's update time, and it would be missed. A receipts album is small enough for this.

**Where and when it was taken**

Immich already reads each photo's metadata, so the container only asks for it (`asset.read` covers it).

- `takenLocal`: Immich's `localDateTime`, the clock where the photo was taken. Sent only when the photo has a time zone.
- `place`: `home` within `HOME_RADIUS_MILES` (50) of `HOME_LOCATION`, else `away`. Sent only when the photo has GPS and `HOME_LOCATION` is set.
- `city`: Immich's reverse-geocoded city with its state, or country abroad.

Checked on the server on 2026-12-28: all 30 receipt-like camera photos from 2026 had GPS and a time zone; screenshots and saved images had no GPS.

**Reading the photo**

- Reuse `src/utils/receiptOcr.ts`, `receiptParser.ts` and `receiptContact.ts` from this repo, so both places read receipts the same way.
- `receiptOcr.ts` uses the browser's canvas and `createImageBitmap`. It needs a small refactor to take these as inputs, with `@napi-rs/canvas` supplying them in Node.
- Download the original, not the preview: previews are downscaled, which hurts long receipts. Convert HEIC (iPhone) to JPEG first.
- Keep the Tesseract language data in the appdata folder so it downloads once.
- After 3 failed reads, post a draft with no text and a "couldn't read" note.

**Compose stack** (its own stack, separate from Immich, so Immich updates don't touch it)

```yaml
services:
  receipt-reader:
    image: ghcr.io/lyvuong/receipt-reader:latest
    restart: unless-stopped
    user: "99:100"
    environment:
      IMMICH_URL: http://<unraid-ip>:2283
      TRACKER_URL: https://<expensetracker-domain>
      RECEIPT_SECRET: ${RECEIPT_SECRET}
      POLL_SECONDS: 300
      HOME_LOCATION: ${HOME_LOCATION}
      HOME_RADIUS_MILES: 50
    volumes:
      - /mnt/user/appdata/receipt-reader:/data
```

The source goes in `receipt-reader/` in this repo, and a GitHub Action builds the image.

## 3. Worker endpoint

The app is static files today. This adds a Worker script (`main` in `wrangler.toml`, run first for `/api/*`).

`POST /api/receipts`, header `Authorization: Bearer <RECEIPT_SECRET>`:

```json
{ "assetId": "uuid", "member": "name", "takenAt": "ISO time", "text": "raw OCR text",
  "fields": { "vendor": "", "date": "", "total": 0 },
  "photo": { "place": "away", "city": "Richmond, Virginia", "takenLocal": "2026-12-26T17:05" },
  "error": null }
```

- Validates the shape and caps the size.
- Creates `households/{HOUSEHOLD_CODE}/receiptDrafts/{assetId}` with `status: "new"`, **create only**. A repeat returns success and changes nothing, so a dismissed draft never comes back, even if `state.json` is lost.
- Writes through the Firestore REST API with a Google service account.

Secrets in Cloudflare: `RECEIPT_SECRET`, `HOUSEHOLD_CODE`, `FIREBASE_SERVICE_ACCOUNT`. Until all three are set, the endpoint answers 503 and does nothing.

### Turning it on

1. In the Google Cloud console for the Firebase project, create a service account used only for this, give it the role **Cloud Datastore User**, and make a JSON key. That role can read and write the whole database, so treat the file like a password and delete your copy after step 2.
2. In the Cloudflare dashboard, open the `expensetracker` Worker, **Settings**, **Variables and Secrets**, and add all three as type **Secret**:
   - `FIREBASE_SERVICE_ACCOUNT`: the whole JSON file
   - `HOUSEHOLD_CODE`: your household code
   - `RECEIPT_SECRET`: a long random string. The container gets the same one.
3. Add the rule in section 4 to the live Firestore rules.

Test with `npm run test:worker` (Google is faked).

The service account bypasses Firestore rules, so this key is powerful. It stays in Cloudflare, and the endpoint can only create drafts. Someone who steals `RECEIPT_SECRET` from Unraid can add junk drafts but cannot read anything.

## 4. App changes

- Subscribe to `receiptDrafts` where `status == "new"`, and show a "To review" count. Everyone in the household sees all drafts, each labelled with who snapped it.
- Travel or local is decided in this order: a saved trip covering the date or a foreign currency; then `photo.place`, only if the photo was taken on the receipt's date; then the printed address. **Scan receipt** in the app has no photo details, so it still uses the trip, currency and address.
- The draft's `member` fills the expense's member. A card already assigned to someone still wins, as it does today.
- Opening a draft opens the normal add form and runs the existing `applyReceipt(text)`. Vendor matching, category, card memory and trip detection work as they do for **Scan receipt**.
- **Duplicates:** warn "possible duplicate" when an existing expense or another draft has the same total and date and a similar vendor. Never drop it automatically.
- **View receipt:** the owner or anyone in the household pastes the shared album's address in Settings (`households/{code}/settings/receipts`). Drafts and saved expenses then link to `<album address>/photos/<immichAssetId>`, opened in Immich. With no address, no link shows.
- Save: the normal save path, plus `immichAssetId` on the entry, then mark the draft `saved`. Dismiss marks it `dismissed`.

**Firestore rules:** members need read and update on `receiptDrafts`. The rules copy in the Statements README does not cover this path (or `transactions`), so check the live rules in the Firebase console. A matching rule:

```
match /households/{householdCode}/receiptDrafts/{id} {
  allow read, update: if isHouseholdMember(householdCode);
}
```

The Firebase project is shared with the other apps, so edit the live rules, do not replace them with this repo's idea of them.

## Privacy

The photo and its coordinates stay at home. The receipt text (which can include the store address and last four card digits), the parsed fields, the photo's city, `home` or `away`, and its local time go to Cloudflare and Firestore.

## Build order

1. **Prove the reading.** Refactor `receiptOcr.ts`, run it in Node on about 10 real receipts, compare with **Scan receipt**.
2. Worker endpoint and rules.
3. "To review" in the app.
4. Container, image and Unraid stack.
5. Immich workflow.

Step 1 is first because the rest depends on it.

## To verify before or during the build

- The workflow trigger, filter and action names in v4.0.1 (seen in the 3.4.0 source, not re-checked). Setting up the workflow in the Immich UI settles it.
- That OCR is enabled under Immich's machine learning settings.
- The search request above (checked against the v4.0.1 schema and a pretend server, not a real one).
- That `@napi-rs/canvas` applies the same greyscale/contrast filter, and photo rotation comes through.

## Open questions

- Can a member's workflow add to an album someone else owns?

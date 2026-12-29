# receipt-reader

Reads new photos in an Immich "Receipts" album and sends them to
ExpenseTracker to be reviewed. Design: `../docs/RECEIPT_READER_DESIGN.md`.

## Set up on Unraid

1. In the Unraid terminal, create the data folder:

   ```bash
   mkdir -p /mnt/user/appdata/receipt-reader
   nano /mnt/user/appdata/receipt-reader/accounts.json
   ```

2. In Immich, create a `Receipts` album and share it with each household member
   as an editor, so they can add photos and see everyone's.

3. Put one entry in `accounts.json`, for the album's owner. `member` is their
   name as ExpenseTracker shows it. `uploaders` maps everyone else's Immich email
   (or Immich name) to their ExpenseTracker name; anyone not listed appears under
   their Immich name. The API key needs `album.read`, `asset.read` and
   `asset.download`.

   ```json
   [
     {
       "member": "Owner's Name",
       "apiKey": "owner's-immich-api-key",
       "album": "Receipts",
       "uploaders": { "them@example.com": "Their Name" }
     }
   ]
   ```

   Separate albums still work: one entry per person, each with their own key.

4. Let only the container read it:

   ```bash
   chown -R 99:100 /mnt/user/appdata/receipt-reader
   chmod 600 /mnt/user/appdata/receipt-reader/accounts.json
   ```

5. In Compose Manager Plus, add a stack with `compose.yaml` from this folder.
   Set `IMMICH_URL` to your server's address, and add `RECEIPT_SECRET=...`
   (the same value as in Cloudflare) to the stack's `.env` file.
   Add `HOME_LOCATION=latitude,longitude` there too (in Google Maps,
   right-click your house to copy the two numbers). A photo taken within
   `HOME_RADIUS_MILES` (50) of it counts as a local purchase. The coordinates
   are only used on the server. Without them, only the city and local time
   are sent.
6. Start the stack and open its logs. `Sent: <id> from <name>` means a draft
   reached the app. The first photo takes longer while the language data
   downloads.

To send a photo again, delete `state.json`. Receipts already saved or dismissed
do not come back.

## Update

Pushing to `main` builds a new image. In Compose Manager Plus, update the stack
to pull it. If `compose.yaml` changed, edit the stack to match first.

## Develop

- `npm test` builds it and runs it against a pretend Immich and the real endpoint.
- `npm run read -- [folder]` reads a folder of photos.

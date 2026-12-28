# receipt-reader

Reads new photos in each person's Immich "Receipts" album and sends them to
ExpenseTracker to be reviewed. Design: `../docs/RECEIPT_READER_DESIGN.md`.

## Set up on Unraid

1. In the Unraid terminal, create the data folder:

   ```bash
   mkdir -p /mnt/user/appdata/receipt-reader
   nano /mnt/user/appdata/receipt-reader/accounts.json
   ```

2. Put one entry per person in `accounts.json`. `member` is their name as
   ExpenseTracker shows it. The API key needs `album.read`, `asset.read` and
   `asset.download`.

   ```json
   [
     { "member": "Their Name", "apiKey": "their-immich-api-key", "album": "Receipts" }
   ]
   ```

3. Let only the container read it:

   ```bash
   chown -R 99:100 /mnt/user/appdata/receipt-reader
   chmod 600 /mnt/user/appdata/receipt-reader/accounts.json
   ```

4. In Compose Manager Plus, add a stack with `compose.yaml` from this folder.
   Set `IMMICH_URL` to your server's address, and add `RECEIPT_SECRET=...`
   (the same value as in Cloudflare) to the stack's `.env` file.
5. Start the stack and open its logs. `Sent: <id> from <name>` means a draft
   reached the app. The first photo takes longer while the language data
   downloads.

To send a photo again, delete `state.json`. Receipts already saved or dismissed
do not come back.

## Develop

- `npm test` builds it and runs it against a pretend Immich and the real endpoint.
- `npm run read -- [folder]` reads a folder of photos.

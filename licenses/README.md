# Revoked licenses

The app reads `revoked.json` from this folder on GitHub when it starts and is online
(`https://raw.githubusercontent.com/arsalsoft/billing-desktop/main/licenses/revoked.json`,
5 second timeout). If its license id or shop id is listed, the app locks with
"This license was turned off, call ArsalSoft". When it cannot reach the file it keeps working.

Format:

    { "revoked": ["<license id or shop id>", "..."] }

To turn a license off, add its license id (shown by `npm run license:check -- <key>`) or the
shop id, commit and push. To turn it back on, remove it again.

# Shop list (who may use ArsalSoft Billing)

`shops.json` says which shops are on (`active` / `blocked`) and which computers each may use
(machine codes in `desktops`; phones: `"any"`). `shops.json.sig` is ArsalSoft's Ed25519 signature
of the exact file. The apps read both from
`https://raw.githubusercontent.com/arsalsoft/billing-desktop/main/licenses/` at start and every
10 minutes when online, and ignore an unsigned, wrongly signed or older list. `"mode": "testing"`
puts a shop on a practice copy of its data. Details: `docs/activation.md`.

Change it only with the tools, then sign, commit and push:

    npm run shop:allow -- shop01 <machine code>
    npm run shop:block -- shop01
    npm run shop:mode -- shop01 testing        (or live)
    npm run shop:sign -- --private <private.pem outside this repo>
    npm run shop:show

`revoked.json` (the older list of turned-off licenses) is still read for one release.

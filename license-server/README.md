# Finter license server MVP

This server issues single-device activation codes and short-lived Ed25519-signed leases.

## Local run

```bat
cd license-server
node server.js
```

Keep the server running. Issue a code while the server is stopped or running:

```bat
node server.js issue-code PERSON-CODE
```

On first run, `server-keys.json` is created automatically. Back it up securely and never distribute it.

## Finter configuration

Set these values in Finter's `.env`:

```dotenv
LICENSE_REQUIRED=true
LICENSE_SERVER_URL=https://your-license-server.example
```

For a pinned deployment, set `LICENSE_SERVER_PUBLIC_KEY_BASE64` to the DER/SPKI base64 returned by:

`GET https://your-license-server.example/public-key`

Use the `publicKeyBase64` field. Pinning it prevents replacement of the license server key.

## Deployment

- Run behind HTTPS and a real domain.
- Store `server-keys.json` and `licenses.json` on persistent, private storage.
- Restrict access to the machine/account running the server.
- Put the license server behind rate limiting and a firewall.
- Back up `server-keys.json`; losing it invalidates existing server signatures.
- This MVP uses JSON files, not a database. Use PostgreSQL/SQLite and an admin UI before production use.
- Keep `LICENSE_SERVER_PUBLIC_KEY_BASE64` in the packaged app. Never package `server-keys.json`.

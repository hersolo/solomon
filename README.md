# Solomon Insurance Tracker

A simple insurance tracker for general contractors, loosely modeled on construction
management tools like Procore. It does two jobs:

1. **Subcontractor certificates of insurance (COIs).** Keep a directory of subs, upload
   their certificates, set insurance requirements per project, and see at a glance who is
   compliant, expiring soon, under-insured, missing coverage, or expired.
2. **Your own policies.** Connect your insurance company with an API key and your policies
   are pulled in and tracked alongside everything else.

## Run it

```bash
npm install
npm start            # http://localhost:3000
npm run seed         # optional: fill it with sample subs, projects and certificates
npm test
```

Settings (environment variables):

| Variable       | What it does |
| -------------- | ------------ |
| `PORT`         | Port to listen on (default 3000). |
| `DATA_DIR`     | Where data, uploaded certificate files and the encryption key live (default `./data`). |
| `APP_PASSWORD` | If set, the site asks for this password (any username). Set it before putting the site on the internet. |
| `APP_SECRET`   | Optional passphrase used to encrypt stored API keys. Without it, a random key is created in `DATA_DIR/.secret`. Required on Cloudflare. |

## Put it online for free (Cloudflare Workers)

The site runs on Cloudflare's free Workers plan, with no monthly cost and no sleeping:

- **Workers** runs the code close to each visitor (free: 100,000 requests a day).
- **D1** (a SQLite database) stores subcontractors, projects, certificates, policies and
  insurer connections (free: 5 GB).
- **KV** (a key-value store) holds the uploaded certificate PDFs (free: 1 GB, 1,000
  uploads a day).
- The website files in `public/` are served from Cloudflare's asset storage.

`wrangler.jsonc` describes all of this. Cloudflare creates the database and the file store
on the first deploy, so there's nothing to set up by hand.

1. Sign up at cloudflare.com (the free plan needs no card).
2. Go to **Workers & Pages → Create application → GitHub**, connect your GitHub account,
   pick the `solomon` repository and click **Save and Deploy**.
3. Open the new Worker's **Settings → Variables and Secrets** and add two secrets:
   - `APP_PASSWORD`: the password for the site (any username works).
   - `APP_SECRET`: a long random phrase that encrypts the insurer API keys you save.
     Write it down and never change it, or saved API keys can't be read anymore.
4. Open the `https://solomon-insurance-tracker.<your-name>.workers.dev` address it shows.

Every change merged into `main` redeploys automatically.

Try the Cloudflare version on your computer with `npm run cf:dev` after putting
`APP_PASSWORD=...` and `APP_SECRET=...` in a `.dev.vars` file.

## What's in it

- **Dashboard**: compliance counts, companies that need attention and why, and everything expiring in the next 60 days.
- **Directory**: subcontractors and vendors, each with contact info, certificates on file and requirement checks.
- **Projects**: per-project requirements (minimum each-occurrence and aggregate limits, additional insured, waiver of subrogation) and which subs are on the job.
- **Certificates**: every COI on file, with the PDF attached.
- **My policies**: your company's own coverage, synced from your insurer or added by hand.
- **Insurer connections**: add an insurer's API key, test it, and sync.

A certificate is *expiring* within 30 days of its expiration date. A sub is *deficient* when
limits or endorsements fall short of a project's requirement.

## Connecting an insurer

Choose **Insurer connections → Add connection** and fill in what your insurer or broker
gave you: the API base URL, the policies endpoint, the API key and how it is sent (Bearer
token, a custom header, basic auth or a query parameter). If their JSON uses different field
names, open **Field mapping** and say where each field is (dots for nested fields, e.g.
`limits.each_occurrence`).

API keys are encrypted on the server (AES-256-GCM) and never sent back to the browser; the
screen only shows the last four characters.

To add a dedicated connector for a specific insurer, add a provider to
`lib/providers/index.js` with a `fetchPolicies(connection, apiKey)` function that returns
the normalized policy shape described at the top of that file.

## Layout

```
server.js              Express app and API routes (run with Node)
worker.js              Cloudflare Workers entry point (plugs in D1, KV and the password check)
wrangler.jsonc         Cloudflare settings
lib/store.js           Storage: JSON file (FileStore) or Cloudflare D1 (D1Store)
lib/compliance.js      Requirement and expiration checks
lib/secrets.js         API key encryption
lib/providers/         Insurer connectors (generic REST + demo)
public/                The website (plain HTML/CSS/JS, no build step)
scripts/seed.js        Sample data
test/                  API tests (node --test)
```

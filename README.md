# AJ Aquatics — React + FastAPI

A local rebuild of the original Plants Website project. It preserves the original AJ Aquatics styling, generated hero, ten-product sample catalog, category pages, product details, field notes, story, FAQ, search, sorting and shopping bag. React owns the UI; Python/FastAPI serves the API and production frontend. No Sites runtime or Supabase dependency.

## Run locally

From this directory:

```sh
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
npm install --prefix frontend
npm run build --prefix frontend
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

Open http://127.0.0.1:8000. API documentation: http://127.0.0.1:8000/docs.

For frontend development, keep FastAPI running and run `npm run dev --prefix frontend` in a second terminal. Vite proxies `/api` to FastAPI. Node is only the frontend build/development tool, not a backend service.

## Accounts and saved bags

Python's built-in SQLite stores users, sessions and bags in `backend/aquatics.sqlite3` (gitignored). Passwords use salted scrypt hashes; session cookies are HTTP-only. Bag endpoints scope every query to the authenticated user. Guest bags stay in localStorage and merge on sign-in using the greater quantity per product so a repeated merge is safe. Signing out hides the account's bag. Set `AJ_DATABASE` to change the database path; back up this file to retain accounts.

This is a local development storefront. Email verification and password recovery are not configured. Checkout/payments are not connected. Before deployment, enable HTTPS, set `AJ_COOKIE_SECURE=1`, configure trusted proxy/host handling and real account recovery, and finalize store policies and inventory. No existing Supabase users or bags were migrated.

## Checks

```sh
.venv/bin/pip install httpx
.venv/bin/python -m unittest discover -s backend/tests -v
npm run build --prefix frontend
```

Tests cover catalog search/category filtering, authentication, logout, bag persistence, per-user isolation, invalid quantities/products and cross-origin writes.

## Content and assets

- `backend/products.json`: initial catalog seed; imported once into SQLite. Subsequent edits come from the seller workspace.
- `frontend/src/articles.json`: original informational pages, with privacy copy updated for this backend.
- `frontend/public/assets/hero.jpg`: original generated aquatic hero.
- Product images retain the original temporary Aquascape Room reference URLs. Replace them with owned/licensed photography before commercial launch.


## Seller workspace

Open `http://127.0.0.1:8000/#seller` when using the command above. The preview started during development is at `http://127.0.0.1:8010/#seller`. A Seller workspace link also appears in the storefront footer on localhost.

1. Click a product to edit it, or **Add product** for a new listing.
2. Edit the name, collection, CAD price, short description, badge and full description.
3. Upload a JPG, PNG or WebP image (up to 8 MB / 25 megapixels), or supply an HTTP(S) image URL. Uploaded images are resized, stripped of metadata and saved as WebP under `backend/uploads/`.
4. Add, remove or reorder care steps. These appear on that product’s storefront page.
5. Select **Available**, **Sold out**, or **Hidden**, then save. New products start hidden. Hidden listings remain editable and can be restored by changing their status. Sold-out products remain visible but cannot be added to a bag.

Saving updates the database immediately. Storefront tabs reload product data on focus and navigation. The editor warns before discarding unsaved changes and detects conflicting edits from another window.

The seller workspace trusts access from this computer, rather than customer login. API access requires a loopback peer, localhost Host header, the dashboard's custom request header, and no forwarding headers. Keep the server bound to `127.0.0.1`, use `--no-proxy-headers`, and do not expose this local workspace through a reverse proxy or tunnel. Remote administration would need a separate authenticated seller role.

Back up **both** `backend/aquatics.sqlite3` and `backend/uploads/` to retain your catalog and uploaded photos. Set `AJ_UPLOADS` to change the upload directory. Removing a photo from a listing does not delete its stored file. Images are uploaded before the product is saved, so abandoned uploads are retained as well.

The API tests also cover product creation/editing, one-time seeding, optimistic edit conflicts, hidden listings, sold-out bag restrictions, local-access enforcement, and image validation/serving. Tests use a separate temporary database and upload directory.

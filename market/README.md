# Publishing ds-vox through a DSH plugin index

DSH `0.4.0-rc.1` ships no central official store for third-party plugins. The
supported distribution path is a **plugin index**: a JSON file hosted on HTTPS
(or Git) that the **Custom plugin indexes** bundle reads in its **Discover**
tab. This directory contains the preparation for that path; no index has been
published by the repository itself.

## What is already prepared

- The npm package is named `ds-vox`, is not private, and declares
  `engines.dsh: "^0.4.0-rc.1"`.
- `npm pack` runs `prepack` and builds the Host and browser artifacts through
  `npm run build`.
- `npm run market:index` generates `market/index.json` from `package.json` and
  the localized `locale/en.json` and `locale/ru.json` metadata.
- The plugin icon is inlined into the index as an SVG data URL.

## Publish checklist

1. Run `npm ci && npm run verify`.
2. Inspect the package contents with `npm pack --dry-run`.
3. Sign in to npm and publish the package:

   ```sh
   npm login
   npm publish
   ```

4. Generate the index after the publish:

   ```sh
   npm run market:index
   ```

5. Put `market/index.json` on an HTTPS static host. GitHub Pages, an object
   store, or any web server works. Do not use redirects for the JSON URL.
6. In DSH enable **Custom plugin indexes**, open **Plugins → Discover**, add
   the index URL, and install `ds-vox`.

The generated `market/index.json` is gitignored in this repository so no index
pointing at an unpublished version is committed by accident.

## Updating a release

Change the version in `package.json`, run `npm publish`, then run
`npm run market:index` again. An index may list multiple versions; for a
single-version workflow, replacing the file is enough. The index format is
documented in the installed DSH help at
`docs/user/guide/plugin-market.md`.

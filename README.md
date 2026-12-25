# projects.thephilomath.xyz

One static site for every project demo. No build step.

- `/<slug>/` is a folder here with its own `index.html`. Use relative paths inside it.
- Slugs are lowercase words with hyphens, and do not change once published.
- Add each project to `index.html`.
- A project that needs its own server is deployed separately and mapped to `/<slug>/` with a rewrite in `vercel.json`.
  It must work under that path.

Run locally: `python3 -m http.server 8080`

`smooth-layers/data/coast.bin` is the Natural Earth 1:50m coastline (public domain), rounded to 0.01° and stored as
little-endian int16: point count, then lng × 100, lat × 100 pairs, repeated for each line.

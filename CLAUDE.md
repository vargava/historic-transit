# Key System Transit

## What this is

A web app that reimagines the **Key System** — the streetcar/interurban rail
network that served Oakland, the East Bay, and connections into San Francisco
from 1903 until it was dismantled in favor of buses by 1948 (peak ridership
and route density was in the 1920s–30s) — as a modern transit app. Think
Google Maps transit view or Citymapper, but for a network that stopped
running 70+ years ago.

The 1941 system had 12 local routes and 6 transbay routes across ~66 miles of
electrified track. Reference map: East Bay Key System Routes 1941 (used as
the primary source for route geometry, stop names, and line colors/letters —
see `docs/reference/` once source images are added there).

## Core product idea

- Show the historic Key System network on a real, modern map (accurate
  geospatial alignment against today's Oakland/Berkeley/Piedmont/Emeryville
  streets), not a schematic diagram.
- Show example historic schedules/timetables as the basis for **synthesized
  GTFS data** — real transfer tickets like the "San Pablo 73 Northbound" and
  "Hayward 80/81/82/82A" punch tickets show hourly-with-20-minute-headway
  service patterns (e.g. :00/:20/:40 past the hour) that should inform
  realistic synthesized frequencies, not arbitrary made-up ones.
- Animate mocked vehicles (streetcars/trolleys/buses) moving along the
  historic lines in real time (or app time) based on that synthesized GTFS,
  the way a modern transit app shows live vehicle positions.
- Present the Key System as **one of several transit networks** in a
  multi-network picker/toggle, alongside modern East Bay systems like BART
  and AC Transit — i.e. "what if you could tap between 2026's transit map and
  1941's transit map in the same app."
- Lean into the **visual / gamified** feel (bold line colors, smooth vehicle
  motion, playful UI chrome) more than utilitarian transit-app minimalism,
  while keeping the underlying geospatial data and schedule logic accurate.
- Longer-term: publish the synthesized Key System GTFS itself as a free,
  downloadable dataset / small API, so this isn't just a demo but a reusable
  historical transit dataset.

## Data approach

- **Modern networks (BART, AC Transit):** pull from Transitland's API
  (transit.land) for real, current GTFS — routes, stops, shapes. This can be
  fetched at build time or synthesized into a static bundle; no live backend
  needed for a mocked-vehicle demo.
- **Key System (historic):** no existing GTFS exists for this — it must be
  authored from scratch. Sources: the 1941 route map (line letters/numbers,
  termini, colors), and real timetable/transfer tickets (fare zones, headway
  patterns, AM/PM schedules). Treat these images as primary historical
  sources for stop names, headways, and service spans — cross-reference
  against modern street layouts for accurate lat/lon shape points since the
  original rights-of-way are mostly gone (see "What Remains of the
  Streetcars?" notes on the reference map — e.g. the Bay Bridge trestle, the
  Key Route tower/Emeryville area, 16th St Station).
- GTFS synthesis is a scripted, versioned process (not hand-edited data) so
  it can be regenerated/refined as more historical sources are added.

## Tech stack (decided)

- **Frontend:** React + Vite + TypeScript, in `app/`.
- **Map rendering:** MapLibre GL JS with free vector tiles (no API key
  required) — currently OpenFreeMap (`tiles.openfreemap.org`). Mapbox GL JS
  was considered but rejected for now to avoid API key/secret management in
  a fully public repo; revisit only if MapLibre/OpenFreeMap proves
  insufficient for custom line/vehicle rendering needs.
- **No backend, no user data.** Everything is static/client-side — GTFS-like
  data is bundled as static JSON/files, vehicle positions are computed
  client-side from schedule + time, not stored.

## Dev environment (decided)

- **Fully dockerized.** The user runs multiple other projects on this
  machine and wants zero footprint from this repo on the host beyond Docker
  itself — no global npm/node installs, no host `node_modules` pollution
  expectations beyond what's mounted into the repo.
- `docker-compose.yml` at repo root runs the Vite dev server
  (`docker compose up app`, served at `localhost:5173`).
- `app/Dockerfile` has multi-stage targets: `dev` (vite dev server), `build`
  (production build), `export` (scratch image holding just `dist/` — mainly
  useful for extracting a local build without touching the host).
- Any new dependency installs, tooling, or scripts should run inside a
  container (e.g. `docker compose run --rm app npm install <pkg>`), not on
  the host, to keep the isolation intact.

## Hosting (decided)

- **GitHub Pages**, deployed via **GitHub Actions**
  (`.github/workflows/deploy.yml`) — builds `app/` with
  `VITE_BASE_PATH=/historic-transit/` and publishes `app/dist` on every push
  to `main`. Free, no separate hosting account needed, matches the "no
  backend" static-app design.
- If a custom domain is added later, `VITE_BASE_PATH` should revert to `/`
  and a `CNAME` file added to `app/public/`.

## Repo

- GitHub: `github.com/vargava/historic-transit`, public.
- App code lives in `app/`; repo root holds Docker/CI config and
  documentation.

## See also

- `FOLLOWUPS.md` — concrete backlog for future sessions (GTFS synthesis,
  Transitland integration, vehicle animation engine, multi-network UI, GTFS
  publishing/API).

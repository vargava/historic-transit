# Followups / backlog

Concrete next steps for future sessions. See `CLAUDE.md` for the full
project vision and decisions already made (stack, hosting, Docker setup).

## 0. Housekeeping
- [ ] Add the historical source images (Key System 1941 route map, San
      Pablo 73 and Hayward 80/81/82/82A transfer tickets, any others) into
      `docs/reference/` — they weren't on disk at the path referenced in the
      original session and need to be added manually.
- [ ] Decide on a custom domain (optional) vs. sticking with
      `vargava.github.io/historic-transit/`.

## 1. Key System GTFS synthesis (the core unlock)
- [ ] Transcribe route geometry from the 1941 route map: all 12 local routes
      (1, 3, 4, 5, 6, 7, 10, 11, 12, 14, 15, 18) and 6 transbay routes
      (A, B, C, E, F, H, K + Westbrae/College shuttles G/K), with stop
      sequences and line colors.
- [ ] Build real-world lat/lon shape points for each route against modern
      Oakland/Berkeley/Piedmont/Emeryville streets (many original
      rights-of-way are gone — use the map's street-name annotations,
      e.g. "Bancroft & College", "Grove St", "E 14th St"/International Blvd,
      to align stops to today's geocoding).
- [ ] Derive headways/service spans from the ticket examples: San Pablo 73
      shows :00/:20/:40 (20-min headway) 6AM–midnight; Hayward 80/81/82/82A
      shows the same pattern. Use this as the template for other routes
      unless better sources are found (peak vs. off-peak frequency likely
      varied historically — note as an assumption if not resolved).
- [ ] Write this as a **scripted generator** (e.g. `data/generate-gtfs.*`)
      that outputs standard GTFS files (routes.txt, trips.txt,
      stop_times.txt, shapes.txt, calendar.txt, agency.txt) from structured
      source data (JSON/YAML route+stop+schedule definitions checked into
      the repo) — not hand-written GTFS. Makes it re-generatable as more
      historical detail is added.
- [ ] Validate the generated GTFS with a standard validator (e.g.
      `gtfs-validator` via Docker) before using it in the app.

## 2. Modern network data (BART, AC Transit)
- [ ] Get a free Transitland API key (transit.land) — needed even though
      the app itself needs no user-facing key management, since fetching is
      a build-time/data step, not client-side.
- [ ] Fetch current BART and AC Transit GTFS/route data via Transitland,
      cache as static JSON in the repo (or a build step), scoped to the East
      Bay/Oakland/Berkeley area to keep bundle size reasonable.
- [ ] Normalize modern + synthesized-historical data into one common shape
      the app can render identically (routes, stops, shapes, trips).

## 3. App features
- [ ] Multi-network picker/toggle (Key System 1941 / BART / AC Transit),
      each as an independently loadable layer on the MapLibre map.
- [ ] Render route lines with historical line colors/letters (A/B/C/E/F/H/K,
      1/3/4/5/6/7/10/11/12/14/15/18) matching the reference map's legend.
- [ ] Schedule/timetable viewer UI — recreate the look of the original
      punch-ticket timetables (AM/PM columns, :00/:20/:40 minute columns) as
      a nod to the source material, alongside a more modern "next departures"
      view.
- [ ] Vehicle animation engine: given the synthesized GTFS trips +
      stop_times, interpolate vehicle position along each shape in real
      time (or accelerated "time machine" mode), rendered as moving markers
      on the map — this is the core "gamified/visual" payoff.
- [ ] Decide/implement a time control (live wall-clock mode vs. scrubbable
      "pick any hour of a 1941 weekday" mode) — likely important given the
      historical network doesn't run "now" in any real sense.

## 4. Publishing the GTFS
- [ ] Once the synthesized Key System GTFS is solid, publish it as a
      standalone downloadable `.zip` (GTFS convention) from the repo/Pages
      site, with a short README describing it as a synthesized/historical
      reconstruction (not authoritative).
- [ ] Consider a minimal static "API" (e.g. plain JSON files served from
      GitHub Pages at predictable paths) rather than a real backend, to keep
      the no-backend/free-hosting constraint.

## 5. Open decisions to revisit
- [ ] MapLibre + OpenFreeMap vs. Mapbox GL JS — revisit if custom
      styling/line rendering needs outgrow what free vector tiles support.
- [ ] Whether peak-hour service should differ from the flat 20-min headway
      assumption once more timetable sources are gathered.

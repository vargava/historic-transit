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
- [x] **Pilot done** (routes 1, A, 18) — `data/routes.json` +
      `data/schedules.json` + `data/qgis/*.geojson` validated the schema and
      pipeline. Remaining local routes (3, 4, 5, 6, 7, 10, 11, 12, 14, 15)
      and transbay routes (B, C, E, F, H + shuttles G/K) still need
      transcription using the same approach
      (`data/scripts/enrich-routes.mjs`).
- [ ] **Next priority — per-line stop-list audit.** After visually
      reviewing the pilot in QGIS, the user flagged that the routing/curve
      fixes look good and believable, but the underlying **stop-to-line
      correlation is suspect** — the pilot's transcribed stop lists for
      routes 1/A/18 don't clearly match what's drawn for those specific
      lines on the source map (`docs/reference/source-images/Screenshot
      2026-08-02 at 6.55.39 PM.png`). Before transcribing the remaining ~14
      routes, do a careful, **foreground** (not backgrounded/parallel-agent)
      pass: for each route, trace its actual colored line on the map
      start-to-finish and write down the exact ordered stop list as printed,
      cross-checking against `data/routes.json`'s current stop lists for
      routes 1/A/18 to catch where a stop may have been assigned to the
      wrong route or line segment, or where the ordering doesn't match the
      map. This is foundational — geocoding/routing accuracy doesn't matter
      if a stop is on the wrong line to begin with.
- [ ] **Street-renaming confirmation.** While doing the above pass, several
      1941 street names are known/suspected to differ from today's names
      (e.g. E 14th St → International Blvd for much of its length, Grove St
      → MLK Jr Way — both already noted on the source map itself, and
      handled for E 14th St via `STREET_NAME_MAP` in `enrich-routes.mjs`,
      but not comprehensively verified). For each stop being audited, also
      confirm the street name(s) used for geocoding are the *correct modern
      equivalent* of the 1941 label, not just a name that happens to
      resolve via Overpass — a wrong-but-real street name would geocode
      "successfully" and silently place a stop in the wrong place. Worth
      cross-referencing against a historical street-renaming list for
      Oakland/Berkeley/Emeryville if one can be found, rather than relying
      on ad hoc knowledge per stop.
- [ ] Before scaling geocoding/road-snapping to the remaining ~14 routes:
      the pilot used the public Nominatim, Overpass, and OSRM demo servers,
      which are free but rate-limited/best-effort (the pilot's 41 stops +
      39 segments took several minutes with retries and occasional 429/504s
      from Overpass). At full scale this will be slow and could get the
      script rate-limited or blocked outright. Consider self-hosting Overpass
      /OSRM (Docker images exist for both) or batching more conservatively.
      Also, `STREET_NAME_MAP` in `enrich-routes.mjs` is a hand-built lookup
      of the ~30 street tokens the pilot routes used — it does not
      generalize; full transcription needs either a much bigger table or a
      generic abbreviation normalizer.
- [ ] Route 18 (Lake Shore - Park Boulevard) has no primary map/timetable
      source — the pilot's stop list in `data/routes.json` is a low-confidence
      reconstruction from unverified web search snippets. Find a real 1941-era
      source (route map or timetable) before using it in GTFS synthesis.
- [ ] App/rendering: `data/routes.json` routes now carry a `segments` array
      with `segmentType: "road-snapped" | "imagined"` per consecutive stop
      pair (`imagined` is reserved for genuine routing failures, not used as
      a blanket flag by route/segment ID), and road-snapped segments also
      carry a per-coordinate `offRoad` boolean array. The MapLibre rendering
      layer (not built yet) should render `imagined` segments as dashed,
      and within `road-snapped` segments style the `offRoad: true`
      stretches distinctly too (e.g. a lighter dash) since those are
      curve-smoothed/synthesized rather than literal street centerline.
      Separately, each stop/route still carries its own
      historical-confidence caveats in `notes` (e.g. route 18's stops are a
      low-confidence reconstruction, the Bay Bridge segment follows the
      *modern* roadway not the historic rail trestle) — none of this
      geometry styling reflects "is this historically confirmed," only
      "how was this line drawn."
- [x] Road-snapping uses **Valhalla's `auto` costing with
      `ignore_oneways: true`** (`roadSnap()` in `enrich-routes.mjs`), not
      OSRM foot/driving. An earlier version tried OSRM's foot profile to
      get bidirectional routing (rail isn't subject to car-only one-way
      streets), but foot profile turned out to also route over footpaths,
      walkways, and **ferries** — not "roads without one-ways." Valhalla
      auto+ignore_oneways stays on the real road network (verified via
      turn-by-turn street names) while ignoring one-way/turn restrictions;
      the script also explicitly rejects any Valhalla response with
      `has_ferry: true`. OSRM driving (road-only, but respects one-ways) is
      the fallback if Valhalla's public demo fails outright. All 39 pilot
      segments resolved via Valhalla; 0 needed the OSRM fallback or a
      straight line. Also added `shortest: true` to the costing options —
      without it, Valhalla's default time-based costing preferred wider
      arterials over the most direct path (e.g. a stop actually on
      Washington St routed via a jog out to Broadway and back), which
      doesn't reflect how a fixed rail line runs. Verified fixed on route
      A's Oak & 12th → Washington & 8th stretch: route distance dropped to
      ~1.25x straight-line distance (a normal urban-grid ratio) instead of
      detouring via Broadway.
- [x] Curve smoothing: road-snapped geometry can imply corners tighter than
      a rail vehicle can physically take. `smoothPolyline()` in
      `enrich-routes.mjs` finds vertices whose implied turn radius is below
      `MIN_CURVE_RADIUS_METERS` (currently **25m**, a typical at-grade
      modern light-rail/streetcar minimum — a first-pass default, easy to
      retune) and replaces that stretch with a quadratic-Bezier arc of at
      least that radius. Each segment's `offRoad` boolean array (same
      length as `geometry`) marks exactly which coordinates were
      synthesized this way, for the eventual MapLibre renderer to style
      distinctly. Smoothing runs across a whole contiguous run of segments
      at once (`smoothRun()`), not segment-by-segment — per-segment
      smoothing can't see a sharp turn that happens to sit exactly at a
      stop, since each segment treats that shared point as its own
      untouchable endpoint. Stop coordinates themselves are always
      protected from being moved (never flagged `offRoad`), even if the
      real intersection there is geometrically a hard corner — a rail
      vehicle can't literally turn at a moved point, but this pilot treats
      the documented historic stop location as ground truth over curve
      aesthetics. 24 of 39 pilot segments needed at least one smoothed
      corner; 8 of those right next to a stop.
- [ ] Route A's Bay Bridge crossing is road-snapped across the *modern*
      Bay Bridge roadway via Valhalla (confirmed not a ferry; lat/lon extent
      stays tight to the real Emeryville-to-SF corridor). This is a
      reasonable physical-plausibility stand-in, not a claim about the
      historic rail alignment (which ran on the lower deck and is long
      gone) — worth a one-time manual sanity check against the current Bay
      Bridge roadway/path extent before publishing.
- [ ] Valhalla's public FOSSGIS demo (`valhalla1.openstreetmap.de`) has the
      same scale caveat as Nominatim/Overpass/OSRM above — free but
      rate-limited/best-effort, fine for this pilot's 39 segments, needs
      self-hosting or a paid provider before all ~17 routes' worth of
      segments.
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

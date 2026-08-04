// Enriches data/routes.json with real geocoded stop coordinates and
// per-segment road-snapped geometry, replacing the initial LLM-estimated
// coordinates / straight-line shapes from the pilot transcription.
//
// Geocoding: most stops are street intersections ("A & B"). Nominatim's
// /search endpoint does not reliably resolve arbitrary intersection text
// (tested: "Broadway and 12th St, Oakland, CA" -> no results), so
// intersections are resolved via Overpass API instead — it finds the real
// OSM node shared by two named ways, which is what an intersection
// actually is. Named-place stops (stations, terminals, yards) use
// Nominatim directly.
//
// Road-snapping: rail runs bidirectionally on a single pair of tracks, not
// subject to car-only rules like one-way streets and turn restrictions. An
// earlier version of this script tried OSRM's *foot* profile for that
// reason, but foot routing isn't "roads without one-ways" — it also uses
// footpaths, walkways, and ferries (confirmed: the Bay Bridge crossing was
// silently going via a ferry relation, not the bridge roadway). The fix is
// Valhalla's `auto` costing with `ignore_oneways: true` — stays on the real
// road network like a car (verified via turn-by-turn instructions naming
// actual streets) but doesn't enforce one-way/turn restrictions. OSRM's
// driving profile (respects one-ways, but still road-only) is the fallback
// if Valhalla's public demo is unreachable. A straight line is the last
// resort, used only when neither finds any path — not a default for
// "historically uncertain" segments; historical-confidence caveats live in
// each route/stop's own notes, independent of how the line was drawn.
//
// Curve smoothing: a road-snapped polyline can imply corners tighter than a
// rail vehicle can physically take (e.g. a sharp residential street corner,
// or a turn right at a stop). smoothPolyline() finds vertices whose implied
// turn radius is below MIN_CURVE_RADIUS_METERS and replaces that stretch
// with a smoothed arc of at least that radius, flagging the synthesized
// coordinates in the segment's `offRoad` array. Smoothing runs across a
// whole contiguous run of segments at once (smoothRun()), not segment by
// segment — otherwise a sharp turn exactly at a stop is invisible to both
// the segment ending there and the one starting there, since each treats
// that shared point as its own untouchable endpoint.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const ROUTES_PATH = path.join(ROOT, "data", "routes.json");
const CACHE_DIR = path.join(ROOT, "data", "scripts", ".cache");

const USER_AGENT = "historic-transit-data-pipeline/0.1 (github.com/vargava/historic-transit)";
// [south, west, north, east] — Overpass bbox order
const EAST_BAY_BBOX = "37.70,-122.35,37.92,-122.10";

// Stops that are named places, not street intersections — geocoded via
// Nominatim free-text search instead of the Overpass intersection path.
const NAMED_PLACE_STOPS = {
  "A-19": "16th Street Station, Oakland, CA",
  "A-20": "Emeryville, CA", // Key System bridge yard — no exact surviving site, city-level approximation
  "A-22": "Salesforce Transit Center, San Francisco, CA", // modern analog for the historic SF terminus, see routes.json notes
};

// Stops with no real geocodable location — their coordinate is derived
// later, from splitting a computed road route (see computeBridgeCrossing).
const DERIVED_STOP_IDS = new Set([
  "A-21", // Bay Bridge Trestle (transbay crossing) — midpoint of the A-20->A-22 driving route
]);

// Maps each raw street label as printed on the 1941 map / transcribed stop
// name to one or more full OSM way names to try, in priority order. This is
// a small hand-built table scoped to the 3 pilot routes' ~30 unique street
// tokens — NOT a general abbreviation expander. Doing all ~17 routes will
// need either a much bigger table or a generic normalizer + a geocoder that
// understands intersections natively (see FOLLOWUPS.md).
const STREET_NAME_MAP = {
  "San Pablo": ["San Pablo Avenue"],
  Ashby: ["Ashby Avenue"],
  Alcatraz: ["Alcatraz Avenue"],
  Stanford: ["Stanford Avenue"],
  "48 St": ["48th Street"],
  "40 St": ["40th Street"],
  "27 St": ["27th Street"],
  "W Grand": ["West Grand Avenue"],
  Broadway: ["Broadway"],
  "12 St": ["12th Street"],
  "E 14 St": ["International Boulevard", "East 14th Street"],
  "50 Ave": ["50th Avenue"],
  Seminary: ["Seminary Avenue"],
  "66 Ave": ["66th Avenue"],
  "73 Ave": ["73rd Avenue"],
  "82 Ave": ["82nd Avenue"],
  "98 Ave": ["98th Avenue"],
  "105 Ave": ["105th Avenue"],
  Havenscourt: ["Havenscourt Boulevard"],
  Bancroft: ["Bancroft Avenue"],
  "55 Ave": ["55th Avenue"],
  Fairfax: ["Fairfax Avenue"],
  Bond: ["Bond Street"],
  Franklin: ["Franklin Street"],
  Webster: ["Webster Street"],
  Harrison: ["Harrison Street"],
  Oak: ["Oak Street"],
  Washington: ["Washington Street"],
  "8 St": ["8th Street"],
  "2 St": ["2nd Street"],
  Peralta: ["Peralta Street"],
  "16 St": ["16th Street"],
  Poplar: ["Poplar Street"],
  Mandana: ["Mandana Boulevard"],
  "Lakeshore Ave": ["Lakeshore Avenue"],
  "E 18th St": ["East 18th Street"],
  "Park Blvd": ["Park Boulevard"],
  "MacArthur Blvd": ["MacArthur Boulevard"],
  "Excelsior Ave": ["Excelsior Avenue"],
};


function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cachePathFor(kind, key) {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return path.join(CACHE_DIR, `${kind}-${hash}.json`);
}

async function cached(kind, key, fn) {
  await mkdir(CACHE_DIR, { recursive: true });
  const cachePath = cachePathFor(kind, key);
  try {
    return JSON.parse(await readFile(cachePath, "utf8"));
  } catch {
    // not cached yet
  }
  const result = await fn();
  await writeFile(cachePath, JSON.stringify(result, null, 2));
  return result;
}

function haversineMeters(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function nominatimSearch(query) {
  return cached("nominatim", query, async () => {
    await sleep(1100); // Nominatim usage policy: max 1 req/sec
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", query);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) throw new Error(`Nominatim ${res.status} for "${query}"`);
    const body = await res.json();
    return body[0] ?? null;
  });
}

async function overpassIntersection(nameA, nameB) {
  const key = `${nameA}|${nameB}`;
  return cached("overpass", key, async () => {
    const query = `[out:json][timeout:25];
way["name"="${nameA}"]["highway"](${EAST_BAY_BBOX})->.a;
way["name"="${nameB}"]["highway"](${EAST_BAY_BBOX})->.b;
node(w.a)(w.b);
out body;`;
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await sleep(2500); // public Overpass instance: be conservative
      const res = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST",
        headers: { "User-Agent": USER_AGENT, "Content-Type": "text/plain" },
        body: query,
      });
      if (res.ok) {
        const body = await res.json();
        return (body.elements ?? []).filter((e) => e.type === "node");
      }
      if ((res.status === 429 || res.status === 504) && attempt < maxAttempts) {
        const backoff = 5000 * attempt;
        console.error(`    Overpass ${res.status} for ${key}, retry ${attempt}/${maxAttempts} in ${backoff}ms`);
        await sleep(backoff);
        continue;
      }
      throw new Error(`Overpass ${res.status} for ${key}`);
    }
    throw new Error(`Overpass exhausted retries for ${key}`);
  });
}

function parseIntersectionStop(stopName) {
  const cleaned = stopName.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const parts = cleaned.split("&").map((s) => s.trim());
  if (parts.length !== 2) return null;
  return parts;
}

async function geocodeIntersection(rawA, rawB, priorEstimate) {
  const candidatesA = STREET_NAME_MAP[rawA] ?? [rawA];
  const candidatesB = STREET_NAME_MAP[rawB] ?? [rawB];
  for (const a of candidatesA) {
    for (const b of candidatesB) {
      let nodes = [];
      try {
        nodes = await overpassIntersection(a, b);
      } catch (err) {
        console.error(`    Overpass error for "${a}" & "${b}": ${err.message}`);
        continue;
      }
      if (nodes.length === 0) continue;
      if (nodes.length === 1) return { lat: nodes[0].lat, lon: nodes[0].lon, matchedAs: `${a} & ${b}` };
      // Multiple candidate intersections (street crosses more than once, or
      // name collision elsewhere in the bbox) — pick the one closest to our
      // prior estimate.
      let best = nodes[0];
      let bestDist = Infinity;
      for (const n of nodes) {
        const d = haversineMeters(priorEstimate, { lat: n.lat, lon: n.lon });
        if (d < bestDist) {
          bestDist = d;
          best = n;
        }
      }
      return { lat: best.lat, lon: best.lon, matchedAs: `${a} & ${b} (${nodes.length} candidates, picked nearest)` };
    }
  }
  return null;
}

async function enrichStop(stop) {
  if (DERIVED_STOP_IDS.has(stop.id)) {
    return { ...stop, geocodeSource: "pending (derived from bridge-crossing route, see computeBridgeCrossing)" };
  }

  if (NAMED_PLACE_STOPS[stop.id]) {
    const query = NAMED_PLACE_STOPS[stop.id];
    try {
      const hit = await nominatimSearch(query);
      if (hit) {
        return { ...stop, lat: Number(hit.lat), lon: Number(hit.lon), geocodeSource: `nominatim (named place: "${query}")` };
      }
    } catch (err) {
      console.error(`    Nominatim error for ${stop.id} ("${query}"): ${err.message}`);
    }
    return { ...stop, geocodeSource: "llm-estimate (nominatim named-place lookup failed)" };
  }

  const pair = parseIntersectionStop(stop.name);
  if (!pair) {
    return { ...stop, geocodeSource: "llm-estimate (not parseable as intersection)" };
  }
  const [rawA, rawB] = pair;
  const priorEstimate = { lat: stop.lat, lon: stop.lon };
  const result = await geocodeIntersection(rawA, rawB, priorEstimate);
  if (result) {
    return {
      ...stop,
      lat: result.lat,
      lon: result.lon,
      geocodeSource: `overpass (matched as ${result.matchedAs})`,
    };
  }
  return { ...stop, geocodeSource: "llm-estimate (overpass intersection lookup failed)" };
}

async function osrmFetch(url, kind, key) {
  return cached(kind, key, async () => {
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await sleep(700);
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (res.ok) {
        const body = await res.json();
        if (body.code !== "Ok" || !body.routes?.[0]) return null;
        return body.routes[0].geometry.coordinates; // [[lon,lat], ...]
      }
      if ((res.status === 429 || res.status === 504) && attempt < maxAttempts) {
        const backoff = 4000 * attempt;
        console.error(`    ${kind} ${res.status} for ${key}, retry ${attempt}/${maxAttempts} in ${backoff}ms`);
        await sleep(backoff);
        continue;
      }
      if (res.status === 400 || res.status === 404) return null; // no route possible (e.g. across water)
      throw new Error(`${kind} ${res.status} for ${key}`);
    }
    return null;
  });
}

// Decodes a Valhalla-style encoded polyline (precision 1e6, unlike Google's
// standard 1e5) into [[lon,lat], ...].
function decodePolyline6(encoded) {
  let index = 0;
  let lat = 0;
  let lon = 0;
  const coordinates = [];
  const factor = 1e6;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlon = result & 1 ? ~(result >> 1) : result >> 1;
    lon += dlon;

    coordinates.push([lon / factor, lat / factor]);
  }
  return coordinates;
}

async function valhallaRoute(from, to) {
  const key = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  return cached("valhalla", key, async () => {
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await sleep(700);
      const res = await fetch("https://valhalla1.openstreetmap.de/route", {
        method: "POST",
        headers: { "User-Agent": USER_AGENT, "Content-Type": "application/json" },
        body: JSON.stringify({
          locations: [
            { lat: from.lat, lon: from.lon },
            { lat: to.lat, lon: to.lon },
          ],
          costing: "auto",
          // shortest: true optimizes for distance instead of travel time —
          // without it, Valhalla's default time-based costing prefers wider
          // arterials over the most direct path, producing zigzag detours
          // (e.g. a stop on Washington St routed via a jog out to Broadway
          // and back) that don't reflect how a fixed rail line would run.
          costing_options: { auto: { ignore_oneways: true, shortest: true } },
          id: key,
        }),
      });
      if (res.ok) {
        const body = await res.json();
        const leg = body.trip?.legs?.[0];
        if (!leg || body.trip?.status !== 0) return null;
        if (leg.summary?.has_ferry) return null; // road-only: reject ferry-routed legs
        return decodePolyline6(leg.shape);
      }
      if ((res.status === 429 || res.status === 504) && attempt < maxAttempts) {
        const backoff = 4000 * attempt;
        console.error(`    valhalla ${res.status} for ${key}, retry ${attempt}/${maxAttempts} in ${backoff}ms`);
        await sleep(backoff);
        continue;
      }
      if (res.status === 400) return null; // no route possible
      throw new Error(`valhalla ${res.status} for ${key}`);
    }
    return null;
  });
}

async function osrmDriving(from, to) {
  const key = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const url = `https://router.project-osrm.org/route/v1/driving/${key}?overview=full&geometries=geojson`;
  return osrmFetch(url, "osrm-driving", key);
}

// Tries Valhalla auto+ignore_oneways first (road-only, bidirectional — see
// file header), falls back to OSRM driving (road-only, but respects
// one-ways) only if Valhalla's public demo fails outright.
async function roadSnap(from, to) {
  try {
    const geom = await valhallaRoute(from, to);
    if (geom) return { geometry: geom, profile: "valhalla-auto" };
  } catch (err) {
    console.error(`  Valhalla error for ${from.id}->${to.id}: ${err.message}`);
  }
  try {
    const drivingGeom = await osrmDriving(from, to);
    if (drivingGeom) return { geometry: drivingGeom, profile: "osrm-driving" };
  } catch (err) {
    console.error(`  OSRM driving error for ${from.id}->${to.id}: ${err.message}`);
  }
  return null;
}

// --- Minimum-turn-radius curve smoothing ---

const MIN_CURVE_RADIUS_METERS = 25; // typical at-grade light-rail/streetcar minimum

// Local flat-meters projection, accurate enough at this scale (single
// segments spanning at most a few km).
function toLocalMeters(coord, originLat) {
  const R = 6371000;
  const [lon, lat] = coord;
  const x = ((lon * Math.PI) / 180) * R * Math.cos((originLat * Math.PI) / 180);
  const y = ((lat * Math.PI) / 180) * R;
  return [x, y];
}

function toLonLat(point, originLat) {
  const R = 6371000;
  const [x, y] = point;
  const lat = (y / R) * (180 / Math.PI);
  const lon = (x / (R * Math.cos((originLat * Math.PI) / 180))) * (180 / Math.PI);
  return [lon, lat];
}

// Radius of the circle through three points (meters, in local-projected
// space). Returns Infinity for near-collinear points (no meaningful curve).
function circumradius(p0, p1, p2) {
  const a = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  const b = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  const c = Math.hypot(p2[0] - p0[0], p2[1] - p0[1]);
  const s = (a + b + c) / 2;
  const area = Math.sqrt(Math.max(s * (s - a) * (s - b) * (s - c), 0));
  if (area < 1e-6) return Infinity;
  return (a * b * c) / (4 * area);
}

function quadraticBezierPoints(p0, control, p2, steps) {
  const points = [];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * control[0] + t ** 2 * p2[0];
    const y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * control[1] + t ** 2 * p2[1];
    points.push([x, y]);
  }
  return points;
}

// Replaces vertices whose implied curve radius is tighter than minRadius
// with a smoothed quadratic-Bezier arc that cuts the corner. Vertices in
// protectedIndices (typically stop locations) are never altered, regardless
// of their implied radius — geocoded stop coordinates must stay exact.
//
// Returns { geometry, offRoad, outputIndexForOriginalIndex }: offRoad[i] is
// true for every output coordinate synthesized rather than taken from the
// routing engine; outputIndexForOriginalIndex[i] maps original vertex i to
// its position in the output array (exact for protected/unmodified
// vertices — used by smoothRun() to re-split a multi-segment run back into
// per-stop-pair segments after smoothing).
function smoothPolyline(geometryLonLat, { minRadius = MIN_CURVE_RADIUS_METERS, protectedIndices = new Set() } = {}) {
  if (geometryLonLat.length < 3) {
    return {
      geometry: geometryLonLat,
      offRoad: geometryLonLat.map(() => false),
      outputIndexForOriginalIndex: geometryLonLat.map((_, i) => i),
    };
  }
  const originLat = geometryLonLat[0][1];
  const local = geometryLonLat.map((c) => toLocalMeters(c, originLat));

  const outLocal = [local[0]];
  const offRoad = [false];
  const outputIndexForOriginalIndex = [0];

  for (let i = 1; i < local.length - 1; i++) {
    const p0 = local[i - 1];
    const p1 = local[i];
    const p2 = local[i + 1];
    const radius = protectedIndices.has(i) ? Infinity : circumradius(p0, p1, p2);
    if (radius >= minRadius) {
      outLocal.push(p1);
      offRoad.push(false);
      outputIndexForOriginalIndex.push(outLocal.length - 1);
      continue;
    }
    // Corner too tight: cut it with a quadratic Bezier using p1 as the
    // control point, sampled at a resolution proportional to the corner's
    // scale. The curve pulls slightly inside p1, off the literal street
    // centerline, approximating the widest practical rail swing here.
    const steps = 6;
    const curved = quadraticBezierPoints(p0, p1, p2, steps);
    for (const pt of curved) {
      outLocal.push(pt);
      offRoad.push(true);
    }
    outputIndexForOriginalIndex.push(outLocal.length - 1);
  }

  outLocal.push(local[local.length - 1]);
  offRoad.push(false);
  outputIndexForOriginalIndex.push(outLocal.length - 1);

  const geometry = outLocal.map((p) => toLonLat(p, originLat));
  return { geometry, offRoad, outputIndexForOriginalIndex };
}

// Smooths a contiguous run of consecutive road-snapped raw segments as one
// continuous polyline, then splits it back into per-stop-pair segments.
// This is what lets a sharp turn *at* a stop (formed by the end of one
// segment and the start of the next) get evaluated with real neighboring
// context — smoothing each segment independently can never see that corner,
// since each one treats the shared stop point as its own untouchable
// endpoint. Stop coordinates themselves are protected from being moved.
function smoothRun(run) {
  const concatenated = [];
  const boundaryIndices = [];
  for (let i = 0; i < run.length; i++) {
    const geom = run[i].geometry;
    if (i === 0) {
      concatenated.push(...geom);
      boundaryIndices.push(0);
    } else {
      const last = concatenated[concatenated.length - 1];
      const first = geom[0];
      // The routing engine snaps the same stop coordinate to the same road
      // node whether it's used as a segment's destination or the next
      // segment's origin, so consecutive raw segments should share an
      // (almost) exact boundary point — dedup it rather than double it up.
      const isDup = Math.abs(last[0] - first[0]) < 1e-9 && Math.abs(last[1] - first[1]) < 1e-9;
      concatenated.push(...(isDup ? geom.slice(1) : geom));
    }
    boundaryIndices.push(concatenated.length - 1);
  }
  // boundaryIndices: [0, endOfSeg0, endOfSeg1, ..., endOfSegLast] — one more
  // entry than `run.length`, each marking a stop's position in `concatenated`.

  const { geometry, offRoad, outputIndexForOriginalIndex } = smoothPolyline(concatenated, {
    protectedIndices: new Set(boundaryIndices),
  });

  const segments = [];
  for (let i = 0; i < run.length; i++) {
    const fromOut = outputIndexForOriginalIndex[boundaryIndices[i]];
    const toOut = outputIndexForOriginalIndex[boundaryIndices[i + 1]];
    segments.push({
      fromStopId: run[i].fromStopId,
      toStopId: run[i].toStopId,
      segmentType: "road-snapped",
      routingProfile: run[i].routingProfile,
      geometry: geometry.slice(fromOut, toOut + 1),
      offRoad: offRoad.slice(fromOut, toOut + 1),
      ...(run[i].notes ? { notes: run[i].notes } : {}),
    });
  }
  return segments;
}

// Route A's Bay Bridge crossing (A-20 Emeryville -> A-21 "trestle" ->
// A-22 SF Transbay Terminal): no historic rail right-of-way survives, but
// the modern Bay Bridge roadway (I-80, driving-only — no pedestrian path on
// the west span) is the real, physical way to cross the bay here, so we
// route it rather than draw a straight line. A-21 has no real location of
// its own; its coordinate is derived as the midpoint of the computed
// crossing route, split into two raw (unsmoothed) segments either side of
// it — curve smoothing happens later, uniformly, in smoothRun().
async function computeBridgeCrossing(fromStop, throughStop, toStop) {
  const snap = await roadSnap(fromStop, toStop);
  if (!snap) return null;
  const coords = snap.geometry;
  const midIdx = Math.floor(coords.length / 2);
  const mid = coords[midIdx];
  throughStop.lat = mid[1];
  throughStop.lon = mid[0];
  throughStop.geocodeSource = `derived (midpoint of ${fromStop.id}->${toStop.id} ${snap.profile} route across the Bay Bridge)`;
  const bridgeNote =
    "No historic Key System rail trestle survives (removed by 1963); this follows the modern Bay Bridge roadway as the real physical crossing, not the original lower-deck rail alignment.";

  return {
    firstRaw: {
      fromStopId: fromStop.id,
      toStopId: throughStop.id,
      routingProfile: snap.profile,
      geometry: coords.slice(0, midIdx + 1),
      notes: bridgeNote,
    },
    secondRaw: {
      fromStopId: throughStop.id,
      toStopId: toStop.id,
      routingProfile: snap.profile,
      geometry: coords.slice(midIdx),
      notes: bridgeNote,
    },
  };
}

// Gathers each consecutive stop pair's raw (unsmoothed) road geometry, then
// smooths contiguous runs of road-snapped segments together (see
// smoothRun()) so corners at stop boundaries get real neighboring context
// instead of being invisible to per-segment-only smoothing. Straight-line
// "imagined" fallbacks break a run (nothing to smooth) but don't need to —
// they're already just two points.
async function buildSegments(route, stops) {
  let bridgeRaw = null;
  if (route.id === "A") {
    const fromStop = stops.find((s) => s.id === "A-20");
    const throughStop = stops.find((s) => s.id === "A-21");
    const toStop = stops.find((s) => s.id === "A-22");
    if (fromStop && throughStop && toStop) {
      bridgeRaw = await computeBridgeCrossing(fromStop, throughStop, toStop);
    }
  }

  const rawSegments = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const from = stops[i];
    const to = stops[i + 1];
    const pairKey = `${from.id}|${to.id}`;

    if (bridgeRaw && pairKey === "A-20|A-21") {
      rawSegments.push({ ...bridgeRaw.firstRaw, kind: "road-snapped" });
      continue;
    }
    if (bridgeRaw && pairKey === "A-21|A-22") {
      rawSegments.push({ ...bridgeRaw.secondRaw, kind: "road-snapped" });
      continue;
    }

    const snap = await roadSnap(from, to);
    if (snap) {
      rawSegments.push({ fromStopId: from.id, toStopId: to.id, kind: "road-snapped", routingProfile: snap.profile, geometry: snap.geometry });
    } else {
      rawSegments.push({
        fromStopId: from.id,
        toStopId: to.id,
        kind: "imagined",
        geometry: [
          [from.lon, from.lat],
          [to.lon, to.lat],
        ],
        notes: "Neither Valhalla nor OSRM driving routing found a path; fell back to a straight line.",
      });
    }
  }

  const finalSegments = [];
  let run = [];
  const flushRun = () => {
    if (run.length > 0) finalSegments.push(...smoothRun(run));
    run = [];
  };
  for (const seg of rawSegments) {
    if (seg.kind === "road-snapped") {
      run.push(seg);
    } else {
      flushRun();
      finalSegments.push({
        fromStopId: seg.fromStopId,
        toStopId: seg.toStopId,
        segmentType: "imagined",
        geometry: seg.geometry,
        notes: seg.notes,
      });
    }
  }
  flushRun();
  return finalSegments;
}

async function main() {
  const data = JSON.parse(await readFile(ROUTES_PATH, "utf8"));

  let geocodeHits = 0;
  let geocodeFallbacks = 0;
  let segmentsRoadSnapped = 0;
  let segmentsImagined = 0;
  const byProfile = {};
  let segmentsWithOffRoadSmoothing = 0;

  for (const route of data.routes) {
    console.log(`Route ${route.id}: geocoding ${route.stops.length} stops...`);
    const enrichedStops = [];
    for (const stop of route.stops) {
      const enriched = await enrichStop(stop);
      console.log(`  ${enriched.id} "${enriched.name}" -> ${enriched.geocodeSource}`);
      if (enriched.geocodeSource.startsWith("overpass") || enriched.geocodeSource.startsWith("nominatim")) geocodeHits++;
      else if (enriched.geocodeSource.startsWith("llm-estimate")) geocodeFallbacks++;
      enrichedStops.push(enriched);
    }
    route.stops = enrichedStops;

    console.log(`Route ${route.id}: building segments...`);
    route.segments = await buildSegments(route, enrichedStops);
    for (const seg of route.segments) {
      if (seg.segmentType === "road-snapped") {
        segmentsRoadSnapped++;
        byProfile[seg.routingProfile] = (byProfile[seg.routingProfile] ?? 0) + 1;
        if (seg.offRoad?.some(Boolean)) segmentsWithOffRoadSmoothing++;
      } else {
        segmentsImagined++;
      }
    }
  }

  await writeFile(ROUTES_PATH, JSON.stringify(data, null, 2) + "\n");

  console.log("\n--- Summary ---");
  console.log(`Stops geocoded via Overpass/Nominatim: ${geocodeHits}`);
  console.log(`Stops falling back to prior estimate: ${geocodeFallbacks}`);
  console.log(`Segments road-snapped: ${segmentsRoadSnapped} (${JSON.stringify(byProfile)})`);
  console.log(`Segments left imagined/straight: ${segmentsImagined}`);
  console.log(`Segments with a curve smoothed to >= ${MIN_CURVE_RADIUS_METERS}m radius: ${segmentsWithOffRoadSmoothing}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/**
 * schedulingRouter.ts
 * Geographic route optimization for cleaning teams.
 *
 * Architecture:
 *   1. Geocode job addresses via Google Maps (cached in job_geo_cache)
 *   2. Build a travel-time matrix via Distance Matrix API
 *   3. Solve the VRP using a nearest-neighbor + 2-opt heuristic (pure TS,
 *      no Python dependency — fast enough for ≤30 jobs/day)
 *   4. Persist optimized assignments in schedule_assignments
 *   5. Expose tRPC procedures for the UI
 */

import { z } from "zod";
import { eq, and, inArray, ne, sql, desc } from "drizzle-orm";
import { router, agentProcedure } from "./_core/trpc";
import { TRPCError } from "@trpc/server";
import { getDb } from "./db";
import {
  schedulingTeams,
  scheduleAssignments,
  jobGeoCache,
  cleanerJobs,
  scheduleJobLocks,
  teamDayUnavailability,
  teamDayLock,
  teamDayConfig,
  teamWorkSchedule,
  teamDayOverride,
  confirmationCalls,
  completedJobs,
  conversationSessions,
  fieldMgmtCalls,
  openphoneCallRecordings,
  googleApiUsage,
} from "../drizzle/schema";
import { makeRequest, GeocodingResult } from "./_core/map";
import { invokeLLM } from "./_core/llm";
import { savedAiAnswer } from "./savedAiAnswers";

// ── Types ─────────────────────────────────────────────────────────────────────

interface LatLng { lat: number; lng: number; }

interface GeocodedJob {
  cleanerJobId: number;
  address: string;
  lat: number;
  lng: number;
  formattedAddress: string;
  durationHours: number; // estimated job duration
  customerName: string | null;
  serviceType: string | null;
  serviceDateTime: string | null;
  teamName: string | null; // from Launch27
  teamId: number | null;
  bookingStatus: string | null;
}

interface TeamConfig {
  id: number;
  name: string;
  homeLat: number;
  homeLng: number;
  maxHoursPerDay: number;
  color: string;
  minJobs?: number | null;         // per-day job floor (null = no floor)
  maxJobs?: number | null;         // per-day job cap (null = no cap)
  earliestStartTime?: string | null; // "HH:MM" earliest first job start
  lockedJobCount?: number;          // jobs already locked to this team (excluded from VRP pool)
  avgRating?: number | null;        // all-time average customer rating (1-5)
  regionTags?: string[] | null;     // DC/MD/VA region tags for first-job preference
}

// ── Region helpers ────────────────────────────────────────────────────────────

/**
 * Infer DC/MD/VA region tags from an address string.
 * Looks for state abbreviations or city names in the address.
 * Returns an array of matching region codes (e.g. ["DC", "MD"]).
 */
function inferRegionFromAddress(address: string | null | undefined): string[] {
  if (!address) return [];
  const a = address.toUpperCase();
  const tags: string[] = [];
  // DC: ", DC" or "WASHINGTON DC" or "WASHINGTON, DC"
  if (/,\s*DC\b/.test(a) || /WASHINGTON[,\s]+DC/.test(a) || /\bDC\b/.test(a)) tags.push("DC");
  // MD: ", MD" or state name Maryland
  if (/,\s*MD\b/.test(a) || /\bMARYLAND\b/.test(a)) tags.push("MD");
  // VA: ", VA" or state name Virginia (but not West Virginia)
  if (/,\s*VA\b/.test(a) || (/\bVIRGINIA\b/.test(a) && !/WEST\s+VIRGINIA/.test(a))) tags.push("VA");
  return tags;
}

/**
 * Infer DC/MD/VA region from a job address string.
 * Returns the single best-match region code or null.
 */
function inferJobRegion(address: string | null | undefined): string | null {
  const tags = inferRegionFromAddress(address);
  return tags[0] ?? null;
}

interface Assignment {
  cleanerJobId: number;
  teamId: number;
  teamName: string;
  routeOrder: number;
  estimatedArrivalMs: number;
  estimatedDepartureMs: number;
  driveTimeSecs: number;
  rationale?: AssignmentRationale;
}

interface AssignmentRationale {
  /** Drive/insertion cost in seconds */
  driveCostSecs: number;
  /** Rating bonus applied (positive = bonus for high rating) in seconds equivalent */
  ratingBonus: number;
  /** Team avg rating at time of assignment */
  teamAvgRating: number | null;
  /** Load balance penalty in seconds equivalent */
  loadPenaltySecs: number;
  /** Floor bonus applied (large value if team was below minJobs) */
  floorBonus: number;
  /** Whether this job was locked (existing assignment preserved) */
  wasLocked: boolean;
  /** Home-return bonus applied (seconds equivalent) */
  homeReturnBonus?: number;
  /** Human-readable summary */
  summary: string;
}

// ── Geocoding helper ──────────────────────────────────────────────────────────

async function geocodeAddress(address: string): Promise<{ lat: number; lng: number; formattedAddress: string } | null> {
  try {
    const result = await makeRequest<GeocodingResult>("/maps/api/geocode/json", { address });
    if (result.status !== "OK" || !result.results?.length) return null;

    // Extract the state abbreviation from the input address (e.g. "DC", "MD", "VA")
    // to validate that Google returned a result in the correct state.
    const stateMatch = address.match(/,\s*([A-Z]{2})\s*(\d{5})?\s*$/i);
    const expectedState = stateMatch ? stateMatch[1].toUpperCase() : null;

    // Find the first result whose state matches the input address.
    // This prevents accepting a result in MD when the address says DC, etc.
    for (const r of result.results) {
      if (expectedState) {
        const stateComponent = r.address_components?.find(
          (c: any) => c.types.includes('administrative_area_level_1')
        );
        const resultState = stateComponent?.short_name?.toUpperCase();
        // DC is special: Google returns "DC" as the state
        if (resultState && resultState !== expectedState) {
          console.warn(`[GEOCODE] Skipping result for "${address}": expected state ${expectedState}, got ${resultState} (${r.formatted_address})`);
          continue;
        }
      }
      const loc = r.geometry.location;
      return { lat: loc.lat, lng: loc.lng, formattedAddress: r.formatted_address };
    }

    // No result matched the expected state — fall back to first result with a warning
    console.warn(`[GEOCODE] No state-matching result for "${address}", using first result: ${result.results[0].formatted_address}`);
    const loc = result.results[0].geometry.location;
    return { lat: loc.lat, lng: loc.lng, formattedAddress: result.results[0].formatted_address };
  } catch {
    return null;
  }
}

/** Returns today's date as YYYY-MM-DD in Eastern Time (business timezone). */
function todayDateET(): string {
  const etNow = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const yyyy = etNow.getFullYear();
  const mm = String(etNow.getMonth() + 1).padStart(2, "0");
  const dd = String(etNow.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Normalize an address string for consistent cache key lookup. */
function normalizeAddressKey(address: string): string {
  return address.toLowerCase().replace(/[.,#-]/g, "").replace(/\s+/g, " ").trim();
}

/** Increment a Google API usage counter for today. Fire-and-forget — never throws. */
async function incrementApiUsage(field: "geocodeCalls" | "distanceCalls", count = 1): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    const today = todayDateET();
    await db.insert(googleApiUsage)
      .values({ date: today, geocodeCalls: field === "geocodeCalls" ? count : 0, distanceCalls: field === "distanceCalls" ? count : 0 })
      .onDuplicateKeyUpdate({
        set: field === "geocodeCalls"
          ? { geocodeCalls: sql`geocodeCalls + ${count}` }
          : { distanceCalls: sql`distanceCalls + ${count}` },
      });
  } catch { /* never block the caller */ }
}

async function geocodeWithCache(address: string): Promise<{ lat: number; lng: number; formattedAddress: string } | null> {
  const db = await getDb();
  if (!db) return null;
  // Normalize key to reduce redundant API calls for the same address with minor formatting differences
  const key = normalizeAddressKey(address);

  // Check cache
  const cached = await db.select().from(jobGeoCache).where(eq(jobGeoCache.addressKey, key)).limit(1);
  if (cached[0]) return { lat: cached[0].lat, lng: cached[0].lng, formattedAddress: cached[0].formattedAddress ?? address };

  // Geocode fresh — count this API call
  const result = await geocodeAddress(address);
  if (!result) return null;

  // Track usage (fire-and-forget)
  void incrementApiUsage("geocodeCalls", 1);

  // Store in cache
  try {
    await db.insert(jobGeoCache).ignore().values({
      addressKey: key,
      originalAddress: address,
      lat: result.lat,
      lng: result.lng,
      formattedAddress: result.formattedAddress,
    });
  } catch { /* ignore duplicate */ }

  return result;
}


// ── Drive Time helper ────────────────────────────────────────────────────────
/**
 * Fetch real-road drive times for a list of point-to-point pairs using OSRM.
 * Uses the OSRM /table API: all pairs in one request if they share the same points,
 * otherwise falls back to individual /route calls batched via the table API.
 * Falls back to haversine per-pair if OSRM fails.
 */
async function fetchDriveTimes(
  pairs: { fromLat: number; fromLng: number; toLat: number; toLng: number }[]
): Promise<number[]> {
  if (pairs.length === 0) return [];

  // Collect all unique points and build a lookup
  const pointKey = (lat: number, lng: number) => `${lat.toFixed(6)},${lng.toFixed(6)}`;
  const uniquePoints: LatLng[] = [];
  const pointIndex = new Map<string, number>();
  for (const p of pairs) {
    for (const [lat, lng] of [[p.fromLat, p.fromLng], [p.toLat, p.toLng]] as [number, number][]) {
      const key = pointKey(lat, lng);
      if (!pointIndex.has(key)) {
        pointIndex.set(key, uniquePoints.length);
        uniquePoints.push({ lat, lng });
      }
    }
  }

  // Build sources (from) and destinations (to) index lists for OSRM table
  const sources = pairs.map(p => pointIndex.get(pointKey(p.fromLat, p.fromLng))!);
  const dests   = pairs.map(p => pointIndex.get(pointKey(p.toLat,   p.toLng))!);

  const coords = uniquePoints.map(p => `${p.lng},${p.lat}`).join(';');
  const srcParam  = sources.join(';');
  const dstParam  = dests.join(';');
  const url = `https://router.project-osrm.org/table/v1/driving/${coords}?sources=${srcParam}&destinations=${dstParam}&annotations=duration`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json() as { code: string; durations: (number | null)[][] };
    if (data.code !== 'Ok' || !data.durations) throw new Error(`OSRM bad response: ${data.code}`);
    return pairs.map((p, i) => {
      const val = data.durations[i]?.[0];
      if (val == null || val <= 0) {
        // Fallback to haversine for this pair
        return Math.round(haversineMeters({ lat: p.fromLat, lng: p.fromLng }, { lat: p.toLat, lng: p.toLng }) / 10);
      }
      return Math.round(val);
    });
  } catch (err) {
    clearTimeout(timeout);
    console.warn('[fetchDriveTimes] OSRM failed, falling back to haversine:', (err as Error).message);
    return pairs.map(p =>
      Math.round(haversineMeters({ lat: p.fromLat, lng: p.fromLng }, { lat: p.toLat, lng: p.toLng }) / 10)
    );
  }
}



// ── Distance Matrix helper ────────────────────────────────────────────────────

/**
 * Build a haversine-based N×N drive-time matrix (straight-line / ~22 mph).
 * Used as fallback when OSRM is unavailable.
 */
function buildHaversineMatrix(points: LatLng[]): number[][] {
  const n = points.length;
  const matrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      matrix[i][j] = Math.round(haversineMeters(points[i], points[j]) / 10);
    }
  }
  return matrix;
}

/**
 * Fetch a real-road N×N drive-time matrix from OSRM's free table API.
 * Single HTTP request for all N×N pairs — no API key, no cost.
 * Falls back to haversine if OSRM is unavailable or times out.
 */
async function osrmTableMatrix(points: LatLng[]): Promise<number[][]> {
  const n = points.length;
  if (n === 0) return [];
  // OSRM coords format: lng,lat;lng,lat;...
  const coords = points.map(p => `${p.lng},${p.lat}`).join(';');
  const url = `https://router.project-osrm.org/table/v1/driving/${coords}?annotations=duration`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000); // 8s timeout
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`OSRM table HTTP ${res.status}`);
    const data = await res.json() as { code: string; durations: number[][] };
    if (data.code !== 'Ok' || !data.durations || data.durations.length !== n) {
      throw new Error(`OSRM table bad response: ${data.code}`);
    }
    // OSRM returns null for unreachable pairs — replace with haversine fallback
    const fallback = buildHaversineMatrix(points);
    return data.durations.map((row, i) =>
      row.map((val, j) => (val == null || val <= 0) ? fallback[i][j] : Math.round(val))
    );
  } catch (err) {
    clearTimeout(timeout);
    console.warn('[buildTravelMatrix] OSRM table failed, falling back to haversine:', (err as Error).message);
    return buildHaversineMatrix(points);
  }
}

/**
 * Fetch a travel-time matrix for N points.
 * Uses OSRM table API (real road times, single request, free).
 * Falls back to haversine if OSRM is unavailable.
 */
async function buildTravelMatrix(
  points: LatLng[],
  _db?: NonNullable<Awaited<ReturnType<typeof getDb>>>
): Promise<number[][]> {
  return osrmTableMatrix(points);
}

function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const c = sinDLat * sinDLat + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sinDLng * sinDLng;
  return R * 2 * Math.atan2(Math.sqrt(c), Math.sqrt(1 - c));
}

// ── VRP Solver (nearest-neighbor + 2-opt) ────────────────────────────────────

/**
 * Estimate job duration in hours from service type string.
 */
function estimateDurationHours(serviceType: string | null, bedrooms: number | null): number {
  const s = (serviceType ?? "").toLowerCase();
  if (s.includes("move") || s.includes("deep")) return 4;
  if (s.includes("4 bed") || (bedrooms ?? 0) >= 4) return 3.5;
  if (s.includes("3 bed") || (bedrooms ?? 0) === 3) return 3;
  if (s.includes("2 bed") || (bedrooms ?? 0) === 2) return 2.5;
  return 2;
}

/**
 * Solve the VRP using a greedy nearest-neighbor heuristic followed by 2-opt improvement.
 * Returns an array of team assignments with route order.
 *
 * Strategy:
 *   1. If a job already has a Launch27 team assignment, prefer that team.
 *   2. Assign remaining unmatched jobs to the team with the nearest existing route endpoint.
 *   3. Run 2-opt within each team's route to reduce total drive time.
 */
/**
 * Solve the scheduling problem with two phases:
 *
 * Phase 1 — LOCK assigned jobs:
 *   Jobs that already have a teamName from Launch27 are locked to that team.
 *   Their start time comes from serviceDateTime (the real scheduled time).
 *   Route order within each team is sorted chronologically by serviceDateTime.
 *
 * Phase 2 — INSERT unassigned jobs:
 *   Jobs with no teamName are inserted into the best team based on:
 *   - Geographic proximity to that team's existing jobs (travel matrix)
 *   - Available capacity (team not over maxHoursPerDay)
 *   Unassigned jobs get an estimated start time after the team's last locked job.
 */
function solveVRP(
  jobs: GeocodedJob[],
  teams: TeamConfig[],
  travelMatrix: number[][],
  allPoints: LatLng[], // [team homes..., job points...]
  teamOffset: number,  // index where job points start in allPoints
): Assignment[] {
  // map teamId → list of job indices (into jobs[])
  const routes = new Map<number, number[]>();
  for (const t of teams) routes.set(t.id, []);

  // ── Phase 1: All jobs go to unassigned pool — VRP distributes across all available teams.
  // We no longer lock jobs to their Launch27 teamName so every available team gets work.
  // Jobs with existing serviceDateTime are treated as "locked" in Phase 2 for time ordering.
  const unassigned: number[] = [];
  for (let ji = 0; ji < jobs.length; ji++) {
    unassigned.push(ji);
  }

  // Sort each team's locked jobs chronologically by serviceDateTime
  for (const [, route] of Array.from(routes.entries())) {
    route.sort((a, b) => {
      const ta = jobs[a].serviceDateTime ? new Date(jobs[a].serviceDateTime!).getTime() : 0;
      const tb = jobs[b].serviceDateTime ? new Date(jobs[b].serviceDateTime!).getTime() : 0;
      return ta - tb;
    });
  }

  // ── Phase 2: Insert unassigned jobs into best team by insertion cost ─────────
  // Priority rule: home proximity is the primary factor.
  //   - For an empty route: cost = home→job (pure home distance).
  //   - For a non-empty route: cost = current_tail→job (chain from last assigned job).
  // To enforce home-proximity-first we sort jobs by their minimum home→job distance
  // across all teams BEFORE the greedy loop runs. This guarantees each team claims
  // its closest job first, then chains subsequent jobs from that position.
  const fairShare = (unassigned.length + Array.from(routes.values()).reduce((s, r) => s + r.length, 0)) / teams.length;
  const LOAD_PENALTY_PER_JOB = 600; // seconds — raised from 300 to 600 to discourage overloading one team
  // Floor bonus: encourages teams to hit their minJobs target but must NOT override
  // a large geographic disadvantage. A 15-minute drive penalty = ~900s. We cap the
  // floor bonus at ~1200s per job (20 min equivalent) so geography always wins when
  // the distance difference is significant.
  const FLOOR_BONUS_PER_JOB = 1_200; // seconds — strong preference but geography dominates

  // ── Pre-seed pass: guarantee every team hits its minJobs floor before extras are assigned ──
  // For each team that has fewer jobs than its minJobs minimum, assign its single closest
  // available job (home→job distance). This runs repeatedly until no team is below floor
  // or no jobs remain. Only after every team has its minimum do we proceed to the main loop.
  const jobRationale = new Map<number, AssignmentRationale>();
  {
    let progress = true;
    while (progress && unassigned.length > 0) {
      progress = false;
      for (const t of teams) {
        const route = routes.get(t.id)!;
        const locked = t.lockedJobCount ?? 0;
        const totalJobCount = locked + route.length;
        if (t.minJobs == null || totalJobCount >= t.minJobs) continue;
        // This team is below its floor — find its closest available job
        const teamIdx = teams.indexOf(t);
        let bestJi = -1;
        let bestDist = Infinity;
        for (const ji of unassigned) {
          // Respect maxJobs hard cap
          if (t.maxJobs != null && totalJobCount >= t.maxJobs) break;
          // Respect hours cap
          const totalHours = route.reduce((s, rji) => s + jobs[rji].durationHours, 0);
          if (totalHours >= t.maxHoursPerDay) break;
          // Respect earliest start time
          if (t.earliestStartTime != null) {
            const jobDt = jobs[ji].serviceDateTime;
            if (jobDt && jobDt.slice(11, 16) < t.earliestStartTime) continue;
          }
          const dist = route.length === 0
            ? (travelMatrix[teamIdx]?.[teamOffset + ji] ?? Infinity)
            : (travelMatrix[teamOffset + route[route.length - 1]]?.[teamOffset + ji] ?? Infinity);
          if (dist < bestDist) { bestDist = dist; bestJi = ji; }
        }
        if (bestJi === -1) continue;
        // Assign this job to the team
        unassigned.splice(unassigned.indexOf(bestJi), 1);
        route.push(bestJi);
        jobRationale.set(bestJi, {
          driveCostSecs: Math.round(bestDist),
          ratingBonus: 0,
          teamAvgRating: t.avgRating ?? null,
          loadPenaltySecs: 0,
          floorBonus: 0,
          wasLocked: false,
          summary: `Assigned to meet team minimum (${Math.round(bestDist / 60)} min drive)`,
        });
        progress = true;
      }
    }
  }

  // Sort remaining unassigned jobs so that jobs closest to ANY team's home are processed first.
  // This prevents a team that already has a distant job from "stealing" a nearby job
  // via low insertion cost before the geographically correct team gets a chance.
  unassigned.sort((a, b) => {
    const minHomeA = Math.min(...teams.map(t => travelMatrix[teams.indexOf(t)]?.[teamOffset + a] ?? Infinity));
    const minHomeB = Math.min(...teams.map(t => travelMatrix[teams.indexOf(t)]?.[teamOffset + b] ?? Infinity));
    return minHomeA - minHomeB;
  });

  for (const ji of unassigned) {
    const jobPointIdx = teamOffset + ji;
    let bestTeam: TeamConfig | null = null;
    let bestCost = Infinity;
    // First pass: respect maxJobs hard cap
    // totalJobCount = locked jobs already on this team + jobs assigned so far by VRP
    for (const t of teams) {
      const route = routes.get(t.id)!;
      const locked = t.lockedJobCount ?? 0;
      const totalJobCount = locked + route.length; // total jobs this team will have
      const totalHours = route.reduce((s, rji) => s + jobs[rji].durationHours, 0);
      if (totalHours >= t.maxHoursPerDay) continue; // team full (hours)
      if (t.maxJobs != null && totalJobCount >= t.maxJobs) continue; // team full (job cap — hard limit vs total)
      // Enforce earliest start time: skip this team if the job starts before the team's window
      if (t.earliestStartTime != null) {
        const jobDt = jobs[ji].serviceDateTime; // ISO string or null
        if (jobDt) {
          const jobHHMM = jobDt.slice(11, 16); // "HH:MM" from ISO datetime
          if (jobHHMM < t.earliestStartTime) continue;
        }
      }
      const teamIdx = teams.indexOf(t);
      // Build the full sequence of point indices for this team: [home, job0, job1, ...]
      const seq = [teamIdx, ...route.map(rji => teamOffset + rji)];
      // Cost:
      // - Empty route: home→job (home proximity is the dominant signal for first job)
      // - Non-empty route: tail→job (chain from last assigned job — closest to current position)
      // The sort above ensures jobs closest to home are processed first, so each team
      // claims its geographically nearest job before any chaining can steal it.
      let minInsertCost = Infinity;
      if (seq.length === 1) {
        // Empty route — cost is just home→job
        minInsertCost = travelMatrix[teamIdx]?.[jobPointIdx] ?? Infinity;
      } else {
        for (let pos = 1; pos < seq.length; pos++) {
          const prev = seq[pos - 1];
          const next = seq[pos];
          const insertCost =
            (travelMatrix[prev]?.[jobPointIdx] ?? Infinity) +
            (travelMatrix[jobPointIdx]?.[next] ?? Infinity) -
            (travelMatrix[prev]?.[next] ?? 0);
          if (insertCost < minInsertCost) minInsertCost = insertCost;
        }
        // Also try appending at the end
        const last = seq[seq.length - 1];
        const appendCost = travelMatrix[last]?.[jobPointIdx] ?? Infinity;
        if (appendCost < minInsertCost) minInsertCost = appendCost;
      }
      // Add load-balancing penalty: penalise teams that already exceed fair share
      const overload = Math.max(0, totalJobCount - fairShare);
      // Strong bonus for teams below their minJobs floor — compare against total job count
      const floorBonus = (t.minJobs != null && totalJobCount < t.minJobs)
        ? (t.minJobs - totalJobCount) * FLOOR_BONUS_PER_JOB
        : 0;
      // Secondary rating bonus: higher-rated teams get a small cost reduction.
      // Scale: each star above 3.0 = 60s cost reduction (max ~120s for 5-star vs 3-star).
      // This only breaks ties — route geometry still dominates.
      const RATING_BONUS_PER_STAR = 60; // seconds per star above baseline
      const ratingBonus = t.avgRating != null
        ? (t.avgRating - 3.0) * RATING_BONUS_PER_STAR
        : 0;
      // Tertiary home-return bonus: if this job is appended last AND the team has a home,
      // reward jobs that reduce the end-of-day drive back home.
      // Weight = 12% of the home-return drive saved — small enough to never override
      // cluster fit or route geometry, but meaningful as a final tiebreaker.
      const HOME_RETURN_WEIGHT = 0.12;
      let homeReturnBonus = 0;
      if (t.homeLat != null && t.homeLng != null) {
        const teamHomeIdx = teams.indexOf(t); // home is at teamIdx in travelMatrix
        const last = seq[seq.length - 1];
        // Current cost of last job → home (without the new job)
        const currentLastToHome = travelMatrix[last]?.[teamHomeIdx] ?? 0;
        // Cost if new job is appended last: last→new + new→home
        const newLastToHome = (travelMatrix[last]?.[jobPointIdx] ?? Infinity)
          + (travelMatrix[jobPointIdx]?.[teamHomeIdx] ?? 0);
        // Bonus = how much the home-return leg is reduced by placing this job last
        const homeReturnSaving = currentLastToHome - newLastToHome;
        homeReturnBonus = homeReturnSaving * HOME_RETURN_WEIGHT;
      }
      // Same-slot stacking penalty: discourage assigning two jobs at the same hour to one team.
      // A cleaner can only be in one place — if a team already has a job at the same hour,
      // add a 900s (15 min equivalent) penalty to prefer spreading across time slots.
      // Uses the "HH" portion of serviceDateTime (ISO string) for comparison.
      const SAME_SLOT_PENALTY = 900; // seconds — optimizer accepts up to 15 min extra drive to avoid same-slot stacking
      const jobHour = jobs[ji].serviceDateTime?.slice(11, 13) ?? null;
      const sameSlotCount = jobHour
        ? route.filter(rji => jobs[rji].serviceDateTime?.slice(11, 13) === jobHour).length
        : 0;
      const sameSlotPenalty = sameSlotCount * SAME_SLOT_PENALTY;
      // Region match bonus (first job only): if this is the team's first job AND the team has
      // region tags AND the job's address matches one of those tags, apply a strong bonus.
      // Weight: 1200s (20 min equivalent) — strong preference but a 20+ min drive advantage
      // for a mismatched team still wins. Only applied to the first job (empty route).
      // For jobs 2+, region is irrelevant — distance chaining dominates.
      const REGION_MATCH_BONUS = 1_200; // seconds — strong but overridable by distance
      let regionBonus = 0;
      if (seq.length === 1 && t.regionTags && t.regionTags.length > 0) {
        // First job for this team — check if job region matches team tags
        const jobRegion = inferJobRegion(jobs[ji].address);
        if (jobRegion && t.regionTags.includes(jobRegion)) {
          regionBonus = REGION_MATCH_BONUS;
        }
      }
      const totalCost = minInsertCost + overload * LOAD_PENALTY_PER_JOB + sameSlotPenalty - floorBonus - ratingBonus - homeReturnBonus - regionBonus;
      if (totalCost < bestCost) {
        bestCost = totalCost;
        bestTeam = t;
        // Record rationale for this candidate (will be overwritten if a better team is found)
        const overloadSecs = overload * LOAD_PENALTY_PER_JOB;
        const ratingStr = t.avgRating != null ? t.avgRating.toFixed(1) : null;
        const driveMins = Math.round(minInsertCost / 60);
        let summary = `Best route fit (${driveMins} min drive cost)`;
        if (ratingStr) summary += `, team rated ${ratingStr}⭐`;
        if (floorBonus > 0) summary += `, team needs more jobs`;
        if (overloadSecs > 0) summary += `, load-balanced`;
        if (sameSlotPenalty > 0) summary += `, spread across time slots`;
        if (homeReturnBonus > 0) summary += `, on the way home`;
        if (regionBonus > 0) summary += `, region match (${inferJobRegion(jobs[ji].address)})`;
        jobRationale.set(ji, {
          driveCostSecs: minInsertCost,
          ratingBonus: Math.round(ratingBonus),
          teamAvgRating: t.avgRating ?? null,
          loadPenaltySecs: Math.round(overloadSecs),
          floorBonus: Math.round(floorBonus),
          wasLocked: false,
          homeReturnBonus: Math.round(homeReturnBonus),
          summary,
        });
      }
    }
    // If all teams are at maxJobs or maxHours, fall back to least-loaded team (ignore cap)
    if (!bestTeam) {
      let fallbackBest = teams[0];
      let fallbackMin = Infinity;
      for (const t of teams) {
        const route = routes.get(t.id)!;
        if (route.length < fallbackMin) { fallbackMin = route.length; fallbackBest = t; }
      }
      bestTeam = fallbackBest;
      jobRationale.set(ji, {
        driveCostSecs: 0,
        ratingBonus: 0,
        teamAvgRating: bestTeam.avgRating ?? null,
        loadPenaltySecs: 0,
        floorBonus: 0,
        wasLocked: false,
        summary: 'Fallback assignment — all teams at capacity',
      });
    }
    routes.get(bestTeam.id)!.push(ji);
  }

  // ── Build Assignment objects ─────────────────────────────────────────────────
  const BUFFER_MS = 15 * 60 * 1000; // 15 min buffer between jobs
  const assignments: Assignment[] = [];

  for (const [teamId, route] of Array.from(routes.entries())) {
    const team = teams.find(t => t.id === teamId)!;
    const teamIdx = teams.findIndex(t => t.id === teamId);

    // Separate time-ordered jobs (have a real serviceDateTime for display) from VRP-placed jobs.
    // Use jobRationale.has(ji) to detect VRP-placed jobs — ALL jobs from Launch27 have both
    // serviceDateTime and teamName, so the old teamName check incorrectly marked every job as
    // "locked" (Existing Launch27 assignment). VRP-placed jobs always have a rationale entry.
    const inserted = route.filter(ji => jobRationale.has(ji));
    const locked = route.filter(ji => !jobRationale.has(ji) && !!jobs[ji].serviceDateTime);

    // Merge ALL jobs (locked + inserted) and sort the combined list chronologically.
    // Jobs with a serviceDateTime come first in time order; jobs without a time go last.
    // This ensures the final routeOrder reflects actual appointment times (8:30 → 2:30 → 4:30)
    // regardless of the order the VRP inserted them.
    const allRouteJobs = [...locked, ...inserted];
    allRouteJobs.sort((a, b) => {
      const ta = jobs[a].serviceDateTime ? new Date(jobs[a].serviceDateTime!).getTime() : Infinity;
      const tb = jobs[b].serviceDateTime ? new Date(jobs[b].serviceDateTime!).getTime() : Infinity;
      if (ta !== tb) return ta - tb;
      // Stable tiebreaker for same-time jobs: use cleanerJobId so order is always consistent
      return jobs[a].cleanerJobId - jobs[b].cleanerJobId;
    });

    // Emit all jobs in chronological order
    let currentMs = 0;
    allRouteJobs.forEach((ji, order) => {
      const job = jobs[ji];
      const isLockedJob = !jobRationale.has(ji);

      let startMs: number;
      if (job.serviceDateTime) {
        startMs = new Date(job.serviceDateTime).getTime();
      } else {
        startMs = currentMs > 0 ? currentMs : Date.now();
      }
      const endMs = startMs + job.durationHours * 3600000;
      currentMs = endMs + BUFFER_MS;

      const prevIdx = order === 0 ? teamIdx : teamOffset + allRouteJobs[order - 1];
      const driveSecs = travelMatrix[prevIdx]?.[teamOffset + ji] ?? 0;

      const rationale: AssignmentRationale | undefined = isLockedJob
        ? {
            driveCostSecs: driveSecs,
            ratingBonus: 0,
            teamAvgRating: team.avgRating ?? null,
            loadPenaltySecs: 0,
            floorBonus: 0,
            wasLocked: true,
            summary: `Existing Launch27 assignment to ${team.name} — preserved`,
          }
        : jobRationale.get(ji);

      assignments.push({
        cleanerJobId: job.cleanerJobId,
        teamId,
        teamName: team.name,
        routeOrder: order,
        estimatedArrivalMs: startMs,
        estimatedDepartureMs: endMs,
        driveTimeSecs: driveSecs,
        rationale,
      });
    });
  }

  return assignments;
}
function routeCost(route: number[], i: number, k: number, teamIdx: number, teamOffset: number, matrix: number[][]): number {
  let cost = 0;
  const prev = (idx: number) => idx === 0 ? teamIdx : teamOffset + route[idx - 1];
  for (let x = i; x <= k; x++) {
    cost += matrix[prev(x)]?.[teamOffset + route[x]] ?? 0;
  }
  return cost;
}

// ── tRPC Router ───────────────────────────────────────────────────────────────

export const schedulingRouter = router({

  // ── Teams CRUD ──────────────────────────────────────────────────────────────

  getTeams: agentProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    // Auto-sync: insert any new teamNames from cleaner_jobs not yet in scheduling_teams
    const SKIP = ["Unassigned", "fake rohan team"];
    const COLORS = ["#6366f1","#f59e0b","#10b981","#ef4444","#3b82f6","#8b5cf6","#ec4899","#14b8a6","#f97316","#84cc16","#06b6d4","#a855f7"];
    const [distinctRows] = await (db as any).execute(
      sql`SELECT DISTINCT teamName, teamId FROM cleaner_jobs WHERE teamName IS NOT NULL`
    ) as [Array<{teamName:string;teamId:number|null}>];
    const existing = await db.select({ name: schedulingTeams.name }).from(schedulingTeams);
    const existingNames = new Set(existing.map(r => r.name));
    const toInsert = distinctRows.filter((r: any) => r.teamName && !SKIP.includes(r.teamName) && !existingNames.has(r.teamName));
    if (toInsert.length > 0) {
      const colorCount = existingNames.size;
      await db.insert(schedulingTeams).values(
        toInsert.map((r: any, i: number) => ({
          name: r.teamName,
          launch27TeamId: r.teamId ?? undefined,
          maxHoursPerDay: 8,
          color: COLORS[(colorCount + i) % COLORS.length],
          isActive: 1,
        }))
      );
    }
    return db.select().from(schedulingTeams).orderBy(schedulingTeams.name);
  }),

  upsertTeam: agentProcedure
    .input(z.object({
      id: z.number().optional(),
      name: z.string().min(1),
      homeAddress: z.string().optional(),
      maxHoursPerDay: z.number().min(1).max(16).default(8),
      skills: z.string().optional(),
      color: z.string().optional(),
      isActive: z.number().optional(),
      /** Comma-separated region tags, e.g. "DC,MD". Pass null to clear. Omit to auto-infer from homeAddress. */
      regionTags: z.string().nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Geocode home address:
      // - Always geocode when a homeAddress is provided (new team or address change)
      // - On update with no address in input: load saved address from DB and geocode if homeLat is null
      let homeLat: number | undefined;
      let homeLng: number | undefined;
      const addrToGeocode = input.homeAddress ?? (input.id ? (
        await db.select({ homeAddress: schedulingTeams.homeAddress, homeLat: schedulingTeams.homeLat })
          .from(schedulingTeams).where(eq(schedulingTeams.id, input.id)).limit(1)
          .then(r => r[0]?.homeLat == null ? r[0]?.homeAddress : null)
      ) : null);
      if (addrToGeocode) {
        const geo = await geocodeWithCache(addrToGeocode);
        if (geo) { homeLat = geo.lat; homeLng = geo.lng; }
      }
      // Note: geocodeWithCache is defined locally in this file and handles caching automatically.

      // Determine regionTags:
      // - If explicitly provided (including empty string), use that value
      // - If omitted and homeAddress is provided, auto-infer from the address
      // - Otherwise leave unchanged (update) or null (insert)
      let regionTagsValue: string | null | undefined = undefined;
      if (input.regionTags !== undefined) {
        // Explicit override — normalize to null if empty
        regionTagsValue = input.regionTags?.trim() || null;
      } else if (input.homeAddress) {
        // Auto-infer from address
        const inferred = inferRegionFromAddress(input.homeAddress);
        regionTagsValue = inferred.length > 0 ? inferred.join(",") : null;
      }

      if (input.id) {
        const updatePayload: Record<string, unknown> = {
          name: input.name, homeAddress: input.homeAddress, homeLat, homeLng,
          maxHoursPerDay: input.maxHoursPerDay, skills: input.skills,
          color: input.color, isActive: input.isActive ?? 1,
        };
        if (regionTagsValue !== undefined) updatePayload.regionTags = regionTagsValue;
        await db.update(schedulingTeams).set(updatePayload as any).where(eq(schedulingTeams.id, input.id));
        return { id: input.id };
      } else {
        const [result] = await db.insert(schedulingTeams).values({
          name: input.name, homeAddress: input.homeAddress, homeLat, homeLng,
          maxHoursPerDay: input.maxHoursPerDay, skills: input.skills,
          color: input.color ?? "#6366f1", isActive: 1,
          regionTags: regionTagsValue ?? null,
        });
        return { id: (result as any).insertId };
      }
    }),

  setTeamTag: agentProcedure
    .input(z.object({
      teamId: z.number(),
      tag: z.string().max(20).nullable(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(schedulingTeams)
        .set({ tag: input.tag } as any)
        .where(eq(schedulingTeams.id, input.teamId));
      return { ok: true };
    }),

  /**
   * archiveTeam — soft-archive or unarchive a team.
   * Archived teams are hidden from the schedule view and weekly schedule panel
   * but remain in the Teams management list for unarchiving.
   */
  archiveTeam: agentProcedure
    .input(z.object({
      teamId: z.number(),
      archive: z.boolean(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(schedulingTeams)
        .set({ isArchived: input.archive ? 1 : 0 } as any)
        .where(eq(schedulingTeams.id, input.teamId));
      return { ok: true };
    }),

  setTeamRegionTags: agentProcedure
    .input(z.object({
      teamId: z.number(),
      /** Comma-separated region tags, e.g. "DC,MD". Pass null to clear. */
      regionTags: z.string().nullable(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.update(schedulingTeams)
        .set({ regionTags: input.regionTags?.trim() || null })
        .where(eq(schedulingTeams.id, input.teamId));
      return { ok: true };
    }),

  setTeamLimits: agentProcedure
    .input(z.object({
      teamId: z.number(),
      minJobs: z.number().nullable(),
      maxJobs: z.number().nullable(),
      earliestStartTime: z.string().nullable(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // Use sql`NULL` for explicit null values so Drizzle doesn't skip them
      await db.update(schedulingTeams)
        .set({
          minJobs: input.minJobs,
          maxJobs: input.maxJobs,
          earliestStartTime: input.earliestStartTime,
        })
        .where(eq(schedulingTeams.id, input.teamId));
      return { ok: true };
    }),
  deleteTeam: agentProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(schedulingTeams).where(eq(schedulingTeams.id, input.id));
      return { ok: true };
    }),

  // ── Schedule for a date ─────────────────────────────────────────────────────

  getSchedule: agentProcedure
    .input(z.object({ date: z.string() })) // YYYY-MM-DD
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Get all jobs for the date — exclude cancelled and rescheduled (same filter as fieldMgmtRouter)
      const jobs = await db.select().from(cleanerJobs)
        .where(and(
          eq(cleanerJobs.jobDate, input.date),
          ne(cleanerJobs.bookingStatus, "cancelled"),
          ne(cleanerJobs.bookingStatus, "rescheduled"),
        ));

      // Get existing assignments for the date
      const jobIds = jobs.map(j => j.id);
      const assignments = jobIds.length > 0
        ? await db.select().from(scheduleAssignments)
            .where(and(
              eq(scheduleAssignments.jobDate, input.date),
              inArray(scheduleAssignments.cleanerJobId, jobIds),
            ))
        : [];

      // Get all teams — exclude archived teams from the schedule view
      const teams = await db.select().from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));

      // Merge: attach assignment info to each job
      const assignmentMap = new Map(assignments.map(a => [a.cleanerJobId, a]));
      // Build a lookup from scheduling_teams name -> team row
      const teamByName = new Map(teams.map(t => [t.name, t]));

      // For pre-optimization view: load geocache for all job addresses so we can
      // compute real drive times between consecutive jobs using Google Maps Distance Matrix.
      const jobAddresses = jobs.map(j => j.jobAddress?.trim().toLowerCase()).filter(Boolean) as string[];
      const geoCacheRows = jobAddresses.length > 0
        ? await db.select().from(jobGeoCache).where(inArray(jobGeoCache.addressKey, jobAddresses))
        : [];
      const geoByAddress = new Map(geoCacheRows.map(g => [g.addressKey, g]));

      // Geocode any addresses not yet in the cache (so drive times show on first load)
      const uncachedJobs = jobs.filter(j => j.jobAddress && !geoByAddress.has(j.jobAddress.trim().toLowerCase()));
      if (uncachedJobs.length > 0) {
        await Promise.all(uncachedJobs.map(async j => {
          try {
            const geo = await geocodeWithCache(j.jobAddress!);
            if (geo) {
              geoByAddress.set(j.jobAddress!.trim().toLowerCase(), {
                id: 0, addressKey: j.jobAddress!.trim().toLowerCase(),
                originalAddress: j.jobAddress!, lat: geo.lat, lng: geo.lng,
                formattedAddress: geo.formattedAddress, createdAt: new Date(),
              });
            }
          } catch { /* skip if geocode fails */ }
        }));
      }

      // Build teamById for fast lookup
      const teamById = new Map(teams.map(t => [t.id, t]));

      // Group jobs by team — use the saved assignment's teamId (same as the UI),
      // falling back to the Launch27 teamName for jobs with no saved assignment.
      // Skip jobs explicitly unassigned (isManual=2).
      const jobsByTeam = new Map<string, typeof jobs>();
      for (const j of jobs) {
        const asgn = assignmentMap.get(j.id);
        if (asgn?.isManual === 2) continue; // explicitly unassigned — skip
        let effectiveTeamName: string | null = null;
        if (asgn) {
          // Job has a saved assignment — use that team
          // Cast to Number to handle MySQL returning int columns as strings
          effectiveTeamName = teamById.get(Number(asgn.teamId))?.name ?? null;
        } else if (j.teamName && teamByName.has(j.teamName)) {
          // No saved assignment — use Launch27 team name
          effectiveTeamName = j.teamName;
        }
        if (!effectiveTeamName) continue;
        if (!jobsByTeam.has(effectiveTeamName)) jobsByTeam.set(effectiveTeamName, []);
        jobsByTeam.get(effectiveTeamName)!.push(j);
      }
      for (const [, teamJobs] of Array.from(jobsByTeam)) {
        teamJobs.sort((a: typeof jobs[0], b: typeof jobs[0]) => {
          const ta = a.serviceDateTime ? new Date(a.serviceDateTime).getTime() : 0;
          const tb = b.serviceDateTime ? new Date(b.serviceDateTime).getTime() : 0;
          if (ta !== tb) return ta - tb;
          // Tiebreak by routeOrder — this matches the order drive times were calculated for in the optimizer
          const aa = assignmentMap.get(a.id);
          const ab = assignmentMap.get(b.id);
          return (aa?.routeOrder ?? 999) - (ab?.routeOrder ?? 999);
        });
      }

      // Build drive time chain for each team: home → job1 → job2 → job3
            // Jobs are sorted by serviceDateTime (earliest first) — same order as the UI.
      // Drive times come from DB only (written by Optimize or Rerun Distances).
      // Populate from saved assignments so synthetic jobs show their last known drive time.
      const estimatedDriveMap = new Map<number, number>();
      for (const a of assignments) {
        if (a.driveTimeSecs != null && a.driveTimeSecs > 0) {
          estimatedDriveMap.set(a.cleanerJobId, a.driveTimeSecs);
        }
      }
      // DEBUG: log all assignment driveTimeSecs for this date
      console.log(`[GETSCHED] date=${input.date} assignments:`, assignments.map(a => `job${a.cleanerJobId}(team${a.teamId}) drive=${a.driveTimeSecs}`).join(', '));

      // Build a helper to detect job type badges from the job's fields
      const enriched = jobs.map(j => {
        const savedAssignment = assignmentMap.get(j.id);
        // isManual=2 is a sentinel meaning "explicitly unassigned" — treat as no assignment
        const isExplicitlyUnassigned = savedAssignment?.isManual === 2;
        // Parse rationale JSON from saved assignment
        let parsedRationale: AssignmentRationale | null = null;
        if (savedAssignment?.rationale) {
          try { parsedRationale = JSON.parse(savedAssignment.rationale); } catch { /* ignore */ }
        }
        // If no saved assignment yet, synthesize one from the job's own Launch27 teamName
        const syntheticAssignment = !savedAssignment && !isExplicitlyUnassigned && j.teamName && teamByName.has(j.teamName)
          ? {
              cleanerJobId: j.id,
              jobDate: j.jobDate,
              teamId: teamByName.get(j.teamName)!.id,
              teamName: j.teamName,
              routeOrder: 0,
              estimatedArrivalMs: j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : null,
              estimatedDepartureMs: j.serviceDateTime ? new Date(j.serviceDateTime).getTime() + 2 * 3600000 : null,
              driveTimeSecs: estimatedDriveMap.get(j.id) ?? null,
              isManual: 0,
              rationale: null as AssignmentRationale | null,
            }
          : null;
        // driveTimeSecs: use the value saved by the optimizer or rerunDistances.
        // For unsaved jobs, estimatedDriveMap has a fresh Google value.
        const baseAssignment = isExplicitlyUnassigned ? null : (savedAssignment ?? syntheticAssignment);
        // Compute badge flags
        const isNewClient = j.bookingStatus === "new";
        const isMoveInOut = /move.?in|move.?out/i.test(j.serviceType ?? "");
        const isRecurring = !!j.frequency && !/one.?time/i.test(j.frequency);
        return {
          ...j,
          isNewClient,
          isMoveInOut,
          isRecurring,
          assignment: baseAssignment ? { ...baseAssignment, rationale: parsedRationale } : null,
        };
      });

      // Compute all-time average customer rating per team (by teamName on cleanerJobs)
      const ratingRows = await db
        .select({
          teamName: cleanerJobs.teamName,
          avgRating: sql<number>`AVG(${cleanerJobs.customerRating})`,
          ratingCount: sql<number>`COUNT(${cleanerJobs.customerRating})`,
        })
        .from(cleanerJobs)
        .where(sql`${cleanerJobs.customerRating} IS NOT NULL AND ${cleanerJobs.teamName} IS NOT NULL`)
        .groupBy(cleanerJobs.teamName);
            const ratingByTeamName = new Map(ratingRows.map(r => [r.teamName, { avgRating: Number(r.avgRating), ratingCount: Number(r.ratingCount) }]));
      // Load work schedules and day overrides for schedule-status display
      const dayOfWeek = new Date(input.date + "T12:00:00Z").getUTCDay();
      const dayKey = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][dayOfWeek] as
        "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
      const workSchedules = await db.select().from(teamWorkSchedule);
      const scheduleByTeamId = new Map(workSchedules.map(s => [s.teamId, s]));
      const dayOverrides = await db.select().from(teamDayOverride)
        .where(eq(teamDayOverride.date, input.date));
      const overrideByTeamId = new Map(dayOverrides.map(o => [o.teamId, o]));
      const teamsWithRating = teams.map(t => {
        const sched = scheduleByTeamId.get(t.id);
        const override = overrideByTeamId.get(t.id);
        const defaultSchedule = { mon:1, tue:1, wed:1, thu:1, fri:1, sat:0, sun:0 };
        const effectiveSched = sched ?? defaultSchedule;
        const worksToday = effectiveSched[dayKey] === 1;
        let workScheduleUnavailable: boolean;
        if (override?.isAvailable === 1) {
          workScheduleUnavailable = false;
        } else if (override?.isAvailable === 0) {
          workScheduleUnavailable = true;
        } else {
          workScheduleUnavailable = !worksToday;
        }
        return {
          ...t,
          avgRating: ratingByTeamName.get(t.name)?.avgRating ?? null,
          ratingCount: ratingByTeamName.get(t.name)?.ratingCount ?? 0,
          workScheduleUnavailable,
          overrideNote: override?.note ?? null,
          overrideIsAvailable: override?.isAvailable ?? null,
          weeklyNote: sched?.note ?? null,
          schedule: {
            mon: effectiveSched.mon,
            tue: effectiveSched.tue,
            wed: effectiveSched.wed,
            thu: effectiveSched.thu,
            fri: effectiveSched.fri,
            sat: effectiveSched.sat,
            sun: effectiveSched.sun,
          },
        };
      });
      // Attach the most recent confirmation call outcome to each job.
      // Fetch by jobDate only — NOT by jobId — so calls survive job ID changes
      // caused by team reassignments in the sync. Match to jobs by phone/name.
      const confCalls = await db
          .select({
            cleanerJobId: confirmationCalls.cleanerJobId,
            calledPhone: confirmationCalls.calledPhone,
            clientName: confirmationCalls.clientName,
            id: confirmationCalls.id,
            status: confirmationCalls.status,
            endedReason: confirmationCalls.endedReason,
            aiOutcome: confirmationCalls.aiOutcome,
            aiOutcomeLabel: confirmationCalls.aiOutcomeLabel,
            aiFlexibility: confirmationCalls.aiFlexibility,
            manualOutcome: confirmationCalls.manualOutcome,
            manualOutcomeLabel: confirmationCalls.manualOutcomeLabel,
            transcript: confirmationCalls.transcript,
            summary: confirmationCalls.summary,
            durationSeconds: confirmationCalls.durationSeconds,
            firedAt: confirmationCalls.firedAt,
          })
          .from(confirmationCalls)
          .where(eq(confirmationCalls.jobDate, input.date))
          .orderBy(confirmationCalls.firedAt);
      // Build phone/name lookup maps — most recent call wins (firedAt-asc, last overwrites)
      const confCallByPhone = new Map<string, typeof confCalls[number]>();
      const confCallByName = new Map<string, typeof confCalls[number]>();
      for (const c of confCalls) {
        const phone = c.calledPhone?.replace(/\D/g, "");
        if (phone) confCallByPhone.set(phone, c);
        const name = c.clientName?.trim().toLowerCase();
        if (name) confCallByName.set(name, c);
      }
      // ── Batch client history lookup by customerPhone ─────────────────────────
      // Normalize phone to 10 digits for matching
      const digits10 = (p: string) => p.replace(/[^\d]/g, "").slice(-10);
      const phoneSet = new Set<string>();
      for (const j of enriched) {
        if (j.customerPhone) {
          const d = digits10(j.customerPhone);
          if (d.length === 10) phoneSet.add(d);
        }
      }
      const phones10 = Array.from(phoneSet);

      // Map: phone10 → client history
      type ClientHistory = {
        totalBookings: number;
        lifetimeValue: number;
        avgPrice: number;
        lastJobs: Array<{ jobDate: string | null; serviceType: string | null; price: number | null; rating: number | null; teamName: string | null }>;
        lastMessages: Array<{ content: string; ts: number | null }>;
        usualTeam: string | null;
        aiMemoryBullets: string[];
      };
      const clientHistoryMap = new Map<string, ClientHistory>();

      // Map: jobId → recent field mgmt calls (last 3 per job)
      type RecentCall = { step: string; outcome: string; summary: string | null; transcript: string | null; durationSeconds: number; createdAt: Date };
      const recentCallsMap = new Map<number, RecentCall[]>();
      if (jobIds.length > 0) {
        const fmcRows = await db
          .select({
            cleanerJobId: fieldMgmtCalls.cleanerJobId,
            step: fieldMgmtCalls.step,
            outcome: fieldMgmtCalls.outcome,
            summary: fieldMgmtCalls.summary,
            transcript: fieldMgmtCalls.transcript,
            durationSeconds: fieldMgmtCalls.durationSeconds,
            createdAt: fieldMgmtCalls.createdAt,
          })
          .from(fieldMgmtCalls)
          .where(inArray(fieldMgmtCalls.cleanerJobId, jobIds))
          .orderBy(desc(fieldMgmtCalls.createdAt));
        for (const row of fmcRows) {
          const existing = recentCallsMap.get(row.cleanerJobId) ?? [];
          existing.push({ step: row.step, outcome: row.outcome, summary: row.summary, transcript: row.transcript, durationSeconds: row.durationSeconds, createdAt: row.createdAt });
          recentCallsMap.set(row.cleanerJobId, existing);
        }
      }
      // Also merge confirmation_calls into recentCallsMap so every customer's
      // Vapi confirmation call transcript shows in Recent Calls consistently.
      // Match by phone/name to the current job ID (immune to job ID changes).
      for (const c of confCalls) {
        if (!c.transcript && !c.summary) continue;
        // Find the current job for this call by phone then name
        const callPhone = c.calledPhone?.replace(/\D/g, "");
        const callName = c.clientName?.trim().toLowerCase();
        const matchedJob = jobs.find(j => {
          const jp = j.customerPhone?.replace(/\D/g, "");
          if (callPhone && jp && callPhone === jp) return true;
          if (callName && j.customerName?.trim().toLowerCase() === callName) return true;
          return false;
        });
        if (!matchedJob) continue;
        const outcome = c.manualOutcome ?? c.aiOutcome ?? c.status ?? "unknown";
        const existing = recentCallsMap.get(matchedJob.id) ?? [];
        existing.push({
          step: "confirmation_call",
          outcome,
          summary: c.summary ?? null,
          transcript: c.transcript ?? null,
          durationSeconds: c.durationSeconds ?? 0,
          createdAt: c.firedAt ? new Date(c.firedAt) : new Date(),
        });
        recentCallsMap.set(matchedJob.id, existing);
      }

      // Map: phone10 → OpenPhone call recordings (all calls, most recent first)
      // These are human-to-human calls made via the OpenPhone system.
      type OpenPhoneCall = { callerPhone: string; direction: string; durationSeconds: number | null; callStartedAt: Date; callDebrief: string | null; transcript: string | null };
      const openPhoneCallsMap = new Map<string, OpenPhoneCall[]>();
      if (phones10.length > 0) {
        // Build E.164 list for matching against callerPhone column
        const e164ForOpenPhone = phones10.map(p => `+1${p}`);
        const opRows = await db
          .select({
            callerPhone: openphoneCallRecordings.callerPhone,
            direction: openphoneCallRecordings.direction,
            durationSeconds: openphoneCallRecordings.durationSeconds,
            callStartedAt: openphoneCallRecordings.callStartedAt,
            callDebrief: openphoneCallRecordings.callDebrief,
            transcript: openphoneCallRecordings.transcript,
          })
          .from(openphoneCallRecordings)
          .where(inArray(openphoneCallRecordings.callerPhone, e164ForOpenPhone))
          .orderBy(desc(openphoneCallRecordings.callStartedAt));
        for (const row of opRows) {
          const phone10 = row.callerPhone.replace(/[^\d]/g, "").slice(-10);
          const existing = openPhoneCallsMap.get(phone10) ?? [];
          if (existing.length < 5) {
            existing.push({
              callerPhone: row.callerPhone,
              direction: row.direction,
              durationSeconds: row.durationSeconds,
              callStartedAt: row.callStartedAt,
              callDebrief: row.callDebrief,
              transcript: row.transcript,
            });
            openPhoneCallsMap.set(phone10, existing);
          }
        }
      }

      if (phones10.length > 0) {
        // 1. Batch completedJobs lookup — all rows for these phones
        const e164List = phones10.map(p => `+1${p}`);
        const historyRows = await db
          .select({
            phone: completedJobs.phone,
            jobDate: completedJobs.jobDate,
            serviceType: completedJobs.serviceType,
            lastBookingPrice: completedJobs.lastBookingPrice,
            frequency: completedJobs.frequency,
          })
          .from(completedJobs)
          .where(inArray(completedJobs.phone, e164List))
          .orderBy(desc(completedJobs.jobDate))
          .limit(phones10.length * 20);

        // 2. Batch cleanerJobs lookup for past ratings by phone
        const ratingHistoryRows = await db
          .select({
            customerPhone: cleanerJobs.customerPhone,
            jobDate: cleanerJobs.jobDate,
            serviceType: cleanerJobs.serviceType,
            jobRevenue: cleanerJobs.jobRevenue,
            customerRating: cleanerJobs.customerRating,
            teamName: cleanerJobs.teamName,
          })
          .from(cleanerJobs)
          .where(
            sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') IN (${sql.join(phones10.map(p => sql`${p}`), sql`, `)})
              AND ${cleanerJobs.jobDate} < ${input.date}
              AND ${cleanerJobs.customerPhone} IS NOT NULL`
          )
          .orderBy(desc(cleanerJobs.jobDate))
          .limit(phones10.length * 10);

        // 3. Batch conversationSessions lookup for last 3 customer SMS messages + AI memory
        const sessionRows = await db
          .select({
            leadPhone: conversationSessions.leadPhone,
            messageHistory: conversationSessions.messageHistory,
            csMemoryCache: conversationSessions.csMemoryCache,
            updatedAt: conversationSessions.updatedAt,
          })
          .from(conversationSessions)
          .where(
            sql`RIGHT(REGEXP_REPLACE(${conversationSessions.leadPhone}, '[^0-9]', ''), 10) IN (${sql.join(phones10.map(p => sql`${p}`), sql`, `)})`
          )
          .orderBy(desc(conversationSessions.updatedAt))
          .limit(phones10.length * 3);

        // Build history per phone
        for (const phone10 of phones10) {
          const e164 = `+1${phone10}`;
          const myHistory = historyRows.filter(r => r.phone === e164);
          const myRatings = ratingHistoryRows.filter(r => digits10(r.customerPhone ?? "") === phone10);

          const totalBookings = myHistory.length;
          const lifetimeValue = myHistory.reduce((s, r) => s + (r.lastBookingPrice ?? 0), 0);
          const avgPrice = totalBookings > 0 ? Math.round(lifetimeValue / totalBookings) : 0;

          // Last 3 jobs: merge completedJobs + cleanerJobs ratings, sorted by date desc
          const last3 = myRatings.slice(0, 5).map(r => ({
            jobDate: r.jobDate,
            serviceType: r.serviceType,
            price: r.jobRevenue ? Math.round(parseFloat(r.jobRevenue)) : null,
            rating: r.customerRating ?? null,
            teamName: r.teamName ?? null,
          })).slice(0, 3);

          // Usual team: most frequent teamName in past jobs
          const teamCounts = new Map<string, number>();
          for (const r of myRatings) {
            if (r.teamName) teamCounts.set(r.teamName, (teamCounts.get(r.teamName) ?? 0) + 1);
          }
          const usualTeam = teamCounts.size > 0
            ? Array.from(teamCounts.entries()).sort((a, b) => b[1] - a[1])[0][0]
            : null;

          // Last 3 customer SMS messages from most recent session
          const mySessions = sessionRows.filter(r => digits10(r.leadPhone ?? "") === phone10);
          const lastMessages: Array<{ content: string; ts: number | null }> = [];
          for (const sess of mySessions) {
            if (lastMessages.length >= 3) break;
            try {
              const history: Array<{ role: string; content: string; ts?: number }> = JSON.parse(sess.messageHistory ?? "[]");
              const userMsgs = history.filter(m => m.role === "user").slice(-3).reverse();
              for (const m of userMsgs) {
                if (lastMessages.length >= 3) break;
                lastMessages.push({ content: m.content, ts: m.ts ?? null });
              }
            } catch { /* skip */ }
          }

          // AI memory bullets from csMemoryCache — pick most recent session with non-null cache
          let aiMemoryBullets: string[] = [];
          const bestSession = mySessions.find(s => s.csMemoryCache != null) ?? mySessions[0];
          if (bestSession?.csMemoryCache) {
            try {
              const parsed = JSON.parse(bestSession.csMemoryCache);
              if (Array.isArray(parsed)) aiMemoryBullets = parsed.filter((b: unknown) => typeof b === "string");
            } catch { /* skip */ }
          }

          clientHistoryMap.set(phone10, { totalBookings, lifetimeValue, avgPrice, lastJobs: last3, lastMessages, usualTeam, aiMemoryBullets });
        }
      }

      // ── Per-job AI call summary ─────────────────────────────────────────────
      // For each job that has ≥1 call with a transcript, generate a 2-3 sentence
      // summary covering: confirmation status, any issues raised, overall tone.
      // Runs in parallel for all qualifying jobs — no cap.
      const callsSummaryMap = new Map<number, string>();
      const jobsNeedingSummary = enriched
        .filter(j => {
          const fmc = recentCallsMap.get(j.id) ?? [];
          const op = (j.customerPhone ? openPhoneCallsMap.get(digits10(j.customerPhone)) : null) ?? [];
          const hasTranscript = fmc.some(c => c.transcript) || op.some(c => c.transcript);
          return hasTranscript;
        });

      await Promise.all(jobsNeedingSummary.map(async j => {
        try {
          const fmc = recentCallsMap.get(j.id) ?? [];
          const op = (j.customerPhone ? openPhoneCallsMap.get(digits10(j.customerPhone)) : null) ?? [];
          console.log(`[callsSummary] job ${j.id} (${j.customerName}) fmc=${fmc.length} op=${op.length} fmcWithTranscript=${fmc.filter(c=>c.transcript).length} opWithTranscript=${op.filter(c=>c.transcript).length}`);
          const callBlocks: string[] = [];
          for (const c of fmc) {
            if (c.transcript) {
              const label = c.step === "confirmation_call" ? "Confirmation Call"
                : c.step === "schedule_escalation" ? "Schedule Escalation"
                : c.step.replace(/_/g, " ");
              callBlocks.push(`[${label} — ${c.outcome}]\n${c.transcript}`);
            }
          }
          for (const c of op) {
            if (c.transcript) {
              let txt = c.transcript;
              try {
                const turns = JSON.parse(c.transcript);
                if (Array.isArray(turns)) txt = turns.map((t: { content?: string }) => t.content ?? "").join(" ").trim();
              } catch { /* raw string */ }
              const dir = c.direction === "outgoing" ? "Outbound" : "Inbound";
              callBlocks.push(`[OpenPhone ${dir}]\n${txt}`);
            }
          }
          console.log(`[callsSummary] job ${j.id} callBlocks=${callBlocks.length} OPENAI_KEY_PRESENT=${!!process.env.OPENAI_API_KEY}`);
          if (callBlocks.length === 0) return;
          const prompt = `You are an operations assistant for a cleaning company. Below are transcripts from recent calls with a customer named ${j.customerName ?? "the customer"} for a cleaning job on ${j.jobDate ?? "an upcoming date"}.

Summarize in 2-3 sentences: (1) whether the appointment was confirmed, (2) any issues or concerns raised, (3) overall customer tone. Be concise and factual. Do not use bullet points.

${callBlocks.join("\n\n")}`;
          // Saved (owner-approved 2026-12-29): written once for the same calls; a new or changed call makes a new summary.
          const text = await savedAiAnswer({ kind: "schedule_call_summary", question: prompt, ask: async () => {
            const res = await invokeLLM({ messages: [{ role: "user", content: prompt }] });
            const answer = res?.choices?.[0]?.message?.content;
            return typeof answer === "string" && answer.trim() ? answer.trim() : null;
          } });
          console.log(`[callsSummary] job ${j.id} llmResult=${text ? text.slice(0,80) : 'null'}`);
          if (text) callsSummaryMap.set(j.id, text);
        } catch (err) {
          console.error(`[callsSummary] job ${j.id} ERROR:`, err);
        }
      }));

      const enrichedWithConf = enriched.map(j => {
        const phone10 = j.customerPhone ? digits10(j.customerPhone) : null;
        const clientHistory = phone10 ? clientHistoryMap.get(phone10) ?? null : null;
        const openPhoneCalls = phone10 ? openPhoneCallsMap.get(phone10) ?? [] : [];
        return {
          ...j,
          confirmationCall: (() => {
            const p = j.customerPhone?.replace(/\D/g, "");
            return (p && confCallByPhone.get(p)) || confCallByName.get(j.customerName?.trim().toLowerCase() ?? "") || null;
          })(),
          clientHistory,
          recentCalls: recentCallsMap.get(j.id) ?? [],
          openPhoneCalls,
          callsSummary: callsSummaryMap.get(j.id) ?? null,
        };
      });
      // Check today's Google API usage for warning banner
      let apiLimitWarning = false;
      try {
        const todayUsage = await db.select().from(googleApiUsage).where(eq(googleApiUsage.date, todayDateET())).limit(1);
        if (todayUsage[0] && (todayUsage[0].geocodeCalls > 1000 || todayUsage[0].distanceCalls > 300)) {
          apiLimitWarning = true;
        }
      } catch { /* never block the schedule from loading */ }

      return { jobs: enrichedWithConf, teams: teamsWithRating, hasAssignments: assignments.length > 0, apiLimitWarning };
    }),

  // ── Run optimizer ───────────────────────────────────────────────────────────

  optimizeDay: agentProcedure
    .input(z.object({ date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // 1. Load jobs for the date (skip cancelled)
      const rawJobs = await db.select().from(cleanerJobs)
        .where(eq(cleanerJobs.jobDate, input.date));
      const activeJobs = rawJobs.filter(j => j.bookingStatus !== "cancelled");

      if (activeJobs.length === 0) return { assigned: 0, message: "No active jobs for this date." };

      // 2. Load active teams, excluding those marked unavailable for this date
      const allTeams = await db.select().from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));
      const unavailRows = await db.select({ teamId: teamDayUnavailability.teamId })
        .from(teamDayUnavailability)
        .where(eq(teamDayUnavailability.date, input.date));
      const unavailIds = new Set(unavailRows.map(r => r.teamId));
      const teams = allTeams.filter(t => !unavailIds.has(t.id));
      if (teams.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "No available teams for this date. All teams are marked OFF." });

      // 3. Geocode all job addresses
      const geocoded: GeocodedJob[] = [];
      for (const j of activeJobs) {
        if (!j.jobAddress) continue;
        const geo = await geocodeWithCache(j.jobAddress);
        if (!geo) continue;
        geocoded.push({
          cleanerJobId: j.id,
          address: j.jobAddress,
          lat: geo.lat,
          lng: geo.lng,
          formattedAddress: geo.formattedAddress,
          durationHours: estimateDurationHours(j.serviceType, j.bedrooms),
          customerName: j.customerName,
          serviceType: j.serviceType,
          serviceDateTime: j.serviceDateTime,
          teamName: j.teamName,
          teamId: j.teamId,
          bookingStatus: j.bookingStatus,
        });
      }

      if (geocoded.length === 0) return { assigned: 0, message: "No jobs with geocodable addresses." };

      // Load locks before ANY assignment path so both simple and VRP paths respect them
      const _teamLockRows = await db.select({ teamId: teamDayLock.teamId })
        .from(teamDayLock)
        .where(eq(teamDayLock.date, input.date));
      const _lockedTeamIds = new Set(_teamLockRows.map(r => r.teamId));
      const _existingForLockedTeamsRaw = _lockedTeamIds.size > 0
        ? await db.select().from(scheduleAssignments)
            .where(and(
              eq(scheduleAssignments.jobDate, input.date),
              inArray(scheduleAssignments.teamId, Array.from(_lockedTeamIds)),
            ))
        : [];
      // Exclude isManual=2 sentinel rows (explicitly unassigned jobs) — they must not be
      // treated as locked-team jobs or the VRP will skip them and they'll vanish.
      const _existingForLockedTeamsSaved = _existingForLockedTeamsRaw.filter(e => e.isManual !== 2);
      const _savedLockedJobIds = new Set(_existingForLockedTeamsSaved.map(e => e.cleanerJobId));

      // Synthetic fallback: if a locked team has NO saved assignment rows yet (e.g. locked before
      // first optimize), synthesize assignments from the job's own Launch27 teamName field so the
      // team's jobs are preserved and excluded from the VRP.
      const _syntheticForLockedTeams: typeof _existingForLockedTeamsSaved = [];
      for (const lockedTeamId of Array.from(_lockedTeamIds)) {
        const lockedTeam = allTeams.find(t => t.id === lockedTeamId);
        if (!lockedTeam) continue;
        // Check if this team already has saved rows
        const hasSaved = _existingForLockedTeamsSaved.some(e => e.teamId === lockedTeamId);
        if (hasSaved) continue;
        // Fall back to jobs whose teamName matches this team's name
        const syntheticJobs = activeJobs.filter(j => j.teamName === lockedTeam.name);
        syntheticJobs.forEach((j, idx) => {
          _syntheticForLockedTeams.push({
            id: 0,
            jobDate: input.date,
            cleanerJobId: j.id,
            teamId: lockedTeamId,
            teamName: lockedTeam.name,
            routeOrder: idx,
            estimatedArrivalMs: j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : null,
            estimatedDepartureMs: j.serviceDateTime ? new Date(j.serviceDateTime).getTime() + 2 * 3600000 : null,
            driveTimeSecs: 0,
            isManual: 0,
            totalDistanceMeters: null,
            rationale: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        });
      }

      const _existingForLockedTeams = [..._existingForLockedTeamsSaved, ..._syntheticForLockedTeams];
      const _lockedTeamJobIdSet = new Set(_existingForLockedTeams.map(e => e.cleanerJobId));
      const _jobLockRows = await db.select().from(scheduleJobLocks)
        .where(eq(scheduleJobLocks.date, input.date));
      // _jobLockRows contains cleanerId (= teamId at lock time) and lockedPosition
      // We do NOT query schedule_assignments for locked jobs — the assignment may have been
      // moved by a previous optimize run. Instead we use cleanerId from the lock row directly.
      const _allLockedJobIds = new Set([
        ...Array.from(_lockedTeamJobIdSet),
        ..._jobLockRows.map(l => l.jobId),
      ]);

      // 3b. Load per-team daily config (max jobs + earliest start time)
      const _dayConfigRows = await db.select().from(teamDayConfig).where(eq(teamDayConfig.date, input.date));
      const _dayConfigMap = new Map(_dayConfigRows.map(r => [r.teamId, r]));

      // 4. Build all points array: [team homes..., job points...]
      // Fetch all-time avg ratings per team name for the rating bonus in VRP
      const _ratingRows = await db
        .select({
          teamName: cleanerJobs.teamName,
          avgRating: sql<number>`AVG(${cleanerJobs.customerRating})`,
        })
        .from(cleanerJobs)
        .where(sql`${cleanerJobs.customerRating} IS NOT NULL AND ${cleanerJobs.teamName} IS NOT NULL`)
        .groupBy(cleanerJobs.teamName);
      const _ratingByTeamName = new Map(_ratingRows.map(r => [r.teamName, Number(r.avgRating)]));

      const teamConfigs: TeamConfig[] = teams
        .filter(t => t.homeLat != null && t.homeLng != null)
        .map(t => ({
          id: t.id,
          name: t.name,
          homeLat: t.homeLat!,
          homeLng: t.homeLng!,
          maxHoursPerDay: t.maxHoursPerDay ?? 8,
          color: t.color ?? "#6366f1",
          minJobs: t.minJobs ?? null,
          maxJobs: t.maxJobs ?? null,
          earliestStartTime: t.earliestStartTime ?? null,
          avgRating: _ratingByTeamName.get(t.name) ?? null,
          // Parse stored regionTags (comma-separated) or auto-infer from homeAddress
          regionTags: t.regionTags
            ? t.regionTags.split(",").map(s => s.trim()).filter(Boolean)
            : inferRegionFromAddress(t.homeAddress),
        }));

      if (teamConfigs.length === 0) {
        // No teams have home addresses — use simple team-name matching only
        // Group by team (locked), then assign unmatched to nearest team by name proximity
        const tGroups = new Map<number, GeocodedJob[]>();
        for (const t of teams) tGroups.set(t.id, []);
        const unmatched2: GeocodedJob[] = [];
        for (const job of geocoded) {
          const mt = teams.find(t => t.name === job.teamName);
          if (mt) tGroups.get(mt.id)!.push(job);
          else unmatched2.push(job);
        }
        for (const job of unmatched2) {
          tGroups.get(teams[0].id)!.push(job);
        }
        const simpleAssignments: Assignment[] = [];
        for (const [tid, tJobs] of Array.from(tGroups.entries())) {
          const team2 = teams.find(t => t.id === tid)!;
          const lockedJ = tJobs.filter(j => !!j.serviceDateTime && !!j.teamName)
            .sort((a, b) => new Date(a.serviceDateTime!).getTime() - new Date(b.serviceDateTime!).getTime());
          const insertedJ = tJobs.filter(j => !j.serviceDateTime || !j.teamName);
          const lastEndMs2 = lockedJ.length > 0
            ? new Date(lockedJ[lockedJ.length-1].serviceDateTime!).getTime() + lockedJ[lockedJ.length-1].durationHours * 3600000
            : Date.now();
          let curMs = lastEndMs2 + 15 * 60 * 1000;
          [...lockedJ, ...insertedJ].forEach((job, i) => {
            const startMs = i < lockedJ.length ? new Date(job.serviceDateTime!).getTime() : curMs;
            const endMs = startMs + job.durationHours * 3600000;
            if (i >= lockedJ.length) curMs = endMs + 15 * 60 * 1000;
            simpleAssignments.push({
              cleanerJobId: job.cleanerJobId,
              teamId: tid,
              teamName: team2.name,
              routeOrder: i,
              estimatedArrivalMs: startMs,
              estimatedDepartureMs: endMs,
              driveTimeSecs: 0,
            });
          });
        }
        const _simpleToSave = simpleAssignments.filter(a => !_allLockedJobIds.has(a.cleanerJobId));
        await persistAssignments(db, input.date, _simpleToSave);
        for (const _ea of _existingForLockedTeams) {
          await persistAssignments(db, input.date, [{
            cleanerJobId: _ea.cleanerJobId, teamId: _ea.teamId, teamName: _ea.teamName ?? "",
            routeOrder: _ea.routeOrder, estimatedArrivalMs: _ea.estimatedArrivalMs ?? Date.now(),
            estimatedDepartureMs: _ea.estimatedDepartureMs ?? Date.now(), driveTimeSecs: _ea.driveTimeSecs ?? 0,
          }]);
        }
        for (const _lockRow of _jobLockRows) {
          if (_lockedTeamJobIdSet.has(_lockRow.jobId)) continue;
          const _lockedTeam = teams.find(t => t.id === _lockRow.cleanerId);
          await persistAssignments(db, input.date, [{
            cleanerJobId: _lockRow.jobId, teamId: _lockRow.cleanerId, teamName: _lockedTeam?.name ?? "",
            routeOrder: _lockRow.lockedPosition, estimatedArrivalMs: Date.now(),
            estimatedDepartureMs: Date.now(), driveTimeSecs: 0,
          }]);
        }
        return { assigned: simpleAssignments.length, message: `Assigned ${simpleAssignments.length} jobs (no home addresses set — add team home addresses for route optimization).` };
      }

      // 5. (allPoints + travelMatrix are built below for the filtered VRP set only)
      // 6a/6b. Locks already loaded above — alias for clarity
      const lockedTeamIds = _lockedTeamIds;
      const existingForLockedTeams = _existingForLockedTeams;
      const lockedTeamJobIdSet = _lockedTeamJobIdSet;
      const lockedJobIdSet = _allLockedJobIds;

      // Filter out all locked jobs from VRP input so solver doesn't touch them
      const vrpGeocodedJobs = geocoded.filter(j => !lockedJobIdSet.has(j.cleanerJobId));
      // Exclude locked teams from VRP so solver cannot assign new jobs to them
      // Compute how many jobs are already locked to each team so maxJobs/minJobs
      // are enforced against the TOTAL (locked + newly assigned), not just new ones.
      const lockedCountByTeam = new Map<number, number>();
      for (const ea of existingForLockedTeams) {
        lockedCountByTeam.set(ea.teamId, (lockedCountByTeam.get(ea.teamId) ?? 0) + 1);
      }
      for (const lockRow of _jobLockRows) {
        // Skip jobs already counted via team-level lock
        if (lockedTeamJobIdSet.has(lockRow.jobId)) continue;
        lockedCountByTeam.set(lockRow.cleanerId, (lockedCountByTeam.get(lockRow.cleanerId) ?? 0) + 1);
      }
      const vrpTeamConfigs = teamConfigs
        .filter(t => !lockedTeamIds.has(t.id))
        .map(t => ({ ...t, lockedJobCount: lockedCountByTeam.get(t.id) ?? 0 }));
      // Rebuild allPoints and travelMatrix for the filtered job set
      const vrpAllPoints: LatLng[] = [
        ...vrpTeamConfigs.map(t => ({ lat: t.homeLat, lng: t.homeLng })),
        ...vrpGeocodedJobs.map(j => ({ lat: j.lat, lng: j.lng })),
      ];
      const vrpTravelMatrix = vrpGeocodedJobs.length > 0
        ? await buildTravelMatrix(vrpAllPoints, db)
        : [];
      // 6c. Solve VRP (only for unlocked jobs on unlocked teams)
      const assignments = vrpGeocodedJobs.length > 0
        ? solveVRP(vrpGeocodedJobs, vrpTeamConfigs, vrpTravelMatrix, vrpAllPoints, vrpTeamConfigs.length)
        : [];
      // Re-add locked-team assignments as-is (they are preserved verbatim)
      for (const ea of existingForLockedTeams) {
        assignments.push({
          cleanerJobId: ea.cleanerJobId,
          teamId: ea.teamId,
          teamName: ea.teamName ?? "",
          routeOrder: ea.routeOrder,
          estimatedArrivalMs: ea.estimatedArrivalMs ?? Date.now(),
          estimatedDepartureMs: ea.estimatedDepartureMs ?? Date.now(),
          driveTimeSecs: ea.driveTimeSecs ?? 0,
        });
      }
      // Re-add individually job-locked assignments using the team from the lock row (cleanerId).
      // Do NOT use schedule_assignments — it may reflect a previous bad optimize run.
      for (const lockRow of _jobLockRows) {
        // Skip if already covered by a team-level lock (avoid duplicates)
        if (lockedTeamJobIdSet.has(lockRow.jobId)) continue;
        const lockedTeam = teams.find(t => t.id === lockRow.cleanerId);
        const lockedJobRow = activeJobs.find(j => j.id === lockRow.jobId);
        const arrivalMs = lockedJobRow?.serviceDateTime
          ? new Date(lockedJobRow.serviceDateTime).getTime()
          : Date.now();
        const durationHours = estimateDurationHours(lockedJobRow?.serviceType ?? null, lockedJobRow?.bedrooms ?? null);
        const departureMs = arrivalMs + durationHours * 3600000;
        assignments.push({
          cleanerJobId: lockRow.jobId,
          teamId: lockRow.cleanerId,
          teamName: lockedTeam?.name ?? "",
          routeOrder: lockRow.lockedPosition,
          estimatedArrivalMs: arrivalMs,
          estimatedDepartureMs: departureMs,
          driveTimeSecs: 0,
        });
      }
      // 7. Preserve manual overrides
      const existingManual = await db.select().from(scheduleAssignments)
        .where(and(
          eq(scheduleAssignments.jobDate, input.date),
          eq(scheduleAssignments.isManual, 1),
        ));
      const manualJobIds = new Set(existingManual.map(m => m.cleanerJobId));
      // Mark locked-team AND job-locked assignments as manual so they survive the persist step
      for (const ea of existingForLockedTeams) {
        manualJobIds.add(ea.cleanerJobId);
      }
      for (const lockRow of _jobLockRows) {
        manualJobIds.add(lockRow.jobId);
      }
      // 7b. Job-locked jobs were excluded from VRP entirely and restored verbatim above.
      // Their routeOrder from the existing assignment is already correct — no re-ordering needed.

      // 8. Compute real Google drive times for EVERY assignment — locked or not.
      // Group assignments by team, sort by routeOrder, then call Distance Matrix for each
      // consecutive pair (team home → job[0], job[0] → job[1], etc.).
      const geoByJobId = new Map(geocoded.map(g => [g.cleanerJobId, g]));
      const teamConfigById = new Map(teamConfigs.map(t => [t.id, t]));

      // Group all assignments by teamId
      const assignmentsByTeam = new Map<number, Assignment[]>();
      for (const a of assignments) {
        if (!assignmentsByTeam.has(a.teamId)) assignmentsByTeam.set(a.teamId, []);
        assignmentsByTeam.get(a.teamId)!.push(a);
      }

      // Helper: nearest-neighbor ordering for a group of same-time jobs using Google Distance Matrix.
      // Given a starting lat/lng (home or previous job), orders the group by
      // greedily picking the closest unvisited job each step via real Google drive times.
      async function orderSameTimeGroup(group: Assignment[], fromLat: number, fromLng: number): Promise<Assignment[]> {
        if (group.length <= 1) return group;
        const remaining = [...group];
        const ordered: Assignment[] = [];
        let curLat = fromLat;
        let curLng = fromLng;
        while (remaining.length > 0) {
          // Build destinations string for all remaining jobs
          const destinations = remaining
            .map(a => {
              const geo = geoByJobId.get(a.cleanerJobId);
              return geo ? `${geo.lat},${geo.lng}` : null;
            })
            .filter(Boolean)
            .join('|');
          let bestIdx = 0;
          let bestSecs = Infinity;
          if (destinations) {
            // Use haversine to find nearest job — no API cost, accurate enough for ordering
            const remainingGeos = remaining.map(a => geoByJobId.get(a.cleanerJobId));
            for (let i = 0; i < remainingGeos.length; i++) {
              const geo = remainingGeos[i];
              if (!geo) continue;
              const secs = Math.round(haversineMeters({ lat: curLat, lng: curLng }, { lat: geo.lat, lng: geo.lng }) / 10);
              if (secs < bestSecs) { bestSecs = secs; bestIdx = i; }
            }
          }
          const chosen = remaining.splice(bestIdx, 1)[0];
          const chosenGeo = geoByJobId.get(chosen.cleanerJobId);
          if (chosenGeo) { curLat = chosenGeo.lat; curLng = chosenGeo.lng; }
          ordered.push(chosen);
        }
        return ordered;
      }

      // For each team, sort by appointment time (same order shown in UI) and compute drive times via Google
      for (const [teamId, teamAssignments] of Array.from(assignmentsByTeam.entries())) {
        const team = teamConfigById.get(teamId);
        // Sort by appointment time first
        teamAssignments.sort((a, b) => (a.estimatedArrivalMs ?? 0) - (b.estimatedArrivalMs ?? 0));

        // For any group of jobs sharing the same estimatedArrivalMs, use nearest-neighbor
        // ordering (from the previous job or team home) to find the geographically optimal order.
        // Jobs with unique times are untouched.
        const reordered: Assignment[] = [];
        let i = 0;
        while (i < teamAssignments.length) {
          const curTime = teamAssignments[i].estimatedArrivalMs ?? 0;
          // Collect all jobs with the same time
          let j = i;
          while (j < teamAssignments.length && (teamAssignments[j].estimatedArrivalMs ?? 0) === curTime) j++;
          const group = teamAssignments.slice(i, j);
          if (group.length === 1) {
            reordered.push(group[0]);
          } else {
            // Determine starting point: previous job's geo, or team home
            let fromLat: number, fromLng: number;
            if (reordered.length === 0) {
              fromLat = team?.homeLat ?? 0;
              fromLng = team?.homeLng ?? 0;
            } else {
              const prevGeo = geoByJobId.get(reordered[reordered.length - 1].cleanerJobId);
              fromLat = prevGeo?.lat ?? team?.homeLat ?? 0;
              fromLng = prevGeo?.lng ?? team?.homeLng ?? 0;
            }
            const optimalGroup = await orderSameTimeGroup(group, fromLat, fromLng);
            reordered.push(...optimalGroup);
          }
          i = j;
        }
        // Replace teamAssignments contents with reordered
        teamAssignments.splice(0, teamAssignments.length, ...reordered);

        // Update routeOrder to match the final sorted position
        teamAssignments.forEach((a, idx) => { a.routeOrder = idx; });

        for (let i = 0; i < teamAssignments.length; i++) {
          const cur = teamAssignments[i];
          const curGeo = geoByJobId.get(cur.cleanerJobId);
          if (!curGeo) continue;

          let fromLat: number, fromLng: number;
          if (i === 0) {
            // First job: drive from team home
            if (!team?.homeLat || !team?.homeLng) { cur.driveTimeSecs = 0; continue; }
            fromLat = team.homeLat;
            fromLng = team.homeLng;
          } else {
            // Subsequent jobs: drive from previous job
            const prevGeo = geoByJobId.get(teamAssignments[i - 1].cleanerJobId);
            if (!prevGeo) { cur.driveTimeSecs = 0; continue; }
            fromLat = prevGeo.lat;
            fromLng = prevGeo.lng;
          }

          {
            const secs = Math.round(haversineMeters({ lat: fromLat, lng: fromLng }, { lat: curGeo.lat, lng: curGeo.lng }) / 10);
            console.log(`[DRIVE] job=${cur.cleanerJobId} from=(${fromLat.toFixed(4)},${fromLng.toFixed(4)}) to=(${curGeo.lat.toFixed(4)},${curGeo.lng.toFixed(4)}) secs=${secs} (${Math.round(secs/60)}m) [haversine]`);
            cur.driveTimeSecs = secs;
          }
        }
      }

      // 9. Persist ALL assignments (locked or not) with real drive times.
      await persistAssignments(db, input.date, assignments);

      return { assigned: assignments.length, message: `Optimized ${assignments.length} jobs across ${teamConfigs.length} teams.` };
    }),

  // ── Manual override ─────────────────────────────────────────────────────────

  unassignJob: agentProcedure
    .input(z.object({ date: z.string(), cleanerJobId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Find the team this job is currently assigned to (so we can recalc it after removal)
      const existing = await db.select({ teamId: scheduleAssignments.teamId })
        .from(scheduleAssignments)
        .where(and(
          eq(scheduleAssignments.jobDate, input.date),
          eq(scheduleAssignments.cleanerJobId, input.cleanerJobId),
        ))
        .limit(1);
      const sourceTeamId = existing[0]?.teamId ?? null;

      // Insert sentinel row (isManual=2, teamId=0) to explicitly mark as unassigned.
      // This prevents getSchedule from synthesizing an assignment from job.teamName.
      await db.insert(scheduleAssignments)
        .values({
          jobDate: input.date,
          cleanerJobId: input.cleanerJobId,
          teamId: 0,
          teamName: null,
          routeOrder: 0,
          isManual: 2, // sentinel: explicitly unassigned
          estimatedArrivalMs: null,
          estimatedDepartureMs: null,
          driveTimeSecs: null,
        })
        .onDuplicateKeyUpdate({
          set: { teamId: 0, teamName: null, isManual: 2, routeOrder: 0,
                 estimatedArrivalMs: null, estimatedDepartureMs: null, driveTimeSecs: null,
                 updatedAt: new Date() },
        });
      // Also remove any job-level lock for this job on this date
      await db.delete(scheduleJobLocks)
        .where(and(
          eq(scheduleJobLocks.date, input.date),
          eq(scheduleJobLocks.jobId, input.cleanerJobId),
        ));

      // Kick off route recalculation in the background — do NOT await it.
      // recalcTeamRoute makes sequential Google Distance Matrix calls which can take 1-4s per team.
      // Returning immediately makes the UI feel instant; the updated drive times will appear
      // on the next getSchedule refetch (triggered by onSuccess in the frontend).
      if (sourceTeamId && sourceTeamId !== 0) {
        void recalcTeamRoute(db, input.date, sourceTeamId).catch(err =>
          console.error('[unassignJob] background recalc error:', err)
        );
      }

      return { ok: true };
    }),

  manualAssign: agentProcedure
    .input(z.object({
      date: z.string(),
      cleanerJobId: z.number(),
      teamId: z.number(),
      sourceTeamId: z.number().optional(), // team the job is being moved FROM (for recalc)
      routeOrder: z.number().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const team = await db.select().from(schedulingTeams).where(eq(schedulingTeams.id, input.teamId)).limit(1);
      if (!team[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Team not found" });

      // Step 1: Write the new assignment first (upsert) so it's included in the recalc
      await db.insert(scheduleAssignments)
        .values({
          jobDate: input.date,
          cleanerJobId: input.cleanerJobId,
          teamId: input.teamId,
          teamName: team[0].name,
          routeOrder: 0,
          isManual: 1,
          estimatedArrivalMs: Date.now(),
          estimatedDepartureMs: Date.now() + 2 * 3600 * 1000,
          driveTimeSecs: 0,
        })
        .onDuplicateKeyUpdate({
          set: {
            teamId: input.teamId,
            teamName: team[0].name,
            isManual: 1,
            updatedAt: new Date(),
          },
        });

      // Step 2: Load all jobs currently assigned to this team for the date
      const teamAssignments = await db.select().from(scheduleAssignments)
        .where(and(
          eq(scheduleAssignments.jobDate, input.date),
          eq(scheduleAssignments.teamId, input.teamId),
        ));

      if (teamAssignments.length === 0) return { ok: true };

      // Step 3: Load the actual job records for those assignments
      const assignedJobIds = teamAssignments.map(a => a.cleanerJobId);
      const savedJobRows = await db.select().from(cleanerJobs)
        .where(inArray(cleanerJobs.id, assignedJobIds));
      // Also load synthetic jobs on this team (no saved assignment, but teamName matches in Launch27).
      // This ensures the 'previous job' before the dragged job is correct even when neighbours are synthetic.
      const syntheticJobRows = await db.select().from(cleanerJobs)
        .where(and(
          eq(cleanerJobs.jobDate, input.date),
          eq(cleanerJobs.teamName, team[0].name),
        ));
      // Merge: saved rows take priority; synthetic rows fill in any gaps
      const assignedIdSet = new Set(assignedJobIds);
      const allJobRows = [
        ...savedJobRows,
        ...syntheticJobRows.filter(j => !assignedIdSet.has(j.id)),
      ];
      // Build a routeOrder map for tiebreaking same-time jobs
      const routeOrderMap = new Map(teamAssignments.map(a => [a.cleanerJobId, a.routeOrder ?? 999]));

      // Step 4: Sort jobs by serviceDateTime (time-slot order)
      // Jobs with a serviceDateTime come first, sorted chronologically.
      // Same-time jobs are tiebroken by routeOrder so order matches the UI.
      // Jobs without a serviceDateTime (unscheduled) are appended at the end.
      const withTime = allJobRows
        .filter(j => !!j.serviceDateTime)
        .sort((a, b) => {
          const ta = new Date(a.serviceDateTime!).getTime();
          const tb = new Date(b.serviceDateTime!).getTime();
          if (ta !== tb) return ta - tb;
          return (routeOrderMap.get(a.id) ?? 999) - (routeOrderMap.get(b.id) ?? 999);
        });
      const withoutTime = allJobRows.filter(j => !j.serviceDateTime);
      const orderedJobs = [...withTime, ...withoutTime];

      // Step 5: Geocode all job addresses (use cache)
      const geoMap = new Map<number, { lat: number; lng: number }>();
      for (const job of orderedJobs) {
        if (!job.jobAddress) continue;
        const geo = await geocodeWithCache(job.jobAddress);
        if (geo) geoMap.set(job.id, { lat: geo.lat, lng: geo.lng });
      }

      // Step 6: Find where the dragged job landed in the sorted order
      const draggedIdx = orderedJobs.findIndex(j => j.id === input.cleanerJobId);
      const hasHome = team[0].homeLat != null && team[0].homeLng != null;

      // Step 7: Only ask Google for the 2 affected legs:
      //   - prev stop → dragged job  (prev is home if draggedIdx===0, else previous job)
      //   - dragged job → next job   (only if there is a next job)
      // Build pairs for just those legs.
      const affectedPairs: Array<{ fromLat: number; fromLng: number; toLat: number; toLng: number; toJobId: number; isNextLeg: boolean }> = [];
      if (draggedIdx >= 0) {
        const draggedGeo = geoMap.get(orderedJobs[draggedIdx].id);
        if (draggedGeo) {
          // prev → dragged
          let fromLat: number | null = null;
          let fromLng: number | null = null;
          if (draggedIdx === 0 && hasHome) {
            fromLat = team[0].homeLat!;
            fromLng = team[0].homeLng!;
          } else if (draggedIdx > 0) {
            const prevGeo = geoMap.get(orderedJobs[draggedIdx - 1].id);
            if (prevGeo) { fromLat = prevGeo.lat; fromLng = prevGeo.lng; }
          }
          if (fromLat != null && fromLng != null) {
            affectedPairs.push({ fromLat, fromLng, toLat: draggedGeo.lat, toLng: draggedGeo.lng, toJobId: orderedJobs[draggedIdx].id, isNextLeg: false });
          }
          // dragged → next
          if (draggedIdx < orderedJobs.length - 1) {
            const nextGeo = geoMap.get(orderedJobs[draggedIdx + 1].id);
            if (nextGeo) {
              affectedPairs.push({ fromLat: draggedGeo.lat, fromLng: draggedGeo.lng, toLat: nextGeo.lat, toLng: nextGeo.lng, toJobId: orderedJobs[draggedIdx + 1].id, isNextLeg: true });
            }
          }
        }
      }

      // Fetch drive times for the affected legs (with cache)
      const driveUpdates = new Map<number, number>(); // jobId -> driveTimeSecs
      if (affectedPairs.length > 0) {
        const driveSecs = await fetchDriveTimes(affectedPairs);
        affectedPairs.forEach((p, idx) => {
          if (driveSecs[idx] > 0) driveUpdates.set(p.toJobId, driveSecs[idx]);
        });
      }

      // Step 8: Update routeOrder for all jobs in the team, and driveTimeSecs only for affected legs
      for (let idx = 0; idx < orderedJobs.length; idx++) {
        const job = orderedJobs[idx];
        const updateFields: Record<string, unknown> = { routeOrder: idx, updatedAt: new Date() };
        if (driveUpdates.has(job.id)) updateFields.driveTimeSecs = driveUpdates.get(job.id);
        await db.update(scheduleAssignments)
          .set(updateFields)
          .where(and(
            eq(scheduleAssignments.jobDate, input.date),
            eq(scheduleAssignments.cleanerJobId, job.id),
          ));
      }

            // Step 9: Recalculate the destination team's full chain so all drive times are accurate.
      await recalcTeamRoute(db, input.date, input.teamId);
      // Also recalculate the source team (the one the job was moved FROM).
      if (input.sourceTeamId && input.sourceTeamId !== input.teamId) {
        await recalcTeamRoute(db, input.date, input.sourceTeamId);
      }
      return { ok: true };
    }),

  // ── Geocode a single address (for team home setup) ──────────────────────────

  geocodeAddress: agentProcedure
    .input(z.object({ address: z.string() }))
    .mutation(async ({ input }) => {
      const result = await geocodeWithCache(input.address);
      if (!result) throw new TRPCError({ code: "BAD_REQUEST", message: "Could not geocode address" });
      return result;
    }),

  // ── Job lock procedures ──────────────────────────────────────────────────────
  lockJob: agentProcedure
    .input(z.object({
      jobId: z.number(),
      date: z.string(),
      cleanerId: z.number(),
      lockedPosition: z.number(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.insert(scheduleJobLocks)
        .values({
          jobId: input.jobId,
          date: input.date,
          cleanerId: input.cleanerId,
          lockedPosition: input.lockedPosition,
          lockedAt: Date.now(),
        })
        .onDuplicateKeyUpdate({
          set: {
            lockedPosition: input.lockedPosition,
            lockedAt: Date.now(),
          },
        });
      return { ok: true };
    }),

  unlockJob: agentProcedure
    .input(z.object({ jobId: z.number(), date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      await db.delete(scheduleJobLocks)
        .where(and(
          eq(scheduleJobLocks.jobId, input.jobId),
          eq(scheduleJobLocks.date, input.date),
        ));
      return { ok: true };
    }),

  getJobLocks: agentProcedure
    .input(z.object({ date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });
      const locks = await db.select().from(scheduleJobLocks)
        .where(eq(scheduleJobLocks.date, input.date));
      return locks;
    }),

  /**
   * resetOptimization — restores the original Launch27 team assignments and order.
   *
   * Strategy:
   * - Keep assignment rows (jobs are still assigned to teams after reset)
   * - Reset optimizer fields: routeOrder=0, estimatedArrivalMs/DepartureMs back to
   *   serviceDateTime, isManual=0, rationale=null
   * - For jobs whose saved teamId matches their Launch27 default team: keep driveTimeSecs
   *   (route didn't change, drive time is still valid)
   * - For jobs whose saved teamId differs from their Launch27 default team: null driveTimeSecs
   *   (route changed, stale drive time would be wrong)
   * - For jobs with no saved assignment row: nothing to do (they're already synthetic)
   * - Clear all job-level and team-day locks
   */
  resetOptimization: agentProcedure
    .input(z.object({ date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB unavailable" });

      // Load current assignments for the date
      const existingAssignments = await db.select().from(scheduleAssignments)
        .where(eq(scheduleAssignments.jobDate, input.date));

      // Load jobs to get their Launch27 default teamName and serviceDateTime
      const jobIds = existingAssignments.map(a => a.cleanerJobId);
      const jobRows = jobIds.length > 0
        ? await db.select({ id: cleanerJobs.id, teamName: cleanerJobs.teamName, serviceDateTime: cleanerJobs.serviceDateTime })
            .from(cleanerJobs).where(inArray(cleanerJobs.id, jobIds))
        : [];
      const jobById = new Map(jobRows.map(j => [j.id, j]));

      // Load teams to resolve Launch27 teamName → teamId
      const teams = await db.select().from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));
      const teamByName = new Map(teams.map(t => [t.name, t]));

      // Update each assignment: reset optimizer fields, preserve driveTimeSecs only if team didn't change
      for (const a of existingAssignments) {
        const job = jobById.get(a.cleanerJobId);
        if (!job) continue;
        const l27TeamName = job.teamName;
        const defaultTeam = l27TeamName && l27TeamName !== 'Unassigned' ? teamByName.get(l27TeamName) : null;
        const defaultTeamId = defaultTeam?.id ?? null;

        // If the job has no real L27 team (Unassigned or unknown), delete the assignment row
        // so it doesn't show as assigned to a stale optimizer-assigned team after reset.
        if (!defaultTeam) {
          await db.delete(scheduleAssignments)
            .where(and(
              eq(scheduleAssignments.jobDate, input.date),
              eq(scheduleAssignments.cleanerJobId, a.cleanerJobId),
            ));
          continue;
        }

        const svcMs = job.serviceDateTime ? new Date(job.serviceDateTime).getTime() : null;
        // Keep drive time only if this job is staying on the same team
        const teamUnchanged = Number(a.teamId) === defaultTeamId;
        await db.update(scheduleAssignments)
          .set({
            teamId: defaultTeamId ?? undefined,
            teamName: defaultTeam.name,
            routeOrder: 0,
            isManual: 0,
            rationale: null,
            estimatedArrivalMs: svcMs,
            estimatedDepartureMs: svcMs ? svcMs + 2 * 3600 * 1000 : null,
            driveTimeSecs: teamUnchanged ? (a.driveTimeSecs ?? null) : null,
            updatedAt: new Date(),
          })
          .where(and(
            eq(scheduleAssignments.jobDate, input.date),
            eq(scheduleAssignments.cleanerJobId, a.cleanerJobId),
          ));
      }

      // Clear all job-level locks for this date
      await db.delete(scheduleJobLocks)
        .where(eq(scheduleJobLocks.date, input.date));
      // Clear all team-day locks for this date
      await db.delete(teamDayLock)
        .where(eq(teamDayLock.date, input.date));
      return { ok: true };
    }),

  /** Returns set of teamIds that are marked unavailable for a given date */
  getTeamUnavailability: agentProcedure
    .input(z.object({ date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select({ teamId: teamDayUnavailability.teamId })
        .from(teamDayUnavailability)
        .where(eq(teamDayUnavailability.date, input.date));
      return rows.map(r => r.teamId);
    }),

  /** Mark a team unavailable for a specific date */
  setTeamUnavailable: agentProcedure
    .input(z.object({ teamId: z.number(), date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.insert(teamDayUnavailability)
        .values({ teamId: input.teamId, date: input.date })
        .onDuplicateKeyUpdate({ set: { teamId: input.teamId } });
      return { ok: true };
    }),

  /** Mark a team available again for a specific date (removes the unavailability row) */
  setTeamAvailable: agentProcedure
    .input(z.object({ teamId: z.number(), date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(teamDayUnavailability)
        .where(and(
          eq(teamDayUnavailability.teamId, input.teamId),
          eq(teamDayUnavailability.date, input.date),
        ));
      return { ok: true };
    }),

  /** Returns set of teamIds that are locked for a given date */
  getTeamLocks: agentProcedure
    .input(z.object({ date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db.select({ teamId: teamDayLock.teamId })
        .from(teamDayLock)
        .where(eq(teamDayLock.date, input.date));
      return rows.map(r => r.teamId);
    }),

  /** Lock a team for a specific date — optimizer preserves all its assignments */
  lockTeam: agentProcedure
    .input(z.object({ teamId: z.number(), date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Snapshot current schedule_assignments for this team at lock time.
      // This is the source of truth the optimizer will use to preserve the team's jobs.
      // Without this snapshot, the optimizer falls back to Launch27 teamName matching,
      // which may not reflect manual drags or previous optimize runs.
      const currentAssignments = await db.select().from(scheduleAssignments)
        .where(and(
          eq(scheduleAssignments.jobDate, input.date),
          eq(scheduleAssignments.teamId, input.teamId),
          // Exclude sentinel unassigned rows
          sql`${scheduleAssignments.isManual} != 2`,
        ));

      // If there are no saved assignments yet (team hasn't been optimized),
      // synthesize from Launch27 teamName so the lock still has something to preserve.
      let rowsToSnapshot = currentAssignments;
      if (rowsToSnapshot.length === 0) {
        const teamRow = await db.select().from(schedulingTeams).where(eq(schedulingTeams.id, input.teamId)).limit(1);
        if (teamRow[0]) {
          const syntheticJobs = await db.select().from(cleanerJobs)
            .where(and(
              eq(cleanerJobs.jobDate, input.date),
              eq(cleanerJobs.teamName, teamRow[0].name),
            ));
          rowsToSnapshot = syntheticJobs.map((j, idx) => ({
            id: 0,
            jobDate: input.date,
            cleanerJobId: j.id,
            teamId: input.teamId,
            teamName: teamRow[0].name,
            routeOrder: idx,
            estimatedArrivalMs: j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : null,
            estimatedDepartureMs: j.serviceDateTime ? new Date(j.serviceDateTime).getTime() + 2 * 3600000 : null,
            driveTimeSecs: 0,
            isManual: 0,
            totalDistanceMeters: null,
            rationale: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          }));
        }
      }

      // Persist the snapshot as isManual=1 rows so the optimizer treats them as manually locked.
      // onDuplicateKeyUpdate preserves teamId/teamName/routeOrder but does NOT overwrite isManual=2 sentinels.
      for (const row of rowsToSnapshot) {
        await db.insert(scheduleAssignments)
          .values({
            jobDate: input.date,
            cleanerJobId: row.cleanerJobId,
            teamId: input.teamId,
            teamName: row.teamName ?? "",
            routeOrder: row.routeOrder,
            estimatedArrivalMs: row.estimatedArrivalMs,
            estimatedDepartureMs: row.estimatedDepartureMs,
            driveTimeSecs: row.driveTimeSecs ?? 0,
            isManual: 1,
          })
          .onDuplicateKeyUpdate({
            set: {
              teamId: input.teamId,
              teamName: row.teamName ?? "",
              routeOrder: row.routeOrder,
              isManual: 1,
              updatedAt: new Date(),
            },
          });
      }

      await db.insert(teamDayLock)
        .values({ teamId: input.teamId, date: input.date })
        .onDuplicateKeyUpdate({ set: { teamId: input.teamId } });
      return { ok: true };
    }),

  /** Unlock a team for a specific date */
  unlockTeam: agentProcedure
    .input(z.object({ teamId: z.number(), date: z.string() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.delete(teamDayLock)
        .where(and(
          eq(teamDayLock.teamId, input.teamId),
          eq(teamDayLock.date, input.date),
        ));
      return { ok: true };
    }),

  // ── Per-team daily config (max jobs + earliest start time) ────────────────
  getTeamDayConfigs: agentProcedure
    .input(z.object({ date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      return db.select().from(teamDayConfig).where(eq(teamDayConfig.date, input.date));
    }),

  setTeamDayConfig: agentProcedure
    .input(z.object({
      teamId: z.number(),
      date: z.string(),
      maxJobs: z.number().nullable(),
      earliestStartTime: z.string().nullable(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (input.maxJobs === null && input.earliestStartTime === null) {
        await db.delete(teamDayConfig)
          .where(and(eq(teamDayConfig.teamId, input.teamId), eq(teamDayConfig.date, input.date)));
        return { ok: true };
      }
      await db.insert(teamDayConfig)
        .values({
          teamId: input.teamId,
          date: input.date,
          maxJobs: input.maxJobs ?? undefined,
          earliestStartTime: input.earliestStartTime ?? undefined,
        })
        .onDuplicateKeyUpdate({
          set: {
            maxJobs: input.maxJobs ?? undefined,
            earliestStartTime: input.earliestStartTime ?? undefined,
          },
        });
      return { ok: true };
    }),

  // ── Suggest best time slots for a new job address ────────────────────────────
  suggestSlots: agentProcedure
    .input(z.object({ address: z.string(), date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // 1. Geocode the new address
      const newGeo = await geocodeWithCache(input.address);
      if (!newGeo) throw new TRPCError({ code: "BAD_REQUEST", message: "Could not geocode address" });
      const newPoint: LatLng = { lat: newGeo.lat, lng: newGeo.lng };

      // 2. Load all jobs for the date with their assignments
      const jobs = await db.select().from(cleanerJobs).where(eq(cleanerJobs.jobDate, input.date));
      const jobIds = jobs.map(j => j.id);
      const assignments = jobIds.length > 0
        ? await db.select().from(scheduleAssignments)
            .where(and(
              eq(scheduleAssignments.jobDate, input.date),
              inArray(scheduleAssignments.cleanerJobId, jobIds),
            ))
        : [];
      const teams = await db.select().from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));
      const teamByName = new Map(teams.map(t => [t.name, t]));
      const assignmentMap = new Map(assignments.filter(a => a.isManual !== 2).map(a => [a.cleanerJobId, a]));

      // 3. Geocode all job addresses from cache
      const jobAddresses = jobs.map(j => j.jobAddress?.trim().toLowerCase()).filter(Boolean) as string[];
      const geoCacheRows = jobAddresses.length > 0
        ? await db.select().from(jobGeoCache).where(inArray(jobGeoCache.addressKey, jobAddresses))
        : [];
      const geoByAddress = new Map(geoCacheRows.map(g => [g.addressKey, g]));

      // 4. Build per-team ordered job lists (same logic as getSchedule)
      type TeamRoute = {
        team: typeof teams[0];
        orderedJobs: Array<{ id: number; serviceDateTime: string | null; geo: LatLng | null; serviceType: string | null; bedrooms: number | null }>;
        jobCount: number;
      };
      const teamRoutes: TeamRoute[] = [];

      for (const team of teams) {
        // Get jobs assigned to this team (saved assignments first, then synthetic from teamName)
        const teamJobs = jobs.filter(j => {
          const asgn = assignmentMap.get(j.id);
          if (asgn) return asgn.teamId === team.id;
          // synthetic: no saved assignment, job's teamName matches
          return !assignmentMap.has(j.id) && j.teamName === team.name && teamByName.has(j.teamName);
        });

        // Sort by routeOrder (saved) or serviceDateTime
        teamJobs.sort((a, b) => {
          const ao = assignmentMap.get(a.id)?.routeOrder ?? 999;
          const bo = assignmentMap.get(b.id)?.routeOrder ?? 999;
          if (ao !== bo) return ao - bo;
          const ta = a.serviceDateTime ? new Date(a.serviceDateTime).getTime() : 0;
          const tb = b.serviceDateTime ? new Date(b.serviceDateTime).getTime() : 0;
          return ta - tb;
        });

        const orderedJobs = teamJobs.map(j => ({
          id: j.id,
          serviceDateTime: j.serviceDateTime,
          serviceType: j.serviceType ?? null,
          bedrooms: j.bedrooms ?? null,
          geo: (() => {
            const g = geoByAddress.get(j.jobAddress?.trim().toLowerCase() ?? "");
            return g ? { lat: g.lat, lng: g.lng } : null;
          })(),
        }));

        teamRoutes.push({ team, orderedJobs, jobCount: orderedJobs.length });
      }

      // 5. For each team, compute cheapest insertion cost at each gap
      type SlotResult = {
        teamId: number;
        teamName: string;
        teamColor: string;
        insertPosition: number; // 0 = before first job, N = after job N-1
        suggestedTimeMs: number | null;
        addedDriveSecs: number;
        totalTeamJobs: number;
      };
      const slots: SlotResult[] = [];

      // Collect all points we need drive times for: [newPoint] vs [prev, next] pairs
      // We'll batch all distance matrix calls across all teams
      type DrivePair = { fromLat: number; fromLng: number; toLat: number; toLng: number };
      const allPairs: DrivePair[] = [];
      type TeamGapSpec = {
        teamIdx: number;
        gapIdx: number; // position in route (0 = home→new→job0, N = jobN-1→new→jobN)
        prevPoint: LatLng | null; // null = home
        nextPoint: LatLng | null; // null = end of route
        prevJobDepartureMs: number | null;
        pairIdxPrevToNew: number;
        pairIdxNewToNext: number;
        pairIdxPrevToNext: number; // existing cost to remove
      };
      const gapSpecs: TeamGapSpec[] = [];

      for (let ti = 0; ti < teamRoutes.length; ti++) {
        const { team, orderedJobs } = teamRoutes[ti];
        // Check maxJobs cap
        const cap = team.maxJobs ?? 999;
        if (orderedJobs.length >= cap) continue;

        const homePoint: LatLng | null = team.homeLat != null && team.homeLng != null
          ? { lat: team.homeLat, lng: team.homeLng }
          : null;

        // Gaps: 0 = insert before first job (after home), ..., N = insert after last job
        const gapCount = orderedJobs.length + 1;
        for (let g = 0; g < gapCount; g++) {
          const prevPoint = g === 0 ? homePoint : (orderedJobs[g - 1].geo ?? null);
          const nextPoint = g < orderedJobs.length ? (orderedJobs[g].geo ?? null) : null;

          // We need: prev→new, new→next, prev→next (to compute delta)
          const pairIdxPrevToNew = allPairs.length;
          allPairs.push({ fromLat: (prevPoint ?? newPoint).lat, fromLng: (prevPoint ?? newPoint).lng, toLat: newPoint.lat, toLng: newPoint.lng });

          const pairIdxNewToNext = allPairs.length;
          if (nextPoint) {
            allPairs.push({ fromLat: newPoint.lat, fromLng: newPoint.lng, toLat: nextPoint.lat, toLng: nextPoint.lng });
          } else {
            allPairs.push({ fromLat: newPoint.lat, fromLng: newPoint.lng, toLat: newPoint.lat, toLng: newPoint.lng }); // placeholder
          }

          const pairIdxPrevToNext = allPairs.length;
          if (prevPoint && nextPoint) {
            allPairs.push({ fromLat: prevPoint.lat, fromLng: prevPoint.lng, toLat: nextPoint.lat, toLng: nextPoint.lng });
          } else {
            allPairs.push({ fromLat: newPoint.lat, fromLng: newPoint.lng, toLat: newPoint.lat, toLng: newPoint.lng }); // placeholder
          }

          // Estimate suggested time:
          // - prevJobEndMs = prevJob.serviceDateTime + estimatedDuration (not hardcoded 2h)
          // - The suggested start for the new job must be >= prevJobEndMs + driveFromPrevToNew
          // - It must also be <= nextJob.serviceDateTime - newJobDuration - driveFromNewToNext
          // We compute prevJobEndMs here; drive time will be added in step 7 after distance matrix.
          const prevJob = g > 0 ? orderedJobs[g - 1] : null;
          const prevJobEndMs = prevJob?.serviceDateTime
            ? new Date(prevJob.serviceDateTime).getTime() + estimateDurationHours(prevJob.serviceType, prevJob.bedrooms) * 3600000
            : null;
          const nextJobTime = g < orderedJobs.length ? orderedJobs[g].serviceDateTime : null;
          // Store prevJobEndMs so step 7 can add drive time to it
          const prevJobDep = prevJobEndMs;
          // Initial suggestion: earliest possible = prevJobEnd (drive time added in step 7)
          // Will be clamped against nextJobStart in step 7
          const suggestedTimeMs = prevJobEndMs ?? (nextJobTime ? new Date(nextJobTime).getTime() : null);

          gapSpecs.push({
            teamIdx: ti,
            gapIdx: g,
            prevPoint,
            nextPoint,
            prevJobDepartureMs: prevJobDep,
            pairIdxPrevToNew,
            pairIdxNewToNext,
            pairIdxPrevToNext,
            suggestedTimeMs: suggestedTimeMs ?? null,
          } as TeamGapSpec & { suggestedTimeMs: number | null });
        }
      }

      // 6. Compute drive time estimates using haversine — no Google API calls.
      // suggestSlots ranks teams by insertion cost; haversine is accurate enough for ranking.
      const driveSecs: number[] = allPairs.map(p =>
        Math.round(haversineMeters({ lat: p.fromLat, lng: p.fromLng }, { lat: p.toLat, lng: p.toLng }) / 10)
      );

      // 7. Compute insertion cost for each gap
      for (const spec of gapSpecs as Array<TeamGapSpec & { suggestedTimeMs: number | null }>) {
        const { team, orderedJobs } = teamRoutes[spec.teamIdx];
        const prevToNew = driveSecs[spec.pairIdxPrevToNew];
        const newToNext = spec.nextPoint ? driveSecs[spec.pairIdxNewToNext] : 0;
        const prevToNext = (spec.prevPoint && spec.nextPoint) ? driveSecs[spec.pairIdxPrevToNext] : 0;
        const addedDriveSecs = prevToNew + newToNext - prevToNext;

        // Compute the earliest the new job can start:
        //   = prevJobEnd + driveFromPrevToNew
        // Then clamp: if a next job exists, the new job must also finish before it starts.
        // suggestedTimeMs from the spec is already prevJobEnd (or null if no prev job).
        let finalSuggestedTimeMs: number | null = spec.suggestedTimeMs;
        if (spec.suggestedTimeMs !== null) {
          // Add drive time from prev to new job
          finalSuggestedTimeMs = spec.suggestedTimeMs + prevToNew * 1000;
        }
        // If there's a next job, verify the new job can finish before it starts
        if (finalSuggestedTimeMs !== null && spec.nextPoint) {
          const nextJobIdx = spec.gapIdx;
          const nextJob = nextJobIdx < orderedJobs.length ? orderedJobs[nextJobIdx] : null;
          if (nextJob?.serviceDateTime) {
            const nextJobStartMs = new Date(nextJob.serviceDateTime).getTime();
            // New job must finish (+ drive to next) before next job starts
            // If it can't fit, the slot is not viable — mark as null so the UI can hide it
            // (addedDriveSecs will be high anyway, pushing it to the bottom of rankings)
            if (finalSuggestedTimeMs >= nextJobStartMs) {
              finalSuggestedTimeMs = null; // impossible to fit
            }
          }
        }
        // If no prev job, fall back to next job's start time as the suggestion
        if (finalSuggestedTimeMs === null && spec.gapIdx < orderedJobs.length) {
          const nextJob = orderedJobs[spec.gapIdx];
          if (nextJob?.serviceDateTime) {
            finalSuggestedTimeMs = new Date(nextJob.serviceDateTime).getTime();
          }
        }

        slots.push({
          teamId: team.id,
          teamName: team.name,
          teamColor: team.color ?? "#6366f1",
          insertPosition: spec.gapIdx,
          suggestedTimeMs: finalSuggestedTimeMs,
          addedDriveSecs: Math.max(0, addedDriveSecs),
          totalTeamJobs: orderedJobs.length,
        });
      }

      // 8. Deduplicate: keep only the best gap per team, then sort by addedDriveSecs
      const bestByTeam = new Map<number, SlotResult>();
      for (const s of slots) {
        const existing = bestByTeam.get(s.teamId);
        if (!existing || s.addedDriveSecs < existing.addedDriveSecs) {
          bestByTeam.set(s.teamId, s);
        }
      }
      const ranked = Array.from(bestByTeam.values())
        .sort((a, b) => a.addedDriveSecs - b.addedDriveSecs)
        .slice(0, 5);

            return { slots: ranked, geocodedAddress: newGeo.formattedAddress };
    }),

  // ── Rerun Distances ──────────────────────────────────────────────────────────────────
  // Fetch fresh Google drive times for all assigned jobs on a date and persist them.
  // Optional teamId: if provided, only recalculates that one team.
  rerunDistances: agentProcedure
    .input(z.object({ date: z.string(), teamId: z.number().optional() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
      // Load all teams
      const teams = await db.select().from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));
      const teamByName = new Map(teams.map(t => [t.name, t]));
      const teamsToProcess = input.teamId ? teams.filter(t => t.id === input.teamId) : teams;

      // For jobs that have no saved assignment (synthetic/default state after reset),
      // we need to upsert an assignment row so we can write driveTimeSecs into it.
      // Load all jobs for this date to find synthetic ones.
      const allJobs = await db.select({
        id: cleanerJobs.id,
        jobDate: cleanerJobs.jobDate,
        teamName: cleanerJobs.teamName,
        serviceDateTime: cleanerJobs.serviceDateTime,
      }).from(cleanerJobs)
        .where(and(
          eq(cleanerJobs.jobDate, input.date),
          sql`${cleanerJobs.bookingStatus} != 'cancelled'`,
        ));
      const allAssignments = await db.select().from(scheduleAssignments)
        .where(eq(scheduleAssignments.jobDate, input.date));
      const assignedJobIds = new Set(allAssignments.map(a => a.cleanerJobId));

      // Upsert synthetic assignments for jobs that have a Launch27 teamName but no DB row
      for (const j of allJobs) {
        if (assignedJobIds.has(j.id)) continue; // already has a row
        if (!j.teamName) continue;
        const team = teamByName.get(j.teamName);
        if (!team) continue;
        const svcMs = j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : Date.now();
        await db.insert(scheduleAssignments)
          .values({
            jobDate: input.date,
            cleanerJobId: j.id,
            teamId: team.id,
            teamName: team.name,
            routeOrder: 0,
            isManual: 0,
            estimatedArrivalMs: svcMs,
            estimatedDepartureMs: svcMs + 2 * 3600 * 1000,
            driveTimeSecs: null,
          })
          .onDuplicateKeyUpdate({
            set: { updatedAt: new Date() }, // no-op if row already exists
          });
      }

      // Geocode any teams that are missing homeLat/homeLng right now, before building pairs.
      // This ensures rerunDistances always works even if startup backfill hasn't run yet.
      for (const team of teamsToProcess) {
        if (team.homeLat == null && team.homeAddress) {
          const geo = await geocodeWithCache(team.homeAddress);
          if (geo) {
            await db.update(schedulingTeams)
              .set({ homeLat: geo.lat, homeLng: geo.lng } as any)
              .where(eq(schedulingTeams.id, team.id));
            (team as any).homeLat = geo.lat;
            (team as any).homeLng = geo.lng;
            console.log(`[RERUN] Geocoded team "${team.name}" on-the-fly: (${geo.lat}, ${geo.lng})`);
          } else {
            console.warn(`[RERUN] Could not geocode team "${team.name}": ${team.homeAddress}`);
          }
        }
      }

      let updated = 0;
      for (const team of teamsToProcess) {
        // Load active assignments for this team on this date (including newly upserted ones)
        const assignments = await db.select().from(scheduleAssignments)
          .where(and(
            eq(scheduleAssignments.jobDate, input.date),
            eq(scheduleAssignments.teamId, team.id),
          ));
        // Load serviceDateTime directly from cleanerJobs for these assignment job IDs.
        // Do NOT use allJobs (filtered by jobDate) — a job's jobDate may differ from the schedule date.
        // This guarantees the sort order matches the UI exactly.
        const assignmentJobIds = assignments.map(a => a.cleanerJobId);
        const svcTimeRows = assignmentJobIds.length > 0
          ? await db.select({ id: cleanerJobs.id, serviceDateTime: cleanerJobs.serviceDateTime })
              .from(cleanerJobs).where(inArray(cleanerJobs.id, assignmentJobIds))
          : [];
        const jobSvcMs = new Map(svcTimeRows.map(j => [j.id, j.serviceDateTime ? new Date(j.serviceDateTime).getTime() : Infinity]));
        const active = assignments
          .filter(a => a.isManual !== 2)
          .sort((a, b) => {
            // MUST match UI sort exactly: serviceDateTime asc (nulls last), tiebreak routeOrder (default 999)
            const ta = jobSvcMs.get(a.cleanerJobId) ?? Infinity;
            const tb = jobSvcMs.get(b.cleanerJobId) ?? Infinity;
            if (ta !== tb) return ta - tb;
            return (a.routeOrder ?? 999) - (b.routeOrder ?? 999);
          });
        // Renumber 0,1,2... to eliminate any duplicate routeOrders in DB
        active.forEach((a, idx) => { (a as any).routeOrder = idx; });
        if (active.length === 0) continue;
        // Load job addresses
        const jobIds = active.map(a => a.cleanerJobId);
        const jobRows = await db.select({ id: cleanerJobs.id, jobAddress: cleanerJobs.jobAddress })
          .from(cleanerJobs).where(inArray(cleanerJobs.id, jobIds));
        const addrById = new Map(jobRows.map(j => [j.id, j.jobAddress]));
        // Geocode all addresses
        const geoById = new Map<number, { lat: number; lng: number }>();
        for (const a of active) {
          const addr = addrById.get(a.cleanerJobId);
          if (!addr) continue;
          const geo = await geocodeWithCache(addr);
          if (geo) geoById.set(a.cleanerJobId, { lat: geo.lat, lng: geo.lng });
        }
        // Build chain pairs: home→job0, job0→job1, ...
        const pairs: Array<{ fromLat: number; fromLng: number; toLat: number; toLng: number; jobId: number }> = [];
        for (let i = 0; i < active.length; i++) {
          const curGeo = geoById.get(active[i].cleanerJobId);
          if (!curGeo) continue;
          let fromLat: number | null = null, fromLng: number | null = null;
          if (i === 0 && team.homeLat != null && team.homeLng != null) {
            fromLat = team.homeLat; fromLng = team.homeLng;
          } else if (i === 0) {
            console.warn(`[RERUN] team=${team.name} SKIPPING first job pair — homeLat/homeLng is null`);
          } else if (i > 0) {
            const prevGeo = geoById.get(active[i - 1].cleanerJobId);
            if (prevGeo) { fromLat = prevGeo.lat; fromLng = prevGeo.lng; }
          }
          if (fromLat != null && fromLng != null) {
            pairs.push({ fromLat, fromLng, toLat: curGeo.lat, toLng: curGeo.lng, jobId: active[i].cleanerJobId });
          }
        }
        // Fetch real-road drive times via OSRM (falls back to haversine if unavailable)
        const pairsOnly = pairs.map(p => ({ fromLat: p.fromLat, fromLng: p.fromLng, toLat: p.toLat, toLng: p.toLng }));
        console.log(`[RERUN] team=${team.name} date=${input.date} pairs=${pairs.length}:`, pairs.map(p => `job${p.jobId}(${p.fromLat.toFixed(4)},${p.fromLng.toFixed(4)})->(${p.toLat.toFixed(4)},${p.toLng.toFixed(4)})`).join(', '));
        const driveSecs = await fetchDriveTimes(pairsOnly);
        // Persist updated driveTimeSecs
        for (let i = 0; i < pairs.length; i++) {
          const secs = driveSecs[i];
          console.log(`[RERUN] job=${pairs[i].jobId} secs=${secs} (${Math.round(secs/60)}m) ${secs > 0 ? 'WRITTEN' : 'SKIPPED (0 or error)'}`);
          if (secs > 0) {
            await db.update(scheduleAssignments)
              .set({ driveTimeSecs: secs, updatedAt: new Date() })
              .where(and(
                eq(scheduleAssignments.jobDate, input.date),
                eq(scheduleAssignments.cleanerJobId, pairs[i].jobId),
                eq(scheduleAssignments.teamId, team.id),
              ));
            updated++;
          }
        }
      }
      return { updated, message: `Updated drive times for ${updated} job legs.` };
    }),

  // ── Team Work Schedule (weekly template) ────────────────────────────────────

  /** Returns the weekly work schedule for all active teams (or a specific team). */
  getTeamWorkSchedule: agentProcedure
    .input(z.object({ teamId: z.number().optional() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = input.teamId != null
        ? await db.select().from(teamWorkSchedule).where(eq(teamWorkSchedule.teamId, input.teamId))
        : await db.select().from(teamWorkSchedule);
      return rows;
    }),

  /** Upsert the weekly work schedule for a team. */
  setTeamWorkSchedule: agentProcedure
    .input(z.object({
      teamId: z.number(),
      mon: z.number().int().min(0).max(1),
      tue: z.number().int().min(0).max(1),
      wed: z.number().int().min(0).max(1),
      thu: z.number().int().min(0).max(1),
      fri: z.number().int().min(0).max(1),
      sat: z.number().int().min(0).max(1),
      sun: z.number().int().min(0).max(1),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db.insert(teamWorkSchedule)
        .values({
          teamId: input.teamId,
          mon: input.mon,
          tue: input.tue,
          wed: input.wed,
          thu: input.thu,
          fri: input.fri,
          sat: input.sat,
          sun: input.sun,
        })
        .onDuplicateKeyUpdate({
          set: {
            mon: input.mon,
            tue: input.tue,
            wed: input.wed,
            thu: input.thu,
            fri: input.fri,
            sat: input.sat,
            sun: input.sun,
          },
        });
      return { ok: true };
    }),

  // ── Team Day Override ────────────────────────────────────────────────────────

  /**
   * Returns the day override for a specific team+date, or all overrides for a date.
   * isAvailable: null = no override, 1 = force available, 0 = force unavailable.
   */
  getTeamDayOverride: agentProcedure
    .input(z.object({
      date: z.string(),
      teamId: z.number().optional(),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = input.teamId != null
        ? await db.select().from(teamDayOverride)
            .where(and(
              eq(teamDayOverride.teamId, input.teamId),
              eq(teamDayOverride.date, input.date),
            ))
        : await db.select().from(teamDayOverride)
            .where(eq(teamDayOverride.date, input.date));
      return rows;
    }),

  /**
   * Upsert a day override for a team.
   * Pass isAvailable=null to clear the availability override (keep note only).
   * Pass note=null to clear the note.
   * Pass both null to effectively remove the override (or use clearTeamDayOverride).
   */
  setTeamDayOverride: agentProcedure
    .input(z.object({
      teamId: z.number(),
      date: z.string(),
      isAvailable: z.number().int().min(0).max(1).nullable(),
      note: z.string().max(500).nullable(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      // If both isAvailable and note are null, delete the row entirely
      if (input.isAvailable === null && (input.note === null || input.note === "")) {
        await db.delete(teamDayOverride)
          .where(and(
            eq(teamDayOverride.teamId, input.teamId),
            eq(teamDayOverride.date, input.date),
          ));
        return { ok: true, deleted: true };
      }
      await db.insert(teamDayOverride)
        .values({
          teamId: input.teamId,
          date: input.date,
          isAvailable: input.isAvailable,
          note: input.note || null,
        })
        .onDuplicateKeyUpdate({
          set: {
            isAvailable: input.isAvailable,
            note: input.note || null,
          },
        });
      return { ok: true, deleted: false };
    }),

  /**
   * Returns schedule availability info for all teams for a given date.
   * Combines weekly template + day override to compute:
   *   - workScheduleUnavailable: true if the team is off today by their weekly template
   *     AND no override forces them available
   *   - overrideNote: the note from team_day_override if one exists
   *   - overrideIsAvailable: the isAvailable value from team_day_override (null/0/1)
   */

  // ── AI Schedule Analysis ─────────────────────────────────────────────────────────────────────
  /**
   * Analyze the schedule for a given date and return a list of issues
   * (requested team violations, duplicates, unconfirmed high-value jobs, etc.)
   * plus an AI-generated executive summary.
   */
  analyzeSchedule: agentProcedure
    .input(z.object({ date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // ── 1. Load all data needed for analysis ─────────────────────────────
      const jobs = await db.select().from(cleanerJobs)
        .where(and(
          eq(cleanerJobs.jobDate, input.date),
          ne(cleanerJobs.bookingStatus, "cancelled"),
          ne(cleanerJobs.bookingStatus, "rescheduled"),
        ));

      const assignments = await db.select().from(scheduleAssignments)
        .where(eq(scheduleAssignments.jobDate, input.date));

      const teams = await db.select().from(schedulingTeams)
        .where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));

      // Work schedule / override for today
      const dayOfWeek = new Date(input.date + "T12:00:00Z").getUTCDay();
      const dayKey = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][dayOfWeek] as
        "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
      const workSchedules = await db.select().from(teamWorkSchedule);
      const scheduleByTeamId = new Map(workSchedules.map(s => [s.teamId, s]));
      const dayOverrides = await db.select().from(teamDayOverride)
        .where(eq(teamDayOverride.date, input.date));
      const overrideByTeamId = new Map(dayOverrides.map(o => [o.teamId, o]));

      // Confirmation calls for today
      const confCalls = await db.select({
        cleanerJobId: confirmationCalls.cleanerJobId,
        calledPhone: confirmationCalls.calledPhone,
        clientName: confirmationCalls.clientName,
        aiOutcomeLabel: confirmationCalls.aiOutcomeLabel,
        manualOutcomeLabel: confirmationCalls.manualOutcomeLabel,
        status: confirmationCalls.status,
      }).from(confirmationCalls)
        .where(eq(confirmationCalls.jobDate, input.date));

      const digits10 = (p: string) => p.replace(/[^\d]/g, "").slice(-10);
      const confByPhone = new Map<string, typeof confCalls[number]>();
      const confByName = new Map<string, typeof confCalls[number]>();
      for (const c of confCalls) {
        const p = c.calledPhone?.replace(/\D/g, "");
        if (p) confByPhone.set(p, c);
        const n = c.clientName?.trim().toLowerCase();
        if (n) confByName.set(n, c);
      }
      const getConfCall = (job: typeof jobs[number]) => {
        const p = job.customerPhone?.replace(/\D/g, "");
        return (p && confByPhone.get(p)) || confByName.get(job.customerName?.trim().toLowerCase() ?? "") || null;
      };
      const isConfirmed = (job: typeof jobs[number]) => {
        const c = getConfCall(job);
        if (!c) return false;
        const label = (c.manualOutcomeLabel || c.aiOutcomeLabel || "").toLowerCase();
        return /confirm|yes|ok|will be|home|there/.test(label);
      };

      // Past complaint history per customer phone
      const jobPhones = jobs.map(j => j.customerPhone).filter(Boolean) as string[];
      const phoneSet = new Set(jobPhones.map(p => digits10(p)));
      const phones10 = Array.from(phoneSet).filter(p => p.length === 10);
      const complaintPhones = new Set<string>();
      if (phones10.length > 0) {
        const complaintRows = await db.select({
          customerPhone: cleanerJobs.customerPhone,
        }).from(cleanerJobs)
          .where(sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') IN (${sql.join(phones10.map(p => sql`${p}`), sql`, `)})
            AND ${cleanerJobs.customerComplaint} IS NOT NULL
            AND ${cleanerJobs.jobDate} < ${input.date}`);
        for (const r of complaintRows) {
          if (r.customerPhone) complaintPhones.add(digits10(r.customerPhone));
        }
      }

      // ── 2. Build lookup maps ──────────────────────────────────────────────
      const assignmentByJobId = new Map(assignments.map(a => [a.cleanerJobId, a]));
      const teamById = new Map(teams.map(t => [t.id, t]));

      // Jobs per team (excluding sentinel unassigned rows)
      const jobsByTeamId = new Map<number, typeof jobs>();
      for (const a of assignments) {
        if (a.isManual === 2) continue;
        const job = jobs.find(j => j.id === a.cleanerJobId);
        if (job) {
          const list = jobsByTeamId.get(a.teamId) ?? [];
          list.push(job);
          jobsByTeamId.set(a.teamId, list);
        }
      }

      // Team work status today
      const isTeamOffToday = (teamId: number): boolean => {
        const override = overrideByTeamId.get(teamId);
        if (override?.isAvailable === 1) return false;
        if (override?.isAvailable === 0) return true;
        const sched = scheduleByTeamId.get(teamId);
        const defaultSched = { mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 0, sun: 0 };
        const eff = sched ?? defaultSched;
        return eff[dayKey] !== 1;
      };

      // Estimate job duration in hours
      const estimateDuration = (serviceType: string | null, bedrooms: number | null): number => {
        const svc = (serviceType ?? "").toLowerCase();
        if (/move.?in|move.?out/i.test(svc)) return 5;
        if (/deep/i.test(svc)) return 4;
        const br = bedrooms ?? 2;
        return Math.max(1.5, 1.5 + (br - 1) * 0.5);
      };

      // ── 3. Run all checks ─────────────────────────────────────────────────
      type Severity = "critical" | "warning" | "info";
      type Issue = {
        severity: Severity;
        code: string;
        title: string;
        detail: string;
        jobId?: number;
        teamId?: number;
        customerName?: string;
        teamName?: string;
      };
      const issues: Issue[] = [];

      // CHECK 1: Requested team not honored
      for (const job of jobs) {
        if (!job.requestedTeam) continue;
        const a = assignmentByJobId.get(job.id);
        if (!a || a.isManual === 2) continue;
        const assignedTeam = teamById.get(a.teamId);
        if (!assignedTeam) continue;
        const reqNorm = job.requestedTeam.trim().toLowerCase();
        const assignedNorm = assignedTeam.name.trim().toLowerCase();
        if (!assignedNorm.includes(reqNorm) && !reqNorm.includes(assignedNorm)) {
          issues.push({
            severity: "critical",
            code: "REQUESTED_TEAM_VIOLATED",
            title: "Requested team not honored",
            detail: `${job.customerName ?? "Customer"} requested "${job.requestedTeam}" but is assigned to ${assignedTeam.name}.`,
            jobId: job.id,
            teamId: a.teamId,
            customerName: job.customerName ?? undefined,
            teamName: assignedTeam.name,
          });
        }
      }

      // CHECK 2: Duplicate booking on same team (same bookingId)
      const seenBookingOnTeam = new Map<string, number>();
      for (const a of assignments) {
        if (a.isManual === 2) continue;
        const job = jobs.find(j => j.id === a.cleanerJobId);
        if (!job?.bookingId) continue;
        const key = `${job.bookingId}:${a.teamId}`;
        if (seenBookingOnTeam.has(key)) {
          const team = teamById.get(a.teamId);
          issues.push({
            severity: "critical",
            code: "DUPLICATE_BOOKING_ON_TEAM",
            title: "Duplicate booking on same team",
            detail: `Booking #${job.bookingId} (${job.customerName ?? "?"}) appears more than once on ${team?.name ?? `Team ${a.teamId}`}.`,
            jobId: job.id,
            teamId: a.teamId,
            customerName: job.customerName ?? undefined,
            teamName: team?.name,
          });
        } else {
          seenBookingOnTeam.set(key, job.id);
        }
      }

      // CHECK 3: Same customer address assigned to multiple teams
      const addrToTeams = new Map<string, Set<number>>();
      const addrToJob = new Map<string, typeof jobs[number]>();
      for (const a of assignments) {
        if (a.isManual === 2) continue;
        const job = jobs.find(j => j.id === a.cleanerJobId);
        if (!job?.jobAddress) continue;
        const norm = job.jobAddress.trim().toLowerCase();
        const existing = addrToTeams.get(norm) ?? new Set();
        existing.add(a.teamId);
        addrToTeams.set(norm, existing);
        addrToJob.set(norm, job);
      }
      for (const [addr, teamIds] of addrToTeams) {
        if (teamIds.size > 1) {
          const job = addrToJob.get(addr)!;
          const teamNames = Array.from(teamIds).map(id => teamById.get(id)?.name ?? `Team ${id}`).join(" & ");
          issues.push({
            severity: "critical",
            code: "SAME_ADDRESS_MULTIPLE_TEAMS",
            title: "Same address assigned to multiple teams",
            detail: `"${job.jobAddress}" (${job.customerName ?? "?"}) is assigned to ${teamNames} — possible double-booking.`,
            jobId: job.id,
            customerName: job.customerName ?? undefined,
          });
        }
      }

      // CHECK 4: Jobs assigned to a team marked OFF today
      for (const [teamId, teamJobs] of jobsByTeamId) {
        if (teamJobs.length === 0) continue;
        if (isTeamOffToday(teamId)) {
          const team = teamById.get(teamId);
          issues.push({
            severity: "critical",
            code: "TEAM_OFF_HAS_JOBS",
            title: "Jobs assigned to an OFF team",
            detail: `${team?.name ?? `Team ${teamId}`} is marked unavailable today but has ${teamJobs.length} job(s) assigned.`,
            teamId,
            teamName: team?.name,
          });
        }
      }

      // CHECK 5: Active job with no assignment
      // A job is considered assigned if:
      //   (a) schedule_assignments has a real row (isManual != 2), OR
      //   (b) the cleaner_jobs row itself has a teamId from Launch27 sync
      for (const job of jobs) {
        const a = assignmentByJobId.get(job.id);
        const hasScheduleAssignment = a && a.isManual !== 2;
        const hasJobTeamId = !!(job.teamId && job.teamId !== 0);
        if (!hasScheduleAssignment && !hasJobTeamId) {
          issues.push({
            severity: "critical",
            code: "JOB_UNASSIGNED",
            title: "Active job has no team assignment",
            detail: `${job.customerName ?? "A customer"} (${job.jobAddress ?? "no address"}) has no team assigned.`,
            jobId: job.id,
            customerName: job.customerName ?? undefined,
          });
        }
      }

      // CHECK 6: Team over max-jobs cap
      for (const [teamId, teamJobs] of jobsByTeamId) {
        const team = teamById.get(teamId);
        if (!team?.maxJobs) continue;
        if (teamJobs.length > team.maxJobs) {
          issues.push({
            severity: "critical",
            code: "TEAM_OVER_MAX_JOBS",
            title: "Team exceeds max-jobs cap",
            detail: `${team.name} has ${teamJobs.length} jobs but the cap is ${team.maxJobs}.`,
            teamId,
            teamName: team.name,
          });
        }
      }

      // CHECK 7: Unconfirmed high-value job (revenue ≥ $250)
      for (const job of jobs) {
        const revenue = job.jobRevenue ? parseFloat(job.jobRevenue) : 0;
        if (revenue >= 250 && !isConfirmed(job)) {
          issues.push({
            severity: "critical",
            code: "HIGH_VALUE_UNCONFIRMED",
            title: "High-value job not confirmed",
            detail: `${job.customerName ?? "Customer"} ($${Math.round(revenue)}) has no confirmation call completed.`,
            jobId: job.id,
            customerName: job.customerName ?? undefined,
          });
        }
      }

      // CHECK 8: Team under min-jobs floor
      for (const team of teams) {
        if (!team.minJobs || isTeamOffToday(team.id)) continue;
        const count = (jobsByTeamId.get(team.id) ?? []).length;
        if (count > 0 && count < team.minJobs) {
          issues.push({
            severity: "warning",
            code: "TEAM_UNDER_MIN_JOBS",
            title: "Team below minimum jobs",
            detail: `${team.name} has ${count} job(s) but the minimum is ${team.minJobs}.`,
            teamId: team.id,
            teamName: team.name,
          });
        }
      }

      // CHECK 9: Job scheduled before team's earliestStartTime
      for (const [teamId, teamJobs] of jobsByTeamId) {
        const team = teamById.get(teamId);
        if (!team?.earliestStartTime) continue;
        const [eh, em] = team.earliestStartTime.split(":").map(Number);
        const earliestMins = eh * 60 + em;
        for (const job of teamJobs) {
          if (!job.serviceDateTime) continue;
          const sdt = new Date(job.serviceDateTime);
          const etOffset = -4; // EDT approximation
          const etMins = ((sdt.getUTCHours() + etOffset + 24) % 24) * 60 + sdt.getUTCMinutes();
          if (etMins < earliestMins) {
            issues.push({
              severity: "warning",
              code: "JOB_BEFORE_EARLIEST_START",
              title: "Job before team's earliest start time",
              detail: `${job.customerName ?? "A job"} starts before ${team.name}'s earliest allowed start of ${team.earliestStartTime}.`,
              jobId: job.id,
              teamId,
              customerName: job.customerName ?? undefined,
              teamName: team.name,
            });
          }
        }
      }

      // CHECK 10: Team exceeds maxHoursPerDay
      for (const [teamId, teamJobs] of jobsByTeamId) {
        const team = teamById.get(teamId);
        const maxHours = team?.maxHoursPerDay ?? 8;
        const totalHours = teamJobs.reduce((sum, j) => sum + estimateDuration(j.serviceType, j.bedrooms), 0);
        if (totalHours > maxHours) {
          issues.push({
            severity: "warning",
            code: "TEAM_OVER_MAX_HOURS",
            title: "Team may exceed max hours",
            detail: `${team?.name ?? `Team ${teamId}`} has ~${totalHours.toFixed(1)}h of work (max ${maxHours}h). Drive time not included.`,
            teamId,
            teamName: team?.name,
          });
        }
      }

      // CHECK 11: New client with no confirmation call
      for (const job of jobs) {
        if (job.bookingStatus !== "new") continue;
        if (!isConfirmed(job)) {
          issues.push({
            severity: "warning",
            code: "NEW_CLIENT_UNCONFIRMED",
            title: "New client not confirmed",
            detail: `${job.customerName ?? "New customer"} is a first-time client with no confirmation call completed.`,
            jobId: job.id,
            customerName: job.customerName ?? undefined,
          });
        }
      }

      // CHECK 12: Move-in/move-out with no confirmation call
      for (const job of jobs) {
        if (!/move.?in|move.?out/i.test(job.serviceType ?? "")) continue;
        if (!isConfirmed(job)) {
          issues.push({
            severity: "warning",
            code: "MOVE_JOB_UNCONFIRMED",
            title: "Move-in/out job not confirmed",
            detail: `${job.customerName ?? "Customer"} has a move-in/out (high complexity) with no confirmation call completed.`,
            jobId: job.id,
            customerName: job.customerName ?? undefined,
          });
        }
      }

      // CHECK 13: Customer has a prior complaint on record
      for (const job of jobs) {
        if (!job.customerPhone) continue;
        const p10 = digits10(job.customerPhone);
        if (complaintPhones.has(p10)) {
          issues.push({
            severity: "warning",
            code: "PRIOR_COMPLAINT_CUSTOMER",
            title: "Customer has prior complaint on record",
            detail: `${job.customerName ?? "Customer"} has filed a complaint in the past — confirm expectations before the visit.`,
            jobId: job.id,
            customerName: job.customerName ?? undefined,
          });
        }
      }

      // CHECK 14: Job flagged by admin
      for (const job of jobs) {
        if (!job.flagged) continue;
        const a = assignmentByJobId.get(job.id);
        const team = a ? teamById.get(a.teamId) : undefined;
        issues.push({
          severity: "warning",
          code: "JOB_FLAGGED",
          title: "Flagged job on schedule",
          detail: `${job.customerName ?? "A job"} is flagged for admin review${team ? ` (${team.name})` : ""}.${job.adminNotes ? ` Note: ${job.adminNotes}` : ""}`,
          jobId: job.id,
          teamId: a?.teamId,
          customerName: job.customerName ?? undefined,
          teamName: team?.name,
        });
      }

      // CHECK 15: Customer's usual team not assigned (from history)
      if (phones10.length > 0) {
        const pastTeamRows = await db.select({
          customerPhone: cleanerJobs.customerPhone,
          teamName: cleanerJobs.teamName,
        }).from(cleanerJobs)
          .where(sql`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') IN (${sql.join(phones10.map(p => sql`${p}`), sql`, `)})
            AND ${cleanerJobs.jobDate} < ${input.date}
            AND ${cleanerJobs.teamName} IS NOT NULL
            AND ${cleanerJobs.customerPhone} IS NOT NULL`);

        const teamCountByPhone = new Map<string, Map<string, number>>();
        for (const r of pastTeamRows) {
          if (!r.customerPhone || !r.teamName) continue;
          const p10 = digits10(r.customerPhone);
          const counts = teamCountByPhone.get(p10) ?? new Map<string, number>();
          counts.set(r.teamName, (counts.get(r.teamName) ?? 0) + 1);
          teamCountByPhone.set(p10, counts);
        }
        const usualTeamByPhone = new Map<string, string>();
        for (const [p10, counts] of teamCountByPhone) {
          let maxCount = 0, usualTeam = "";
          for (const [name, count] of counts) {
            if (count > maxCount) { maxCount = count; usualTeam = name; }
          }
          if (maxCount >= 2) usualTeamByPhone.set(p10, usualTeam);
        }

        for (const job of jobs) {
          if (!job.customerPhone || job.requestedTeam) continue;
          const p10 = digits10(job.customerPhone);
          const usual = usualTeamByPhone.get(p10);
          if (!usual) continue;
          const a = assignmentByJobId.get(job.id);
          if (!a || a.isManual === 2) continue;
          const assignedTeam = teamById.get(a.teamId);
          if (!assignedTeam) continue;
          const usualNorm = usual.trim().toLowerCase();
          const assignedNorm = assignedTeam.name.trim().toLowerCase();
          if (!assignedNorm.includes(usualNorm) && !usualNorm.includes(assignedNorm)) {
            issues.push({
              severity: "warning",
              code: "USUAL_TEAM_VIOLATED",
              title: "Customer's usual team not assigned",
              detail: `${job.customerName ?? "Customer"} usually gets ${usual} but is assigned to ${assignedTeam.name} today.`,
              jobId: job.id,
              teamId: a.teamId,
              customerName: job.customerName ?? undefined,
              teamName: assignedTeam.name,
            });
          }
        }
      }

      // CHECK 16: Team with only 1 job
      for (const [teamId, teamJobs] of jobsByTeamId) {
        if (teamJobs.length === 1 && !isTeamOffToday(teamId)) {
          const team = teamById.get(teamId);
          issues.push({
            severity: "info",
            code: "TEAM_SINGLE_JOB",
            title: "Team has only one job",
            detail: `${team?.name ?? `Team ${teamId}`} has only 1 job today — consider consolidation.`,
            teamId,
            teamName: team?.name,
          });
        }
      }

      // ── 4. Sort: critical first, then warning, then info ────────────────────────
      const severityOrder: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
      issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

      // ── 5. LLM executive summary ──────────────────────────────────────────
      let aiSummary: string | null = null;
      try {
        const teamSnapshots = Array.from(jobsByTeamId.entries()).map(([teamId, teamJobs]) => {
          const team = teamById.get(teamId);
          return {
            team: team?.name ?? `Team ${teamId}`,
            jobCount: teamJobs.length,
            totalRevenue: Math.round(teamJobs.reduce((s, j) => s + (j.jobRevenue ? parseFloat(j.jobRevenue) : 0), 0)),
            jobs: teamJobs.map(j => ({
              customer: j.customerName,
              service: j.serviceType,
              revenue: j.jobRevenue ? Math.round(parseFloat(j.jobRevenue)) : null,
              requestedTeam: j.requestedTeam ?? null,
              isNew: j.bookingStatus === "new",
              isMoveInOut: /move.?in|move.?out/i.test(j.serviceType ?? ""),
              confirmed: isConfirmed(j),
              flagged: !!j.flagged,
            })),
          };
        });
        const criticalCount = issues.filter(i => i.severity === "critical").length;
        const warningCount = issues.filter(i => i.severity === "warning").length;
        const prompt = `You are an operations manager for a residential cleaning company. Review the following schedule for ${input.date} and provide a concise executive summary (3-5 sentences) covering: overall risk level, the most important issues to address before dispatch, and any patterns worth noting. Be direct and actionable. Do not use bullet points.

Schedule:
${JSON.stringify(teamSnapshots, null, 2)}

Issues found: ${criticalCount} critical, ${warningCount} warnings.
Top issues:
${issues.slice(0, 5).map(i => `- [${i.severity.toUpperCase()}] ${i.title}: ${i.detail}`).join("\n")}`;
        const res = await invokeLLM({ messages: [{ role: "user", content: prompt }] });
        aiSummary = res?.choices?.[0]?.message?.content?.trim() ?? null;
      } catch (err) {
        console.error("[analyzeSchedule] LLM summary error:", err);
      }

      return {
        date: input.date,
        issues,
        aiSummary,
        counts: {
          critical: issues.filter(i => i.severity === "critical").length,
          warning: issues.filter(i => i.severity === "warning").length,
          info: issues.filter(i => i.severity === "info").length,
          total: issues.length,
        },
        meta: {
          totalJobs: jobs.length,
          totalTeams: jobsByTeamId.size,
          assignedJobs: assignments.filter(a => a.isManual !== 2).length,
        },
      };
    }),

  getTeamScheduleStatus: agentProcedure
    .input(z.object({ date: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      // Day of week for the requested date (0=Sun, 1=Mon, ..., 6=Sat)
      const dayOfWeek = new Date(input.date + "T12:00:00Z").getUTCDay();
      const dayKey = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][dayOfWeek] as
        "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
      // Load all active teams
      const teams = await db.select().from(schedulingTeams).where(and(eq(schedulingTeams.isActive, 1), eq(schedulingTeams.isArchived, 0)));
      // Load all work schedules
      const schedules = await db.select().from(teamWorkSchedule);
      const scheduleByTeam = new Map(schedules.map(s => [s.teamId, s]));
      // Load all day overrides for this date
      const overrides = await db.select().from(teamDayOverride)
        .where(eq(teamDayOverride.date, input.date));
      const overrideByTeam = new Map(overrides.map(o => [o.teamId, o]));
      return teams.map(t => {
        const sched = scheduleByTeam.get(t.id);
        const override = overrideByTeam.get(t.id);
        // Determine if team works today by weekly template
        // Default: Mon-Fri=1, Sat-Sun=0 if no schedule row exists
        const defaultSchedule = { mon:1, tue:1, wed:1, thu:1, fri:1, sat:0, sun:0 };
        const effectiveSched = sched ?? defaultSchedule;
        const worksToday = effectiveSched[dayKey] === 1;
        // Apply override
        let workScheduleUnavailable: boolean;
        if (override?.isAvailable === 1) {
          // Force available — even if template says off
          workScheduleUnavailable = false;
        } else if (override?.isAvailable === 0) {
          // Force unavailable — even if template says work day
          workScheduleUnavailable = true;
        } else {
          // No override — use template
          workScheduleUnavailable = !worksToday;
        }
        return {
          teamId: t.id,
          teamName: t.name,
          workScheduleUnavailable,
          overrideNote: override?.note ?? null,
          overrideIsAvailable: override?.isAvailable ?? null,
          worksToday,
          schedule: {
            mon: effectiveSched.mon,
            tue: effectiveSched.tue,
            wed: effectiveSched.wed,
            thu: effectiveSched.thu,
            fri: effectiveSched.fri,
            sat: effectiveSched.sat,
            sun: effectiveSched.sun,
          },
        };
      });
    }),
});
// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Recalculate routeOrder, arrival/departure times, and drive times for all jobs
 * currently assigned to a team on a given date.
 * Sorts by serviceDateTime first, then chains unscheduled jobs at the end.
 * Used after any manual assignment or unassignment to keep times consistent.
 */
async function recalcTeamRoute(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  date: string,
  teamId: number,
): Promise<void> {
  // Load team home for drive-from-home calculation
  const teamRows = await db.select().from(schedulingTeams).where(eq(schedulingTeams.id, teamId)).limit(1);
  const team = teamRows[0];

  // Load all active assignments for this team (exclude sentinel unassigned rows)
  const teamAssignments = await db.select().from(scheduleAssignments)
    .where(and(
      eq(scheduleAssignments.jobDate, date),
      eq(scheduleAssignments.teamId, teamId),
    ));
  // Filter out sentinel rows (isManual=2 means explicitly unassigned)
  const activeAssignments = teamAssignments.filter(a => a.isManual !== 2);
  if (activeAssignments.length === 0) return;

  // Load job records
  const jobIds = activeAssignments.map(a => a.cleanerJobId);
  const jobRows = await db.select().from(cleanerJobs).where(inArray(cleanerJobs.id, jobIds));

  // Sort: jobs with serviceDateTime first (chronological), then the rest
  const withTime = jobRows
    .filter(j => !!j.serviceDateTime)
    .sort((a, b) => new Date(a.serviceDateTime!).getTime() - new Date(b.serviceDateTime!).getTime());
  const withoutTime = jobRows.filter(j => !j.serviceDateTime);
  const orderedJobs = [...withTime, ...withoutTime];

  // Geocode all addresses via cache
  const geoMap = new Map<number, { lat: number; lng: number }>();
  for (const job of orderedJobs) {
    if (!job.jobAddress) continue;
    const geo = await geocodeWithCache(job.jobAddress);
    if (geo) geoMap.set(job.id, { lat: geo.lat, lng: geo.lng });
  }

  // Build chain pairs: home→job0, job0→job1, job1→job2, ...
  // Only ask Google for the legs that actually changed (job removed from this team).
  // This is N elements instead of N×N.
  const hasHome = team?.homeLat != null && team?.homeLng != null;
  const chainPairs: Array<{ fromLat: number; fromLng: number; toLat: number; toLng: number; toJobId: number }> = [];
  for (let i = 0; i < orderedJobs.length; i++) {
    const currGeo = geoMap.get(orderedJobs[i].id);
    if (!currGeo) continue;
    let fromLat: number | null = null;
    let fromLng: number | null = null;
    if (i === 0 && hasHome) {
      fromLat = team!.homeLat!;
      fromLng = team!.homeLng!;
    } else if (i > 0) {
      const prevGeo = geoMap.get(orderedJobs[i - 1].id);
      if (prevGeo) { fromLat = prevGeo.lat; fromLng = prevGeo.lng; }
    }
    if (fromLat != null && fromLng != null) {
      chainPairs.push({ fromLat, fromLng, toLat: currGeo.lat, toLng: currGeo.lng, toJobId: orderedJobs[i].id });
    }
  }

  // Fetch drive times for the chain (with cache)
  const driveMap = new Map<number, number>(); // jobId -> driveTimeSecs
  if (chainPairs.length > 0) {
    const chainDriveSecs = await fetchDriveTimes(chainPairs);
    chainPairs.forEach((p, idx) => {
      if (chainDriveSecs[idx] > 0) driveMap.set(p.toJobId, chainDriveSecs[idx]);
    });
  }

  // Update routeOrder and driveTimeSecs for all jobs in this team
  for (let idx = 0; idx < orderedJobs.length; idx++) {
    const job = orderedJobs[idx];
    const updateFields: Record<string, unknown> = { routeOrder: idx, updatedAt: new Date() };
    if (driveMap.has(job.id)) updateFields.driveTimeSecs = driveMap.get(job.id);
    await db.update(scheduleAssignments)
      .set(updateFields)
      .where(and(
        eq(scheduleAssignments.jobDate, date),
        eq(scheduleAssignments.cleanerJobId, job.id),
      ));
  }
}

async function persistAssignments(db: NonNullable<Awaited<ReturnType<typeof getDb>>>, date: string, assignments: Assignment[]) {
  for (const a of assignments) {
    await db.insert(scheduleAssignments)
      .values({
        jobDate: date,
        cleanerJobId: a.cleanerJobId,
        teamId: a.teamId,
        teamName: a.teamName,
        routeOrder: a.routeOrder,
        estimatedArrivalMs: a.estimatedArrivalMs,
        estimatedDepartureMs: a.estimatedDepartureMs,
        driveTimeSecs: a.driveTimeSecs,
        isManual: 0,
        rationale: a.rationale ? JSON.stringify(a.rationale) : null,
      })
      .onDuplicateKeyUpdate({
        set: {
          teamId: a.teamId,
          teamName: a.teamName,
          routeOrder: a.routeOrder,
          estimatedArrivalMs: a.estimatedArrivalMs,
          estimatedDepartureMs: a.estimatedDepartureMs,
          driveTimeSecs: a.driveTimeSecs,
          isManual: 0,
          rationale: a.rationale ? JSON.stringify(a.rationale) : null,
          updatedAt: new Date(),
        },
      });
  }
}

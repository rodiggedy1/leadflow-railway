import { useCallback, useEffect, useRef } from "react";
import { MapView } from "@/components/Map";

const SCHEDULE_ROUTE_NIGHT_STYLE: google.maps.MapTypeStyle[] = [
  { elementType: "geometry", stylers: [{ color: "#18282d" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#a7c1c8" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#18282d" }] },
  { featureType: "administrative", elementType: "geometry.stroke", stylers: [{ color: "#40555b" }] },
  { featureType: "administrative.locality", elementType: "labels.text.fill", stylers: [{ color: "#d1e1e4" }] },
  { featureType: "poi", elementType: "geometry", stylers: [{ color: "#22363b" }] },
  { featureType: "poi", elementType: "labels.text.fill", stylers: [{ color: "#88aeb7" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#1f3b36" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#33474d" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#18282d" }] },
  { featureType: "road", elementType: "labels.text.fill", stylers: [{ color: "#b6cbd1" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#4c626a" }] },
  { featureType: "road.highway", elementType: "labels.text.fill", stylers: [{ color: "#e2eef0" }] },
  { featureType: "transit", elementType: "geometry", stylers: [{ color: "#2a4045" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#0e2c3a" }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: "#5d98aa" }] },
];

/** Baseboard Schedule (2026-12-17): the prototype's soft green-grey map, used only when the light prop is on. */
const SCHEDULE_ROUTE_LIGHT_STYLE: google.maps.MapTypeStyle[] = [
  { elementType: "geometry", stylers: [{ color: "#edf0e7" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#68756a" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#f7f8f4" }] },
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ visibility: "on" }, { color: "#dce8d5" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#ffffff" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#f4efe0" }] },
  { featureType: "road.highway", elementType: "geometry.stroke", stylers: [{ color: "#d6cba9" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#c0dce6" }] },
];

export type LeadflowScheduleMapTeam = {
  id: number;
  name: string;
  color: string | null;
  homeLat: number | null;
  homeLng: number | null;
  isActive: number;
};

export type LeadflowScheduleMapJob = {
  id: number;
  customerName: string | null;
  jobAddress: string | null;
  serviceDateTime: string | null;
  assignment: {
    teamId: number;
    routeOrder: number;
    driveTimeSecs?: number | null;
  } | null;
};

/** Smart cards (owner-approved 2026-12-11): pin fill by the card's health; dimmed when Spotlight hides the card. */
export type LeadflowScheduleMapPinLook = { health: "green" | "amber" | "red"; dimmed: boolean };
const HEALTH_FILL = { green: "#3fb27f", amber: "#e7a33e", red: "#e5484d" } as const;
const LONG_LEG_SECONDS = 30 * 60;
const LONG_LEG_RED = "#e5484d";

function pinIcon(teamColor: string, look: LeadflowScheduleMapPinLook | undefined, isSelected: boolean): google.maps.Symbol {
  if (!look) return { path: google.maps.SymbolPath.CIRCLE, scale: isSelected ? 18 : 14, fillColor: teamColor, fillOpacity: 1, strokeColor: "white", strokeWeight: 2 };
  return { path: google.maps.SymbolPath.CIRCLE, scale: isSelected ? 17 : 13, fillColor: HEALTH_FILL[look.health], fillOpacity: 1, strokeColor: teamColor, strokeWeight: isSelected ? 5 : 4 };
}

function pinLabelColor(look: LeadflowScheduleMapPinLook | undefined): string {
  return !look || look.health === "red" ? "white" : "#141414";
}

/** A small "42 min" pill for a long drive, drawn as an image so it reads on the dark map. */
function legLabelIcon(minutes: number): google.maps.Icon {
  const text = `${minutes} min`;
  const width = 12 + text.length * 7;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><rect x="0.5" y="0.5" width="${width - 1}" height="19" rx="9.5" fill="#3a1416" stroke="${LONG_LEG_RED}"/><text x="${width / 2}" y="14" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="11" font-weight="700" fill="#ffb0b2">${text}</text></svg>`;
  return { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`, anchor: new google.maps.Point(width / 2, 10) };
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function LeadflowScheduleMap({
  jobs,
  teams,
  selectedJobId,
  onJobSelect,
  pinLooks,
  light = false,
}: {
  jobs: LeadflowScheduleMapJob[];
  teams: LeadflowScheduleMapTeam[];
  selectedJobId: number | null;
  onJobSelect: (id: number) => void;
  pinLooks?: Map<number, LeadflowScheduleMapPinLook>;
  /** Baseboard Schedule (2026-12-17): light map colours. Off by default, so the old schedule page keeps its night map. */
  light?: boolean;
}) {
  const mapRef = useRef<google.maps.Map | null>(null);
  const markersRef = useRef<google.maps.Marker[]>([]);
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const infoWindowRef = useRef<google.maps.InfoWindow | null>(null);
  // Smart cards: the job pins and route legs, so pin colours and Spotlight dimming update without redrawing the map.
  const pinLooksRef = useRef(pinLooks);
  pinLooksRef.current = pinLooks;
  const jobPinsRef = useRef(new Map<number, { marker: google.maps.Marker; teamColor: string; isSelected: boolean; labelText: string }>());
  const legsRef = useRef<Array<{ jobId: number; line: google.maps.Polyline; label: google.maps.Marker | null }>>([]);
  const restyle = useCallback(() => {
    const looks = pinLooksRef.current;
    jobPinsRef.current.forEach((pin, jobId) => {
      const look = looks?.get(jobId);
      pin.marker.setIcon(pinIcon(pin.teamColor, look, pin.isSelected));
      pin.marker.setLabel({ text: pin.labelText, color: pinLabelColor(look), fontSize: "11px", fontWeight: "bold" });
      pin.marker.setOpacity(look?.dimmed ? 0.28 : 1);
    });
    legsRef.current.forEach(leg => {
      const dimmed = Boolean(looks?.get(leg.jobId)?.dimmed);
      const icons = leg.line.get("icons") as google.maps.IconSequence[] | undefined;
      if (icons?.[0]?.icon) leg.line.setOptions({ icons: [{ ...icons[0], icon: { ...icons[0].icon, strokeOpacity: dimmed ? 0.2 : 0.9 } }] });
      leg.label?.setOpacity(dimmed ? 0.3 : 1);
    });
  }, []);
  useEffect(() => { restyle(); }, [pinLooks, restyle]);

  const renderMap = useCallback((map: google.maps.Map) => {
    mapRef.current = map;
    infoWindowRef.current = new google.maps.InfoWindow();

    markersRef.current.forEach(marker => marker.setMap(null));
    polylinesRef.current.forEach(polyline => polyline.setMap(null));
    markersRef.current = [];
    polylinesRef.current = [];
    jobPinsRef.current = new Map();
    legsRef.current = [];

    const teamColorMap = new Map(teams.map(team => [team.id, team.color ?? "#6366f1"]));
    const jobsByTeam = new Map<number, LeadflowScheduleMapJob[]>();
    for (const job of jobs) {
      if (!job.assignment) continue;
      const teamJobs = jobsByTeam.get(job.assignment.teamId) ?? [];
      teamJobs.push(job);
      jobsByTeam.set(job.assignment.teamId, teamJobs);
    }
    jobsByTeam.forEach(teamJobs => teamJobs.sort(
      (left, right) => (left.assignment?.routeOrder ?? 0) - (right.assignment?.routeOrder ?? 0),
    ));

    const bounds = new google.maps.LatLngBounds();
    let hasPoints = false;
    for (const team of teams) {
      if (!team.homeLat || !team.homeLng || team.isActive !== 1) continue;
      const position = { lat: team.homeLat, lng: team.homeLng };
      bounds.extend(position);
      hasPoints = true;
      const marker = new google.maps.Marker({
        position,
        map,
        title: `${team.name} (Home)`,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 8,
          fillColor: team.color ?? "#6366f1",
          fillOpacity: 0.3,
          strokeColor: team.color ?? "#6366f1",
          strokeWeight: 2,
        },
        zIndex: 1,
      });
      markersRef.current.push(marker);
    }

    const assignedJobs = Array.from(jobsByTeam.values()).flat().filter(job => Boolean(job.jobAddress));
    const unassignedJobs = jobsByTeam.size === 0
      ? jobs.slice(0, 20).filter(job => Boolean(job.jobAddress))
      : [];
    const totalGeocodes = assignedJobs.length + unassignedJobs.length;
    let completedGeocodes = 0;
    const maybeFitBounds = () => {
      completedGeocodes += 1;
      if (completedGeocodes === totalGeocodes && hasPoints && mapRef.current) {
        mapRef.current.fitBounds(bounds, { top: 40, right: 60, bottom: 160, left: 60 });
      }
    };

    for (const [teamId, teamJobs] of Array.from(jobsByTeam.entries())) {
      const color = teamColorMap.get(teamId) ?? "#6366f1";
      const team = teams.find(candidate => candidate.id === teamId);
      const home = team?.homeLat && team.homeLng ? new google.maps.LatLng(team.homeLat, team.homeLng) : null;
      // Stops are kept in route order, and the dashed legs are drawn once every stop of the team is placed, so a
      // long drive's red leg and minutes always sit between the right two stops.
      const stops: Array<google.maps.LatLng | null> = teamJobs.map(() => null);
      let pending = teamJobs.filter(job => Boolean(job.jobAddress)).length;
      const drawLegs = () => {
        let previous = home;
        teamJobs.forEach((job, index) => {
          const position = stops[index];
          if (!position) return;
          if (previous) {
            const seconds = job.assignment?.driveTimeSecs ?? 0;
            const isLong = seconds >= LONG_LEG_SECONDS;
            const legColor = isLong ? LONG_LEG_RED : color;
            const line = new google.maps.Polyline({
              path: [previous, position],
              geodesic: true,
              strokeOpacity: 0,
              icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: legColor, strokeOpacity: 0.9, strokeWeight: isLong ? 3.5 : 3, scale: 3 }, offset: "0", repeat: "11px" }],
              map,
              zIndex: isLong ? 3 : 2,
            });
            polylinesRef.current.push(line);
            let label: google.maps.Marker | null = null;
            if (isLong) {
              const middle = new google.maps.LatLng((previous.lat() + position.lat()) / 2, (previous.lng() + position.lng()) / 2);
              label = new google.maps.Marker({ position: middle, map, icon: legLabelIcon(Math.round(seconds / 60)), clickable: false, zIndex: 8 });
              markersRef.current.push(label);
            }
            legsRef.current.push({ jobId: job.id, line, label });
          }
          previous = position;
        });
        restyle();
      };

      for (let index = 0; index < teamJobs.length; index += 1) {
        const job = teamJobs[index];
        if (!job.jobAddress) continue;
        const geocoder = new google.maps.Geocoder();
        geocoder.geocode({ address: job.jobAddress }, (results, status) => {
          pending -= 1;
          if (status !== "OK" || !results?.[0]) {
            if (pending === 0) drawLegs();
            maybeFitBounds();
            return;
          }
          const position = results[0].geometry.location;
          bounds.extend(position);
          hasPoints = true;
          stops[index] = position;
          const isSelected = job.id === selectedJobId;
          const look = pinLooksRef.current?.get(job.id);
          const marker = new google.maps.Marker({
            position,
            map,
            title: job.customerName ?? "Job",
            label: {
              text: String(index + 1),
              color: pinLabelColor(look),
              fontSize: "11px",
              fontWeight: "bold",
            },
            icon: pinIcon(color, look, isSelected),
            zIndex: isSelected ? 10 : 5,
          });
          jobPinsRef.current.set(job.id, { marker, teamColor: color, isSelected, labelText: String(index + 1) });
          marker.addListener("click", () => {
            onJobSelect(job.id);
            infoWindowRef.current?.setContent(`
              <div style="font-family:sans-serif;padding:4px 0;max-width:200px">
                <div style="font-weight:600;font-size:13px">${job.customerName ?? "Job"}</div>
                <div style="color:#6b7280;font-size:12px;margin-top:2px">${job.jobAddress}</div>
                ${job.serviceDateTime ? `<div style="color:#6366f1;font-size:12px;margin-top:4px">${formatTime(new Date(job.serviceDateTime).getTime())}</div>` : ""}
              </div>
            `);
            infoWindowRef.current?.open(map, marker);
          });
          markersRef.current.push(marker);
          if (pending === 0) drawLegs();
          maybeFitBounds();
        });
      }
    }

    if (jobsByTeam.size === 0) {
      const geocoder = new google.maps.Geocoder();
      for (const job of unassignedJobs) {
        geocoder.geocode({ address: job.jobAddress! }, (results, status) => {
          if (status !== "OK" || !results?.[0]) {
            maybeFitBounds();
            return;
          }
          const position = results[0].geometry.location;
          bounds.extend(position);
          hasPoints = true;
          const marker = new google.maps.Marker({
            position,
            map,
            title: job.customerName ?? "Job",
            icon: {
              path: google.maps.SymbolPath.CIRCLE,
              scale: 10,
              fillColor: "#9ca3af",
              fillOpacity: 1,
              strokeColor: "white",
              strokeWeight: 2,
            },
          });
          const look = pinLooksRef.current?.get(job.id);
          if (look) {
            marker.setIcon({ path: google.maps.SymbolPath.CIRCLE, scale: 10, fillColor: HEALTH_FILL[look.health], fillOpacity: 1, strokeColor: "#9ca3af", strokeWeight: 3 });
            marker.setOpacity(look.dimmed ? 0.28 : 1);
          }
          markersRef.current.push(marker);
          maybeFitBounds();
        });
      }
    }

    if (totalGeocodes === 0 && hasPoints && mapRef.current) {
      mapRef.current.fitBounds(bounds, { top: 40, right: 60, bottom: 160, left: 60 });
    }
  }, [jobs, onJobSelect, restyle, selectedJobId, teams]);

  // Baseboard Schedule (2026-12-17): the light map swaps in its colours as soon as the map exists; the old page keeps the night map.
  const handleMapReady = useCallback((map: google.maps.Map) => {
    if (light) map.setOptions({ styles: SCHEDULE_ROUTE_LIGHT_STYLE });
    renderMap(map);
  }, [light, renderMap]);

  return (
    <MapView
      onMapReady={handleMapReady}
      mapOptions={{ mapId: null, styles: SCHEDULE_ROUTE_NIGHT_STYLE }}
      className="w-full h-full rounded-xl overflow-hidden"
      initialCenter={{ lat: 38.9, lng: -77.03 }}
      initialZoom={11}
    />
  );
}

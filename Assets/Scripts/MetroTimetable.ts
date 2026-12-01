import { boardStations } from "./MetroDepartureData";
import { serviceMidnights, stopPatterns, timetableGroups } from "./MetroTimetableData";
import { Forecast } from "./MetroTrainTiming";

type StopOffset = { pattern: number; arrival: number; departure: number };
type ScheduleTrip = typeof timetableGroups[number];

let offsetsByStation: StopOffset[][] | undefined;
let groupsByPattern: ScheduleTrip[][] | undefined;
const stationNumbers = new Map(boardStations.map((station, index) => [station.id, index]));

export function normalizeDestination(value: string): string {
    return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, " ").trim()
        .replace(/\bcharles de gaulle\b/g, "cdg").replace(/\bterminal\b/g, "").replace(/ +/g, " ").trim();
}

export function matchesDestination(value: string, terms: string[]): boolean {
    const normalized = normalizeDestination(value);
    return terms.some(term => {
        const full = normalizeDestination(term);
        const shortened = normalizeDestination(term.split(/\s+-\s+/)[0]);
        return full.length > 0 && (normalized.includes(full) || (shortened.length > 3 && normalized.includes(shortened)));
    });
}

export function scheduledVisits(station: string, line: string, direction: number, now: number, destination?: string, viaStation?: number): Forecast[] {
    const stationIndex = stationNumbers.get(station);
    if (stationIndex === undefined) return [];
    if (!offsetsByStation || !groupsByPattern) {
        offsetsByStation = boardStations.map(() => []);
        groupsByPattern = stopPatterns.map(() => []);
        stopPatterns.forEach((steps, pattern) => steps.forEach(([index, arrival, departure]) => {
            offsetsByStation![index].push({ pattern, arrival, departure });
        }));
        timetableGroups.forEach(group => groupsByPattern![group[4]].push(group));
    }

    const seconds = Math.floor(now / 1000);
    const forecasts: Forecast[] = [];
    const used = new Set<string>();
    for (const offset of offsetsByStation[stationIndex]) {
        for (const [number, dir, headsign, calendar, pattern, starts] of groupsByPattern[offset.pattern]) {
            if (number !== line || dir !== direction || (destination && !matchesDestination(headsign, [destination]))) continue;
            if (viaStation !== undefined && stopPatterns[pattern][0][0] !== viaStation) continue;
            for (const midnight of serviceMidnights[calendar]) {
                if (seconds < midnight - 14400 || seconds > midnight + 108000) continue;
                const first = seconds - midnight - offset.departure - 35;
                const last = seconds - midnight - offset.arrival + 7200;
                const begin = lowerBound(starts, first);
                for (let index = begin; index < starts.length && index < begin + 5 && starts[index] <= last; index++) {
                    const origin = midnight + starts[index];
                    const arrival = (origin + offset.arrival) * 1000;
                    const departure = (origin + offset.departure) * 1000;
                    const id = number + ":" + pattern + ":" + origin;
                    if (used.has(id)) continue;
                    used.add(id);
                    forecasts.push({
                        id, arrival, departure, atPlatform: false, reportedTime: departure, destination: headsign, source: "scheduled"
                    });
                }
            }
        }
    }
    return forecasts.sort((a, b) => a.arrival - b.arrival).slice(0, 6);
}

function lowerBound(values: number[], target: number): number {
    let low = 0;
    let high = values.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (values[middle] < target) low = middle + 1;
        else high = middle;
    }
    return low;
}

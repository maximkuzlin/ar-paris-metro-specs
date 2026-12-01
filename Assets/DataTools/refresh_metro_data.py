import argparse
import collections
import csv
from datetime import datetime, time, timedelta
import heapq
import io
import itertools
import json
import math
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from urllib.request import urlopen
from zipfile import ZipFile
from zoneinfo import ZoneInfo

ASSETS = Path(__file__).resolve().parents[1] / "Scripts"
GTFS_URL = "https://eu.ftp.opendatasoft.com/stif/GTFS/IDFM-gtfs.zip"
RAIL_URL = (
    "https://data.iledefrance-mobilites.fr/api/explore/v2.1/catalog/datasets/"
    "traces-du-reseau-ferre-idf/exports/json?"
    + urlencode({
        "where": 'metro=1 or idrefligc="C01730" or res_com in ("RER A","RER B","RER C","RER D","RER E")',
        "select": "indice_lig,idrefligc,geo_shape",
    })
)
LATITUDE, LONGITUDE = 48.8661804, 2.3525054
NORTH = 111319.5
EAST = NORTH * math.cos(math.radians(LATITUDE))
PARIS = ZoneInfo("Europe/Paris")
RER_ROUTES = {"A": "C01742", "B": "C01743", "C": "C01727", "D": "C01728", "E": "C01729"}


def project(lon, lat):
    return round((lon - LONGITUDE) * EAST, 2), round((lat - LATITUDE) * NORTH, 2)

def shortest(adjacency, paths, source, destination):
    queue = [(0.0, source, [])]
    visited = set()
    while queue:
        distance, node, used = heapq.heappop(queue)
        if node == destination:
            return distance, used
        if node in visited:
            continue
        visited.add(node)
        for target, index, reverse in adjacency[node]:
            if target in visited:
                continue
            edge = paths[index]
            length = sum(math.dist(a, b) for a, b in zip(edge, edge[1:]))
            heapq.heappush(queue, (distance + length, target, used + [(index, reverse)]))
    raise ValueError(f'No rail connection from {source} to {destination}')

def connected_components(adjacency):
    remaining = set(adjacency)
    while remaining:
        group = set()
        pending = [min(remaining)]
        while pending:
            node = pending.pop()
            if node in group:
                continue
            group.add(node)
            pending.extend(target for target, _, _ in adjacency[node] if target not in group)
        yield group
        remaining.difference_update(group)

def rail_graph(rows):
    edges = []
    adjacency = collections.defaultdict(list)
    def connect(path):
        index = len(edges)
        edges.append(path)
        first, last = path[0], path[-1]
        adjacency[first].append((last, index, False))
        adjacency[last].append((first, index, True))
    for row in rows:
        points = [project(*point) for point in row['geo_shape']['geometry']['coordinates']]
        points = [point for point, group in itertools.groupby(points)]
        if len(points) >= 2:
            connect(points)
    components = list(connected_components(adjacency))
    while len(components) > 1:
        distance, start, end = min(
            (math.dist(a, b), a, b)
            for i, group in enumerate(components) for other in components[i + 1:]
            for a in group for b in other
        )
        if distance > 100:
            raise ValueError(f'Rail segments are separated by {distance:.1f} m')
        connect([start, end])
        components = list(connected_components(adjacency))
    return adjacency, edges

def append_edges(edges, order):
    points = []
    for index, reverse in order:
        edge = edges[index][::-1] if reverse else edges[index]
        points.extend(edge[1:] if points else edge)
    return points

def centerlines(adjacency, edges):
    used = set()
    paths = []
    def follow(node, target, index, reverse):
        order = []
        while index not in used:
            used.add(index)
            order.append((index, reverse))
            node = target
            if len(adjacency[node]) != 2:
                break
            candidates = [entry for entry in adjacency[node] if entry[1] not in used]
            if not candidates:
                break
            target, index, reverse = candidates[0]
        if order:
            paths.append(append_edges(edges, order))
    for node in sorted(adjacency, key=lambda node: (len(adjacency[node]) == 2, node)):
        for target, index, reverse in adjacency[node]:
            follow(node, target, index, reverse)
    return paths

def assign_stops(line, stations, adjacency, edges):
    indices = {index for variant in line['variants'] for index in variant['stations']}
    positions = {index: project(stations[index]['longitude'], stations[index]['latitude']) for index in indices}
    if max(map(len, adjacency.values())) == 2 and len(line['variants']) == 2:
        variant = max(line['variants'], key=lambda variant: len(variant['stations']))
        ends = [node for node, links in adjacency.items() if len(links) == 1]
        if len(ends) == 2:
            sequence = variant['stations']
            ends.sort(key=lambda node: math.dist(node, positions[sequence[0]]))
            _, traversed = shortest(adjacency, edges, ends[0], ends[1])
            nodes = [ends[0]] + [(edges[index][0] if reverse else edges[index][-1]) for index, reverse in traversed]
            choices = {-1: (0.0, [])}
            for index in sequence:
                choices = {
                    i: min((cost + math.dist(node, positions[index]), used + [node])
                           for j, (cost, used) in choices.items() if j < i)
                    for i, node in enumerate(nodes) if any(j < i for j in choices)
                }
            assigned = dict(zip(sequence, min(choices.values())[1]))
            if assigned.keys() == positions.keys():
                return assigned
    return {index: min(adjacency, key=lambda node: math.dist(node, position))
            for index, position in positions.items()}

def build_rail_network(network, stations, rail_rows):
    by_line = collections.defaultdict(list)
    for row in rail_rows:
        by_line[row['indice_lig'].replace('bis', 'B')].append(row)
    vaires = next((station for station in stations if "E" in station["lines"] and station["name"] == "Vaires–Torcy"), None)
    if vaires:
        location = project(vaires["longitude"], vaires["latitude"])
        terminal_nodes = {
            project(*point) for row in by_line["E"]
            for point in (row["geo_shape"]["geometry"]["coordinates"][0], row["geo_shape"]["geometry"]["coordinates"][-1])
        }
        for row in by_line["P"]:
            coordinates = row["geo_shape"]["geometry"]["coordinates"]
            first, last = project(*coordinates[0]), project(*coordinates[-1])
            if (first in terminal_nodes and math.dist(location, last) < 250
                    or last in terminal_nodes and math.dist(location, first) < 250):
                by_line["E"].append(row)
                break
    for line in network:
        adjacency, edges = rail_graph(by_line[line['number']])
        stops = assign_stops(line, stations, adjacency, edges)
        line['centerlines'] = centerlines(adjacency, edges)
        line['segments'] = edges
        for variant in line['variants']:
            order = []
            platforms = [stops[index] for index in variant['stations']]
            for first, last in zip(platforms, platforms[1:]):
                distance, between = shortest(adjacency, edges, first, last)
                if not between or distance > math.dist(first, last) * 2.8 + 100:
                    raise ValueError(f'Unexpected route on M{line["number"]} from {first} to {last}')
                order.extend(between)
            variant['links'] = [-(index + 1) if reverse else index + 1 for index, reverse in order]
            variant['platforms'] = platforms
        label = f'RER {line["number"]}' if line["number"] in RER_ROUTES else f'M{line["number"]}'
        print(f'{label}: {len(stops)} stations, {len(line["centerlines"])} continuous paths')


def csv_rows(archive, name):
    with archive.open(name) as binary, io.TextIOWrapper(binary, encoding="utf-8-sig") as source:
        yield from csv.DictReader(source)


def gtfs_seconds(value):
    hours, minutes, seconds = map(int, value.split(":"))
    return hours * 3600 + minutes * 60 + seconds


def service_dates(archive):
    calendars = collections.defaultdict(set)
    for row in csv_rows(archive, "calendar.txt"):
        first = datetime.strptime(row["start_date"], "%Y%m%d").date()
        last = datetime.strptime(row["end_date"], "%Y%m%d").date()
        active = calendars[row["service_id"]]
        for offset in range((last - first).days + 1):
            day = first + timedelta(days=offset)
            if row[day.strftime("%A").lower()] == "1":
                active.add(day)
    for row in csv_rows(archive, "calendar_dates.txt"):
        active = calendars[row["service_id"]]
        day = datetime.strptime(row["date"], "%Y%m%d").date()
        if row["exception_type"] == "1":
            active.add(day)
        else:
            active.discard(day)
    return calendars


def line_order(number):
    return (1, number) if number in RER_ROUTES else (0, int(number.rstrip("B")), number)


def gtfs_network(archive, rail):
    numbers = {row["indice_lig"].replace("bis", "B") for row in rail}
    routes = {
        row["route_id"]: row for row in csv_rows(archive, "routes.txt")
        if row["route_short_name"] in numbers and (
            row["route_type"] == "1" or row["route_id"].split(":")[-1] == RER_ROUTES.get(row["route_short_name"])
        )
    }
    stops = {row["stop_id"]: row for row in csv_rows(archive, "stops.txt")}
    trips = {
        row["trip_id"]: row for row in csv_rows(archive, "trips.txt")
        if row["route_id"] in routes
    }
    trip_stops = collections.defaultdict(list)
    rer_stop_ids = collections.defaultdict(set)
    for row in csv_rows(archive, "stop_times.txt"):
        trip = row["trip_id"]
        if trip not in trips or not row["arrival_time"] or not row["departure_time"]:
            continue
        stop = stops[row["stop_id"]]
        parent = stop["parent_station"] or stop["stop_id"]
        if stop["stop_id"].startswith("IDFM:monomodalStopPlace:"):
            route = routes[trips[trip]["route_id"]]
            if route["route_short_name"] in RER_ROUTES:
                rer_stop_ids[parent].add(stop["stop_id"].split(":")[-1])
        trip_stops[trip].append((
            int(row["stop_sequence"]), parent,
            gtfs_seconds(row["arrival_time"]), gtfs_seconds(row["departure_time"])
        ))

    directions = collections.defaultdict(collections.Counter)
    itineraries = collections.defaultdict(collections.Counter)
    membership = collections.defaultdict(set)
    runs = collections.defaultdict(list)
    for trip, entry in trips.items():
        sequence = sorted(trip_stops[trip])
        if len(sequence) < 2:
            continue
        route = entry["route_id"]
        number = routes[route]["route_short_name"]
        direction = int(entry["direction_id"] or "0")
        station_ids = tuple(stop[1] for stop in sequence)
        headsign = entry["trip_headsign"] or stops[station_ids[-1]]["stop_name"]
        if number in RER_ROUTES:
            headsign = stops[station_ids[-1]]["stop_name"]
            if number == "A":
                direction = int(float(stops[station_ids[0]]["stop_lon"]) < float(stops[station_ids[-1]]["stop_lon"]))
        directions[route, direction][headsign] += 1
        itineraries[route, direction][(station_ids, headsign)] += 1
        for station in station_ids:
            membership[station].add(routes[route]["route_short_name"])
        start = sequence[0][3]
        offsets = tuple((arrival - start, departure - start) for _, _, arrival, departure in sequence)
        runs[(route, direction, headsign, entry["service_id"], station_ids, offsets)].append(start)

    stations = [
        {
            "id": key.split(":")[-1],
            "name": stops[key]["stop_name"].replace(" - ", "–"),
            "latitude": float(stops[key]["stop_lat"]),
            "longitude": float(stops[key]["stop_lon"]),
            "lines": sorted(membership[key], key=line_order),
            "rerStops": sorted(rer_stop_ids[key]),
        }
        for key in sorted(membership)
    ]
    station_indices = {key: index for index, key in enumerate(sorted(membership))}
    network = []
    board_lines = {}
    for route, entry in sorted(routes.items(), key=lambda item: line_order(item[1]["route_short_name"])):
        number = entry["route_short_name"]
        variants = []
        for direction in (0, 1):
            ranked = itineraries[route, direction].most_common()
            if not ranked:
                continue
            endpoints = set()
            if number in RER_ROUTES:
                pairs = collections.defaultdict(list)
                for (station_ids, headsign), count in ranked:
                    pairs[station_ids[0], station_ids[-1]].append((station_ids, headsign, count))
                minimum = max(6, ranked[0][1] * 0.0375)
                coverage = set()
                for patterns_for_pair in sorted(pairs.values(), key=lambda choices: -sum(p[2] for p in choices)):
                    station_ids, headsign, _ = max(patterns_for_pair, key=lambda pattern: len(pattern[0]))
                    terminal = station_ids[-1]
                    if sum(p[2] for p in patterns_for_pair) < minimum and terminal in endpoints and set(station_ids) <= coverage:
                        continue
                    endpoints.add(terminal)
                    coverage.update(station_ids)
                    variants.append({
                        "direction": direction, "destination": headsign,
                        "stations": [station_indices[key] for key in station_ids]
                    })
            else:
                threshold = ranked[0][1] * 0.14
                for (station_ids, headsign), count in ranked:
                    pair = station_ids[0], station_ids[-1]
                    if pair in endpoints or count < threshold:
                        continue
                    endpoints.add(pair)
                    variants.append({
                        "direction": direction, "destination": headsign,
                        "stations": [station_indices[key] for key in station_ids]
                    })
        if not variants:
            continue
        station_coverage = {index for variant in variants for index in variant["stations"]}
        missing = [station["name"] for index, station in enumerate(stations)
                   if number in station["lines"] and index not in station_coverage]
        if missing:
            raise ValueError(f"M{number} has unsupplied station itineraries: {', '.join(missing)}")
        board_lines[number] = {
            "id": route.split(":")[-1], "color": entry["route_color"],
            "directions": [[name for name, _ in directions[route, direction].most_common()] for direction in (0, 1)]
        }
        network.append({"number": number, "variants": variants})

    calendars = service_dates(archive)
    service_indices = {}
    pattern_indices = {}
    service_midnights = []
    stop_patterns = []
    timetable_groups = []
    for (route, direction, headsign, service, station_ids, offsets), starts in runs.items():
        if not calendars[service]:
            continue
        if service not in service_indices:
            service_indices[service] = len(service_midnights)
            service_midnights.append([
                int(datetime.combine(day, time(12), PARIS).timestamp()) - 43200 for day in sorted(calendars[service])
            ])
        pattern = station_ids, offsets
        if pattern not in pattern_indices:
            pattern_indices[pattern] = len(stop_patterns)
            stop_patterns.append([
                [station_indices[key], arrival, departure]
                for key, (arrival, departure) in zip(station_ids, offsets)
            ])
        timetable_groups.append([
            routes[route]["route_short_name"], direction, headsign, service_indices[service],
            pattern_indices[pattern], sorted(set(starts))
        ])
    return network, stations, board_lines, service_midnights, stop_patterns, timetable_groups


def format_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def format_rows(values):
    return "[\n" + "".join(f"    {format_json(value)},\n" for value in values) + "]"


def refresh(archive_path, rail_path, output):
    rail = json.loads(rail_path.read_text(encoding="utf-8"))
    with ZipFile(archive_path) as archive:
        network, stations, lines, midnights, patterns, groups = gtfs_network(archive, rail)
    build_rail_network(network, stations, rail)
    assets = {
        "MetroNetworkData.ts": f"export const metroNetwork = {format_json(network)};\n",
        "MetroDepartureData.ts": (
            f"export const boardStations = {format_rows(stations)};\n\n"
            "export const boardLines: Record<string, { id: string; color: string; directions: string[][] }> = "
            f"{format_json(lines)};\n"
        ),
        "MetroTimetableData.ts": (
            f"export const serviceMidnights: number[][] = {format_json(midnights)};\n\n"
            f"export const stopPatterns: number[][][] = {format_json(patterns)};\n\n"
            "export const timetableGroups: Array<[string, number, string, number, number, number[]]> = "
            f"{format_rows(groups)};\n"
        ),
    }
    output.mkdir(parents=True, exist_ok=True)
    for name, content in assets.items():
        temporary = output / f".{name}.tmp"
        temporary.write_text(content, encoding="utf-8")
        temporary.replace(output / name)
    final_day = datetime.fromtimestamp(max(map(max, midnights)), PARIS).date()
    print(f"{len(network)} lines, {len(stations)} stations, timetable through {final_day.isoformat()}.")


def download(url, destination):
    with urlopen(url, timeout=60) as response, destination.open("wb") as target:
        shutil.copyfileobj(response, target)
    return destination


def main():
    parser = argparse.ArgumentParser(description="Refresh Métro and RER geometry and timetables from Île-de-France Mobilités.")
    parser.add_argument("--gtfs", type=Path, help="Use a downloaded IDFM GTFS ZIP instead of fetching the current feed.")
    parser.add_argument("--rail", type=Path, help="Use an IDFM rail geometry JSON export instead of fetching the current network.")
    parser.add_argument("--output", type=Path, default=ASSETS, help="Directory for the generated Lens Studio TypeScript assets.")
    arguments = parser.parse_args()
    with TemporaryDirectory(prefix="metro-data-") as folder:
        root = Path(folder)
        archive = arguments.gtfs or download(GTFS_URL, root / "idfm.zip")
        rail = arguments.rail or download(RAIL_URL, root / "rail.json")
        refresh(archive, rail, arguments.output)


if __name__ == "__main__":
    main()

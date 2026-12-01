import { metroRoutes } from "./MetroRouteData";
import { metroNetwork } from "./MetroNetworkData";
import { matchesDestination, normalizeDestination, scheduledVisits } from "./MetroTimetable";
import { makeParisPanorama } from "./ParisPanoramaPreview";
import { Forecast, StopPlan, StopMotion, RunningProfile, makeStopPlan, retimeStop, sampleStop, selectTrainVisits } from "./MetroTrainTiming";

import { MetroDepartureBoard, BoardRow, BoardStation } from "./MetroDepartureBoard";
import { boardLines, boardStations } from "./MetroDepartureData";
import { makeMetroStationSign, MetroStationSign, updateMetroStationSign } from "./MetroStationSign";
import { MetroControlMenu, NetworkFilter } from "./MetroControlMenu";
import { MetroMapWindow, TerminusLabelSpec } from "./MetroMapWindow";

type Station = typeof boardStations[number];
type NetworkLine = typeof metroNetwork[number];
type ServiceVariant = NetworkLine["variants"][number];

type RouteStyle = {
    depth: number;
    rail: Material;
    radius: number;
    body: Material;
    gear: Material;
};

type RouteSection = {
    name: string;
    line: string;
    points: number[][];
    before?: number[];
    after?: number[];
    first: boolean;
    last: boolean;
    style: RouteStyle;
    baseColor: vec4;
    west: number;
    east: number;
    north: number;
    south: number;
    centerX: number;
    centerZ: number;
    object?: SceneObject;
    material?: Material;
    lastStreetFade: number;
};

type Track = {
    points: vec3[];
    lengths: number[];
    distance: number;
};

type Train = {
    object: SceneObject;
    style: RouteStyle;
    carSpacing: number;
    tailLength: number;
    cars: SceneObject[];
    reserve: SceneObject[];
    departing?: StopPlan;
    lastArrival: number;
    track: Track;
    line: string;
    number: string;
    stationId: string;
    direction: number;
    destination: string;
    viaStation?: number;
    profile: RunningProfile;
    stop: number;
    nextForecastRefresh: number;
    hasNext: boolean;
    forecasts: Forecast[];
    feedTime: number;
    plan?: StopPlan;
    phase?: string;
    start: number;
    end: number;
};

type DemoMovement = {
    train: Train;
    slot: "cars" | "reserve";
    motion: StopMotion;
};

type LocationFix = { latitude: number; longitude: number; yaw: number | null; accuracy?: number; timestamp?: number };
type LocationSource = ScriptComponent & {
    getLocation?: () => LocationFix | null;
    setPreviewOrigin?: (location: PreviewLocation, cameraPosition: vec3, worldToGeographic: quat) => void;
};

type PreviewLocation = { name: string; latitude: number; longitude: number; heading?: number };
type NearbyStationSign = { index: number; position: vec3; distance: number };

const eyeHeight = 165;
const previewOrigin = { latitude: 48.8661804, longitude: 2.3525054 };
const previewLocations: Record<string, PreviewLocation> = {
    reaumur: { ...previewOrigin, name: "Réaumur–Sébastopol", heading: 233.7 },
    halles: { name: "Les Halles", latitude: 48.86194, longitude: 2.34669 },
    eiffel: { name: "Champ de Mars–Tour Eiffel", latitude: 48.85518, longitude: 2.28929 }
};
const sebastopolEntrance = { latitude: 48.8661225, longitude: 2.3523324 };

function streetPosition(latitude: number, longitude: number, y: number): vec3 {
    const centimetersPerDegree = 11131950;
    const east = (longitude - previewOrigin.longitude) * centimetersPerDegree *
        Math.cos(previewOrigin.latitude * Math.PI / 180);
    const north = (latitude - previewOrigin.latitude) * centimetersPerDegree;
    return new vec3(east, y, -north);
}
const carCount = 5;
const assumedDwell = 20000;
const renderRadius = 175000;
const localPlatformSignHeight = 400;
const neighborSignCount = 4;
const calibrationStation = "73636";
const defaultProfile = { acceleration: 105, braking: 230, approachSpeed: 1050 };
const rerProfile = { acceleration: 92, braking: 215, approachSpeed: 1250 };

function isRer(number: string): boolean {
    return /^[A-E]$/.test(number);
}

function railLabel(number: string): string {
    return isRer(number) ? "RER " + number : "M" + number;
}
const service = {
    "3": { platform: [-84.05, 34.53], destinations: ["levallois", "gallieni"], profile: { acceleration: 90, braking: 225, approachSpeed: 1000 } },
    "4": { platform: [25.08, 55.02], destinations: ["bagneux", "clignancourt"], profile: { acceleration: 125, braking: 245, approachSpeed: 1125 } }
};

type SiriName = { value?: string };



type BoardFeed = { visits: Visit[]; received: number; nextRequest: number };

type Visit = {
    MonitoredVehicleJourney?: {
        LineRef?: SiriName;
        DestinationName?: SiriName[];
        OriginName?: SiriName[];
        FramedVehicleJourneyRef?: { DatedVehicleJourneyRef?: string | SiriName };
        MonitoredCall?: {
            DestinationDisplay?: SiriName[];
            ExpectedArrivalTime?: string;
            ExpectedDepartureTime?: string;
            AimedArrivalTime?: string;
            AimedDepartureTime?: string;
            ArrivalStatus?: string;
            DepartureStatus?: string;
            VehicleAtStop?: boolean;
        };
    };
};

@component
export class MetroVisualizer extends BaseScriptComponent {
    @input railMaterial!: Material;
    @input carBody!: RenderMesh;
    @input carMaterial!: Material;
    @input carRunningGear!: RenderMesh;
    @input panoramaMaterial!: Material;
    @input showPreviewPanorama: boolean = true;
    @input
    @widget(new ComboBoxWidget([
        new ComboBoxItem("Réaumur–Sébastopol", "reaumur"),
        new ComboBoxItem("Les Halles", "halles"),
        new ComboBoxItem("Champ de Mars–Tour Eiffel", "eiffel")
    ]))
    previewLocation: string = "reaumur";
    @input
    @label("Station Label Distance (m)")
    @widget(new SliderWidget(15, 500, 1))
    stationLabelDistanceMeters: number = 120;
    @input locationSource!: ScriptComponent;
    @input cameraObject!: SceneObject;
    @input departureBoard!: MetroDepartureBoard;
    @input
    @label("Demo Rush-Hour Traffic (Debug)")
    @hint("Runs with simulated arrivals. Turn off to enter your own Île-de-France Mobilités PRIM API token for live arrivals.")
    demoRushHour: boolean = true;
    @input
    @label("IDFM PRIM API KEY")
    @hint("For Métro and RER arrivals, sign in at prim.iledefrance-mobilites.fr. In your personal menu, open My authentication tokens, select API, and generate a token. Paste the token here.")
    @showIf("demoRushHour", false)
    primApiKey: string = "";

    private readonly preview = global.deviceInfoSystem.isEditor();
    private previewLocationName?: string;
    private anchored = false;
    private readonly trains: Train[] = [];
    private panorama?: SceneObject;
    private readonly stationSigns = new Map<string, MetroStationSign>();
    private readonly stationSignNeighbors = boardStations.map(() => new Set<number>());
    private readonly visibleStationSigns = new Set<string>();
    private stationSignPositions: vec3[][] = [];
    private primaryStationSign?: number;
    private nextStationSignSearch = 0;
    private readonly routeStyles = new Map<string, RouteStyle>();
    private readonly routeSections: RouteSection[] = [];
    private readonly activeSections = new Set<RouteSection>();
    private readonly lineStations = new Map<string, string>();
    private readonly platformsByStation = boardStations.map(() => new Map<string, vec3>());
    private readonly stationLocations = boardStations.map(station =>
        streetPosition(station.latitude, station.longitude, -eyeHeight));
    private readonly stationIndices = new Map(boardStations.map((station, index) => [station.id, index]));
    private readonly monitoringIds = new Map(boardStations.map(station => {
        const local = !station.rerStops.length || station.lines.some(line => !isRer(line)) ? [station.id] : [];
        return [station.id, [...new Set([...local, ...station.rerStops])]];
    }));
    private readonly timetableCache = new Map<string, { visits: Forecast[]; until: number }>();
    private nearestStations: Station[] = [];
    private nextCoverage = 0;
    private lastGpsTimestamp = 0;
    private mapRotation?: quat;
    private mapPosition?: vec3;
    private meshLength = 1;
    private readonly boardFeeds = new Map<string, BoardFeed>();
    private waitingForBoard = 0;
    private requestBudget = 10;
    private demoVisibleCars = new Set<SceneObject[]>();
    private budgetClock = Date.now();
    private quotaPauseUntil = 0;
    private map!: SceneObject;
    private networkFilter: NetworkFilter = "all";
    private controlMenu?: MetroControlMenu;
    private mapWindow?: MetroMapWindow;
    private worldMapPosition?: vec3;
    private worldMapRotation?: quat;
    private lastLocalViewer = vec3.zero();
    private readonly mapLineMeshes = new Map<string, { object: SceneObject; material: Material; color: vec4; lastAlpha: number }>();
    private mapBuildCursor = 0;

    onAwake(): void {
        this.createEvent("OnStartEvent").bind(() => this.start());
        this.createEvent("UpdateEvent").bind(() => this.update());
        if (this.preview) this.createEvent("LateUpdateEvent").bind(() => {
            if (this.map && this.previewLocationName !== this.previewLocation) this.setPreviewLocation();
        });
    }

    private start(): void {
        if (!this.railMaterial || !this.carBody || !this.carMaterial || !this.carRunningGear || !this.cameraObject) {
            print("Metro map: missing visual inputs.");
            return;
        }

        this.map = this.makeObject("Paris Underground Map", this.getSceneObject());
        const camera = this.cameraObject.getComponent("Component.Camera");
        if (camera) camera.far = Math.max(camera.far, 215000);
        this.map.enabled = false;
        const extent = this.carBody.aabbMax.sub(this.carBody.aabbMin);
        this.meshLength = Math.max(extent.z, extent.x);
        metroNetwork.forEach(line => this.prepareRoute(line));
        this.stationSignPositions = boardStations.map((station, index) => {
            if (station.id === calibrationStation) {
                return [streetPosition(sebastopolEntrance.latitude, sebastopolEntrance.longitude, -eyeHeight)];
            }
            const platforms = [...this.platformsByStation[index].values()];
            return platforms.length ? platforms : [this.stationLocations[index]];
        });
        print("Paris rail map: " + metroNetwork.length + " Métro and RER lines, " + boardStations.length + " stations.");
        this.departureBoard?.bindCamera(this.cameraObject);
        this.controlMenu = new MetroControlMenu(this.getSceneObject(), this.cameraObject, {
            onFilterChange: filter => this.applyNetworkFilter(filter),
            onRefreshTraffic: () => this.forceRefreshTraffic(),
            onToggleMapWindow: open => this.toggleMapWindow(open)
        });
        if (this.demoRushHour) this.controlMenu.setStatus("Demo Rush-Hour");
        this.mapWindow = new MetroMapWindow(
            this.getSceneObject(),
            this.cameraObject,
            this.railMaterial,
            () => {
                this.controlMenu?.setMapWindowOpen(false);
                this.toggleMapWindow(false);
            },
            filter => {
                this.controlMenu?.setFilterFromExternal(filter);
                this.applyNetworkFilter(filter);
            }
        );
        if (!this.preview) this.departureBoard?.setDepartures([], "Waiting for location");
        this.update();

        if (this.primApiKey.trim()) {
            const poll = this.createEvent("DelayedCallbackEvent");
            poll.bind(() => {
                this.refreshArrivals().then(() => poll.reset(5));
            });
            poll.reset(0);
        }
    }

    private prepareRoute(line: NetworkLine): void {
        const calibration = metroRoutes.find(route => route.number === line.number);
        const color = this.toColor(boardLines[line.number].color);
        const bodyColor = this.mixWithWhite(color, 0.34, 0.94);
        const body = this.carMaterial.clone();
        body.mainPass.baseColorFactor = bodyColor;
        body.mainPass.emissiveFactor = new vec3(bodyColor.x, bodyColor.y, bodyColor.z).uniformScale(0.035);
        body.mainPass.metallicFactor = 0;
        body.mainPass.roughnessFactor = 0.82;
        body.mainPass.blendMode = BlendMode.Normal;
        body.mainPass.twoSided = false;
        body.mainPass.depthTest = true;
        body.mainPass.depthWrite = true;
        const gear = this.tint(new vec4(color.x * 0.62, color.y * 0.62, color.z * 0.62, 0.9), BlendMode.Normal);
        gear.mainPass.depthTest = true;
        gear.mainPass.depthWrite = true;
        const regional = isRer(line.number);
        const style = {
            body, gear, depth: -eyeHeight - (calibration?.depth ?? (regional ? 1350 : 900)),
            radius: regional ? 78 : 60,
            rail: this.tint(this.mixWithWhite(color, 0.26, 0.88), BlendMode.Normal)
        };
        this.routeStyles.set(line.number, style);
        for (const variant of line.variants) {
            variant.stations.forEach((station, index) => {
                this.platformsByStation[station].set(line.number, this.project(variant.platforms[index], -eyeHeight));
                if (index > 0) {
                    const previous = variant.stations[index - 1];
                    this.stationSignNeighbors[station].add(previous);
                    this.stationSignNeighbors[previous].add(station);
                }
            });
        }

        const centerlines = calibration?.centerlines ?? line.centerlines;
        const railColor = this.mixWithWhite(color, 0.26, 0.88);
        centerlines.forEach((path, branch) => {
            let start = 0;
            let distance = 0;
            for (let end = 1; end < path.length; end++) {
                distance += Math.hypot(path[end][0] - path[end - 1][0], path[end][1] - path[end - 1][1]);
                if (distance < 280 && end < path.length - 1) continue;
                const points = path.slice(start, end + 1);
                const eastings = points.map(point => point[0] * 100);
                const northings = points.map(point => -point[1] * 100);
                const west = Math.min(...eastings);
                const east = Math.max(...eastings);
                const north = Math.min(...northings);
                const south = Math.max(...northings);
                const centerX = (west + east) * 0.5;
                const centerZ = (north + south) * 0.5;
                this.routeSections.push({
                    name: railLabel(line.number) + " Route " + (branch + 1) + " / " + start,
                    line: line.number,
                    points, style, baseColor: railColor,
                    before: path[start - 1], after: path[end + 1],
                    first: start === 0, last: end === path.length - 1,
                    west, east, north, south,
                    centerX, centerZ,
                    lastStreetFade: -1
                });
                start = end;
                distance = 0;
            }
        });
    }

    private lineLaneIndex(lineNumber: string): number {
        const order = ["1", "2", "3", "3bis", "4", "5", "6", "7", "7bis", "8", "9", "10", "11", "12", "13", "14", "A", "B", "C", "D", "E"];
        const idx = order.indexOf(lineNumber);
        return idx >= 0 ? idx : 0;
    }

    /**
     * Pre-warms ONE cached merged 6-sided tube mesh per Paris Métro/RER line (21 total).
     * Builds `maxCount` lines per call so startup warms them in the background (0 ms pause on first map open!).
     */
    private prewarmMergedMapNetwork(maxCount: number): void {
        let built = 0;
        while (this.mapBuildCursor < metroNetwork.length && built < maxCount) {
            const line = metroNetwork[this.mapBuildCursor++];
            const style = this.routeStyles.get(line.number);
            if (!style) continue;
            const laneIdx = this.lineLaneIndex(line.number);
            const laneShift = ((laneIdx % 5) - 2) * 1100;
            const laneY = -eyeHeight - 200 + (laneIdx % 7) * 65;
            const radius = isRer(line.number) ? 1600 : 1200;
            const branches = line.centerlines.map(path => {
                const raw = path.map(p => this.project(p, laneY));
                return this.offsetTrack(raw, laneShift).points;
            });
            const merged = this.buildMergedTubes(branches, radius, 6);
            const color = this.mixWithWhite(this.toColor(boardLines[line.number].color), 0.14, 0.96);
            const mat = this.railMaterial.clone();
            mat.mainPass.baseColor = new vec4(color.x, color.y, color.z, 0);
            mat.mainPass.blendMode = BlendMode.Normal;
            mat.mainPass.depthTest = true;
            mat.mainPass.depthWrite = false;
            const obj = this.mesh(railLabel(line.number) + " Full Map", merged, mat, 12 + (laneIdx % 3));
            obj.enabled = false;
            this.mapLineMeshes.set(line.number, { object: obj, material: mat, color, lastAlpha: -1 });
            built++;
        }
    }

    private buildMergedTubes(branches: vec3[][], radius: number, sides: number): RenderMesh {
        const builder = new MeshBuilder([{ name: "position", components: 3 }, { name: "normal", components: 3 }]);
        builder.indexType = MeshIndexType.UInt16;
        builder.topology = MeshTopology.Triangles;
        const vertices: number[] = [];
        const indices: number[] = [];

        for (const points of branches) {
            if (points.length < 2) continue;
            const baseVertex = vertices.length / 6;
            for (let ring = 0; ring < points.length; ring++) {
                const point = points[ring];
                const previous = points[ring - 1] ?? point;
                const next = points[ring + 1] ?? point;
                const delta = next.sub(previous);
                const forward = delta.length > 0.001 ? delta.normalize() : new vec3(0, 0, 1);
                const reference = Math.abs(forward.y) < 0.95 ? vec3.up() : new vec3(1, 0, 0);
                const side = reference.cross(forward).normalize();
                const up = forward.cross(side).normalize();
                for (let face = 0; face < sides; face++) {
                    const angle = face * Math.PI * 2 / sides;
                    const normal = side.uniformScale(Math.cos(angle)).add(up.uniformScale(Math.sin(angle)));
                    const vertex = point.add(normal.uniformScale(radius));
                    vertices.push(vertex.x, vertex.y, vertex.z, normal.x, normal.y, normal.z);
                    if (ring > 0) {
                        const a = baseVertex + (ring - 1) * sides + face;
                        const b = baseVertex + (ring - 1) * sides + (face + 1) % sides;
                        indices.push(a, b, a + sides, b, b + sides, a + sides);
                    }
                }
            }
        }
        builder.appendVerticesInterleaved(vertices);
        builder.appendIndices(indices);
        builder.updateMesh();
        return builder.getMesh();
    }

    private updateRouteSections(viewer: vec3): void {
        let created = 0;
        const maxPerPass = 12;
        for (const section of this.routeSections) {
            if (created >= maxPerPass) break;
            const x = Math.max(0, section.west - viewer.x, viewer.x - section.east);
            const z = Math.max(0, section.north - viewer.z, viewer.z - section.south);
            if (!section.object && Math.hypot(x, z) < renderRadius) {
                const points = this.smoothTrack(section.points.map(point => this.project(point, section.style.depth))).points;
                const before = section.before && this.project(section.before, section.style.depth);
                const after = section.after && this.project(section.after, section.style.depth);
                const sectionMat = this.tint(section.baseColor, BlendMode.Normal);
                section.material = sectionMat;
                section.object = this.mesh(section.name,
                    this.buildTube(points, section.style.radius, section.first, section.last, before, after, 10), sectionMat, 1);
                section.lastStreetFade = -1;
                this.activeSections.add(section);
                created++;
            }
        }
        if (created >= maxPerPass) this.nextCoverage = Date.now() + 80;

        for (const section of this.activeSections) {
            const x = Math.max(0, section.west - viewer.x, viewer.x - section.east);
            const z = Math.max(0, section.north - viewer.z, viewer.z - section.south);
            if (Math.hypot(x, z) <= renderRadius + 35000) continue;
            section.object?.destroy();
            section.object = undefined;
            section.material = undefined;
            section.lastStreetFade = -1;
            this.activeSections.delete(section);
        }
    }

    private updateSectionFades(viewer: vec3, morph: number): void {
        const streetFadeStart = 38000;
        const streetFadeEnd = 135000;
        const streetWeight = Math.max(0, 1 - morph * 2.2);
        const mapWeight = Math.max(0, Math.min(1, (morph - 0.15) * 1.45));

        for (const section of this.activeSections) {
            if (!section.object || !section.material) continue;
            const visibleByFilter = this.matchesFilter(section.line);
            const fade = visibleByFilter && streetWeight > 0.01
                ? this.horizonFade(Math.hypot(section.centerX - viewer.x, section.centerZ - viewer.z), streetFadeStart, streetFadeEnd) * streetWeight
                : 0;
            const enabled = fade > 0.015;
            if (section.object.enabled !== enabled) section.object.enabled = enabled;
            if (enabled && Math.abs(fade - section.lastStreetFade) > 0.015) {
                section.lastStreetFade = fade;
                const c = section.baseColor;
                section.material.mainPass.baseColor = new vec4(c.x, c.y, c.z, c.w * fade);
            }
        }

        // Only 21 cached line objects for ALL of Paris!
        for (const [lineNumber, entry] of this.mapLineMeshes) {
            const enabled = this.matchesFilter(lineNumber) && mapWeight > 0.015;
            if (entry.object.enabled !== enabled) entry.object.enabled = enabled;
            if (enabled && Math.abs(mapWeight - entry.lastAlpha) > 0.015) {
                entry.lastAlpha = mapWeight;
                const c = entry.color;
                entry.material.mainPass.baseColor = new vec4(c.x, c.y, c.z, c.w * mapWeight);
            }
        }
    }

    private horizonFade(distance: number, start: number, end: number): number {
        if (distance <= start) return 1;
        if (distance >= end) return 0;
        const t = (distance - start) / (end - start);
        return 1 - t * t * (3 - 2 * t);
    }

    private matchesFilter(lineNumber: string): boolean {
        if (this.networkFilter === "metro") return !isRer(lineNumber);
        if (this.networkFilter === "rer") return isRer(lineNumber);
        return true;
    }

    private applyNetworkFilter(filter: NetworkFilter): void {
        this.networkFilter = filter;
        this.departureBoard?.setFilterLabel(filter);
        this.mapWindow?.setFilterLabel(filter);
        this.nextStationSignSearch = 0;
        for (const [, sign] of this.stationSigns) sign.anchor.destroy();
        this.stationSigns.clear();
        this.visibleStationSigns.clear();
        if (this.mapWindow?.isOpen()) {
            this.mapWindow.setTerminusLabels(this.buildTerminusLabels(this.lastLocalViewer));
        }
        this.updateBoard(Date.now());
    }

    private toggleMapWindow(open: boolean): void {
        if (!this.mapWindow) return;
        this.mapWindow.setOpen(open, this.worldMapRotation);
        if (open) {
            this.prewarmMergedMapNetwork(metroNetwork.length);
        }
    }

    private forceRefreshTraffic(): void {
        if (this.demoRushHour) {
            this.controlMenu?.setStatus("Demo Rush-Hour");
            this.updateBoard(Date.now());
            return;
        }
        for (const feed of this.boardFeeds.values()) feed.nextRequest = 0;
        this.timetableCache.clear();
        const done = () => {
            const d = new Date();
            const hh = String(d.getHours()).padStart(2, "0");
            const mm = String(d.getMinutes()).padStart(2, "0");
            this.controlMenu?.setStatus(this.demoRushHour ? "Demo Rush-Hour" : "Updated " + hh + ":" + mm);
            this.updateBoard(Date.now());
        };
        if (this.primApiKey.trim()) {
            this.refreshArrivals().then(done);
        } else {
            done();
        }
    }

    private buildTerminusLabels(viewer: vec3): TerminusLabelSpec[] {
        const specs: Array<TerminusLabelSpec & { proximity: number }> = [];
        const maxRange = 220000;
        for (const line of metroNetwork) {
            if (!this.matchesFilter(line.number)) continue;
            const info = boardLines[line.number];
            if (!info) continue;
            const color = this.toColor(info.color);
            for (let dir = 0; dir < 2; dir++) {
                const variant = line.variants.find(v => v.direction === dir);
                if (!variant || !variant.platforms.length) continue;
                let closestDist = Infinity;
                let anchorPt: vec3 | undefined;
                for (let i = 0; i < variant.platforms.length; i++) {
                    const pt = this.project(variant.platforms[i], -eyeHeight);
                    const d = this.horizontalDistance(pt, viewer);
                    if (d < closestDist) {
                        closestDist = d;
                        anchorPt = pt;
                    }
                }
                if (closestDist > maxRange || !anchorPt) continue;
                const terminusPt = this.project(variant.platforms[variant.platforms.length - 1], -eyeHeight);
                specs.push({
                    line: line.number,
                    name: isRer(line.number) ? this.rerDestination(variant.destination) : this.shortDestination(variant.destination),
                    color,
                    anchorLocal: anchorPt,
                    terminusLocal: terminusPt,
                    proximity: closestDist
                });
            }
        }
        specs.sort((a, b) => a.proximity - b.proximity);
        return specs.slice(0, 10);
    }

    private project([east, north]: number[], y: number): vec3 {
        return new vec3(east * 100, y, -north * 100);
    }

    private updateCoverage(viewer: vec3, now: number): void {
        this.nextCoverage = now + 1400;
        this.updateRouteSections(viewer);
        const ranked = boardStations.map((station, index) => {
            let distance = Infinity;
            for (const platform of this.platformsByStation[index].values()) {
                const candidate = this.horizontalDistance(platform, viewer);
                distance = Math.min(distance, candidate);
            }
            return { station, index, distance };
        }).sort((a, b) => a.distance - b.distance);
        const rankedById = new Map(ranked.map(entry => [entry.station.id, entry]));
        this.nearestStations = ranked.slice(0, 8).filter(entry => entry.distance < 220000).map(entry => entry.station);

        const closestByLine = new Map<string, typeof ranked[number]>();
        for (const entry of ranked) {
            if (entry.distance > 155000) break;
            for (const [number, position] of this.platformsByStation[entry.index]) {
                const distance = this.horizontalDistance(position, viewer);
                if (distance < (closestByLine.get(number)?.distance ?? (isRer(number) ? 155000 : 105000))) {
                    closestByLine.set(number, { ...entry, distance });
                }
            }
        }
        for (const line of metroNetwork) {
            const closest = closestByLine.get(line.number);
            const currentId = this.lineStations.get(line.number);
            const current = currentId ? rankedById.get(currentId) : undefined;
            const platform = current && this.platformsByStation[current.index].get(line.number);
            const entry = current && platform && closest &&
                this.horizontalDistance(platform, viewer) < closest.distance + 6500 ? current : closest;
            if (entry?.station.id === currentId) continue;
            this.removeLineTrains(line.number);
            this.lineStations.delete(line.number);
            if (!entry) continue;
            this.lineStations.set(line.number, entry.station.id);
            this.createLineTrains(line, entry.station, entry.index);
        }
    }

    private updateStationSigns(local: vec3, viewer: vec3, now: number): void {
        if (now >= this.nextStationSignSearch) {
            this.nextStationSignSearch = now + 150;
            this.visibleStationSigns.clear();
            const radius = this.stationLabelDistanceMeters * 100;
            for (const entry of this.selectStationSigns(local, radius)) {
                const station = boardStations[entry.index];
                const filteredLines = station.lines.filter(num => this.matchesFilter(num));
                if (!filteredLines.length) continue;
                const sign = this.stationSigns.get(station.id);
                if (sign) {
                    const anchor = sign.anchor.getTransform();
                    if (this.horizontalDistance(local, anchor.getLocalPosition()) >= radius) {
                        anchor.setLocalPosition(entry.position);
                        sign.appear = 0;
                    }
                }
                this.showStationSign(station.id, station.name, entry.position, filteredLines);
            }
            const reaumur = boardStations[this.stationIndices.get(calibrationStation)!];
            for (const [number, calibration] of Object.entries(service)) {
                if (!this.matchesFilter(number)) continue;
                const position = this.project(calibration.platform, -eyeHeight);
                if (this.horizontalDistance(local, position) >= radius) continue;
                this.showStationSign(reaumur.id + ":" + number, reaumur.name, position, [number],
                    reaumur.name + " Line " + number + " Station Sign", localPlatformSignHeight);
            }
        }

        const delta = getDeltaTime();
        for (const [id, sign] of this.stationSigns) {
            if (!updateMetroStationSign(sign, viewer, this.visibleStationSigns.has(id), delta)) {
                sign.anchor.destroy();
                this.stationSigns.delete(id);
            }
        }
    }

    private showStationSign(id: string, name: string, position: vec3, lines: string[], objectName?: string,
        mastHeight?: number): void {
        this.visibleStationSigns.add(id);
        if (this.stationSigns.has(id)) return;
        const badges = lines.map(number => ({ number, color: this.toColor(boardLines[number].color) }));
        this.stationSigns.set(id, makeMetroStationSign(this.map, this.cameraObject.layer, this.railMaterial,
            position, badges, name, objectName, mastHeight));
    }

    private selectStationSigns(viewer: vec3, radius: number): NearbyStationSign[] {
        const nearby: NearbyStationSign[] = [];
        for (let index = 0; index < this.stationSignPositions.length; index++) {
            let distance = radius;
            let position: vec3 | undefined;
            for (const point of this.stationSignPositions[index]) {
                const current = this.horizontalDistance(point, viewer);
                if (current >= distance) continue;
                distance = current;
                position = point;
            }
            if (position) nearby.push({ index, position, distance });
        }
        nearby.sort((a, b) => a.distance - b.distance);
        const nearest = nearby[0];
        const previous = nearby.find(entry => entry.index === this.primaryStationSign);
        const primary = previous && previous.distance < nearest.distance + 1800 ? previous : nearest;
        this.primaryStationSign = primary?.index;
        if (!primary) return [];

        const neighbors = this.stationSignNeighbors[primary.index];
        const adjacent = nearby.filter(entry => entry.index !== primary.index && neighbors.has(entry.index));
        const otherNearby = nearby.filter(entry => entry.index !== primary.index && !neighbors.has(entry.index));
        return [primary, ...[...adjacent, ...otherNearby].slice(0, neighborSignCount)];
    }

    private horizontalDistance(a: vec3, b: vec3): number {
        return Math.hypot(a.x - b.x, a.z - b.z);
    }

    private removeLineTrains(number: string): void {
        for (let index = this.trains.length - 1; index >= 0; index--) {
            if (this.trains[index].number !== number) continue;
            this.trains[index].object.destroy();
            this.trains.splice(index, 1);
        }
    }

    private createLineTrains(line: NetworkLine, station: Station, index: number): void {
        const style = this.routeStyles.get(line.number)!;
        const variants = line.variants.filter(variant => variant.stations.includes(index));
        const calibration = station.id === calibrationStation && metroRoutes.find(route => route.number === line.number);
        const calibrated = service[line.number as keyof typeof service];
        const regional = isRer(line.number);
        for (const variant of variants) {
            const lane = calibrated?.destinations.findIndex(term => matchesDestination(variant.destination, [term])) ?? -1;
            const exact = calibration && lane >= 0 ? calibration.tracks[lane] : undefined;
            const stationIndex = variant.stations.indexOf(index);
            const platformPoint = exact ? calibrated.platform : variant.platforms[stationIndex];
            const platform = this.project(platformPoint, style.depth);
            const rawPath = exact ?? this.trackNearStation(line.segments, variant.links, platformPoint);
            const path = rawPath.map(point => this.project(point, style.depth));
            const siblings = variants.filter(candidate => candidate.direction === variant.direction &&
                candidate.destination === variant.destination);
            const viaStation = siblings.length > 1 ? variant.stations[0] : undefined;
            const center = this.smoothTrack(path);
            const track = exact ? center : this.offsetTrack(center.points, regional ? 205 : 165);
            const marker = this.closestDistance(track, platform);
            const hasNext = variant.stations.lastIndexOf(index) < variant.stations.length - 1;
            const profile = exact ? calibrated.profile : regional ? rerProfile : defaultProfile;
            this.createTrain(line.number, station.id, variant, track, marker, style, profile, hasNext, viaStation);
        }
    }

    private trackNearStation(segments: number[][][], links: number[], platform: number[]): number[][] {
        const path: number[][] = [];
        for (const link of links) {
            const segment = segments[Math.abs(link) - 1];
            const points = link < 0 ? segment.slice().reverse() : segment;
            path.push(...(path.length ? points.slice(1) : points));
        }
        const center = path.findIndex(point => point[0] === platform[0] && point[1] === platform[1]);
        if (center < 0) return path;
        let start = center;
        let end = center;
        let distance = 0;
        for (; start > 0 && distance < 2350; start--) {
            distance += Math.hypot(path[start][0] - path[start - 1][0], path[start][1] - path[start - 1][1]);
        }
        distance = 0;
        for (; end < path.length - 1 && distance < 2350; end++) {
            distance += Math.hypot(path[end][0] - path[end + 1][0], path[end][1] - path[end + 1][1]);
        }
        return path.slice(start, end + 1);
    }

    private offsetTrack(points: vec3[], distance: number): Track {
        const shifted = points.map((point, index) => {
            const previous = points[Math.max(0, index - 1)];
            const next = points[Math.min(points.length - 1, index + 1)];
            const tangent = next.sub(previous).normalize();
            return point.add(new vec3(-tangent.z, 0, tangent.x).uniformScale(distance));
        });
        return this.measureTrack(shifted);
    }

    private createTrain(number: string, stationId: string, variant: ServiceVariant, track: Track, marker: number,
        style: RouteStyle, profile: RunningProfile, hasNext: boolean, viaStation?: number): void {
        const carSpacing = isRer(number) ? 2140 : 1595;
        const tailLength = (carCount - 1) * carSpacing;
        if (track.distance <= tailLength + 100) return;
        const stop = Math.max(tailLength + 100, Math.min(track.distance - 100, marker + tailLength / 2));
        const object = this.makeObject(railLabel(number) + " to " + variant.destination, this.map);
        this.trains.push({
            object, style, cars: [], reserve: [], carSpacing, tailLength, track,
            line: boardLines[number].id, number, stationId, direction: variant.direction, destination: variant.destination,
            viaStation, profile, stop, start: Math.max(0, stop - 190000), end: Math.min(track.distance, stop + 175000),
            forecasts: [], feedTime: 0, nextForecastRefresh: 0, lastArrival: -Infinity, hasNext
        });
    }

    private makeTrainCars(train: Train, name: string): SceneObject[] {
        const units = (train.carSpacing - 45) / this.meshLength;
        const scale = new vec3(units, units, units);
        return Array.from({ length: carCount }, (_, index) => {
            const car = this.makeObject(name + " Car " + (index + 1), train.object);
            car.enabled = false;
            this.mesh("Body", this.carBody, train.style.body, 16, car).getTransform().setLocalScale(scale);
            this.mesh("Running Gear", this.carRunningGear, train.style.gear, 15, car).getTransform().setLocalScale(scale);
            return car;
        });
    }

    private alignMap(): void {
        if (this.preview) return;
        const location = (this.locationSource as LocationSource)?.getLocation?.();
        const timestamp = location?.timestamp ?? 0;
        if (location && timestamp > this.lastGpsTimestamp &&
            (location.accuracy ?? 0) <= 65 && (location.yaw !== null || this.mapRotation)) {
            if (location.yaw !== null) {
                const target = quat.fromEulerAngles(0, location.yaw, 0);
                this.mapRotation = this.mapRotation ? quat.slerp(this.mapRotation, target, 0.18) : target;
            }
            const rotation = this.mapRotation!;
            const geographic = streetPosition(location.latitude, location.longitude, 0);
            const camera = this.cameraObject.getTransform().getWorldPosition();
            this.mapPosition = camera.sub(rotation.multiplyVec3(geographic));
            this.lastGpsTimestamp = timestamp;
            if (!this.anchored) {
                const transform = this.map.getTransform();
                transform.setWorldRotation(rotation);
                transform.setWorldPosition(this.mapPosition);
                this.map.enabled = true;
                this.anchored = true;
            }
        }
        if (!this.mapRotation || !this.mapPosition) return;
        const transform = this.map.getTransform();
        const blend = 1 - Math.exp(-3 * Math.min(0.2, getDeltaTime()));
        const camera = this.cameraObject.getTransform().getWorldPosition();
        const rotation = transform.getWorldRotation();
        const point = transform.getInvertedWorldTransform().multiplyPoint(camera);
        const nextRotation = quat.slerp(rotation, this.mapRotation, blend);
        const stableOrigin = camera.sub(nextRotation.multiplyVec3(point));
        transform.setWorldRotation(nextRotation);
        transform.setWorldPosition(vec3.lerp(stableOrigin, this.mapPosition, blend));
    }

    private update(): void {
        if (!this.map) return;
        const now = Date.now();
        const delta = getDeltaTime();
        const viewer = this.cameraObject.getTransform().getWorldPosition();
        this.controlMenu?.update(delta);
        // Background pre-warm 2 map line meshes per frame right after start so first Map open is 0ms instant!
        if (this.anchored && this.mapBuildCursor < metroNetwork.length) this.prewarmMergedMapNetwork(2);
        const morph = this.mapWindow ? this.mapWindow.update(delta, this.lastLocalViewer, this.worldMapRotation) : 0;
        const mapActive = this.mapWindow?.isActive() ?? false;
        this.controlMenu?.setVisible(!mapActive);
        this.departureBoard?.setVisible(!mapActive);

        if (morph < 0.001) {
            this.alignMap();
            if (this.anchored) {
                const t = this.map.getTransform();
                this.worldMapPosition = t.getWorldPosition();
                this.worldMapRotation = t.getWorldRotation();
                t.setLocalScale(new vec3(1, 1, 1));
            }
        }
        if (!this.anchored) return;

        if (morph >= 0.001 && this.mapWindow && this.worldMapPosition && this.worldMapRotation) {
            const target = this.mapWindow.getTargetMapPose(this.lastLocalViewer);
            const t = this.map.getTransform();
            const panCenter = this.mapWindow.getPanCenter(this.lastLocalViewer);
            const s = Math.pow(target.scale, morph);
            const rot = quat.slerp(this.worldMapRotation, target.rotation, morph);
            const startCenter = this.worldMapPosition.add(this.worldMapRotation.multiplyVec3(panCenter));
            const targetCenter = target.position.add(target.rotation.multiplyVec3(panCenter.uniformScale(target.scale)));
            const currentCenter = vec3.lerp(startCenter, targetCenter, morph);
            const pos = currentCenter.sub(rot.multiplyVec3(panCenter.uniformScale(s)));
            t.setWorldPosition(pos);
            t.setWorldRotation(rot);
            t.setLocalScale(new vec3(s, s, s));
        }

        const local = morph < 0.001
            ? this.map.getTransform().getInvertedWorldTransform().multiplyPoint(viewer)
            : this.lastLocalViewer;
        if (morph < 0.001) this.lastLocalViewer = local;

        if (morph > 0.15) {
            if (this.panorama?.enabled) this.panorama.enabled = false;
        } else {
            this.updatePreviewPanorama(viewer, local);
        }

        if (morph < 0.05 && now >= this.nextCoverage) this.updateCoverage(local, now);
        this.updateSectionFades(local, morph);

        if (morph > 0.25) {
            for (const [, sign] of this.stationSigns) sign.anchor.enabled = false;
        } else {
            this.updateStationSigns(local, viewer, now);
        }

        if (now >= this.waitingForBoard) this.updateBoard(now);
        const demoMovements: DemoMovement[] = [];
        for (const train of this.trains) {
            const visible = this.matchesFilter(train.number);
            train.object.enabled = visible;
            if (!visible) continue;
            if (now >= train.nextForecastRefresh) this.refreshTrain(train, now);
            const motion = this.trainMotion(train, now);
            const phase = motion?.phase;
            if (phase !== train.phase) {
                train.phase = phase;
                if (phase === "dwell" || phase === "depart") {
                    print(railLabel(train.number) + " to " + train.destination + ": " + phase + " (" + train.plan?.forecast.source + ")");
                }
            }
            const departing = train.departing
                ? sampleStop(train.departing, train.stop, train.end + train.tailLength, now)
                : null;
            if (this.demoRushHour && morph < 0.35) {
                if (motion) demoMovements.push({ train, slot: "cars", motion });
                else this.drawTrain(train, "cars", null, local, morph);
                if (departing) demoMovements.push({ train, slot: "reserve", motion: departing });
                else this.drawTrain(train, "reserve", null, local, morph);
            } else {
                this.drawTrain(train, "cars", motion, local, morph);
                this.drawTrain(train, "reserve", departing, local, morph);
            }
            if (!departing) train.departing = undefined;
        }
        if (this.demoRushHour && morph < 0.35) this.drawSeparatedDemoTrains(demoMovements, local, morph);
        else this.demoVisibleCars.clear();
    }

    private setPreviewLocation(): void {
        const location = previewLocations[this.previewLocation] ?? previewLocations.reaumur;
        const pose = this.cameraObject.getTransform();
        const cameraPosition = pose.getWorldPosition();
        let yaw = 0;
        if (location.heading !== undefined) {
            const forward = pose.getWorldRotation().multiplyVec3(new vec3(0, 0, -1));
            if (Math.hypot(forward.x, forward.z) < 0.3) return;
            yaw = location.heading * Math.PI / 180 - Math.atan2(forward.x, -forward.z);
        }
        const transform = this.map.getTransform();
        const rotation = quat.fromEulerAngles(0, yaw, 0);
        const projected = streetPosition(location.latitude, location.longitude, 0);
        transform.setWorldRotation(rotation);
        transform.setWorldPosition(cameraPosition.sub(rotation.multiplyVec3(projected)));
        transform.setLocalScale(new vec3(1, 1, 1));
        this.worldMapRotation = rotation;
        this.worldMapPosition = transform.getWorldPosition();
        (this.locationSource as LocationSource)?.setPreviewOrigin?.(
            location, cameraPosition, quat.fromEulerAngles(0, -yaw, 0)
        );
        this.previewLocationName = this.previewLocation;
        this.anchored = true;
        this.map.enabled = true;
        this.nextCoverage = 0;
        this.nextStationSignSearch = 0;
        this.primaryStationSign = undefined;
        this.waitingForBoard = 0;
        print("Paris Preview | " + location.name + " (" + location.latitude + ", " + location.longitude + ")");
    }

    private updatePreviewPanorama(viewer: vec3, local: vec3): void {
        if (!this.preview) return;
        if (this.previewLocation !== "reaumur" || !this.showPreviewPanorama ||
            !this.panoramaMaterial || Math.hypot(local.x, local.z) > 15000) {
            if (this.panorama?.enabled) this.panorama.enabled = false;
            return;
        }
        if (!this.panorama) this.panorama = makeParisPanorama(this.map, this.cameraObject.layer, this.panoramaMaterial);
        if (!this.panorama.enabled) this.panorama.enabled = true;
        this.panorama.getTransform().setWorldPosition(viewer);
    }

    private drawSeparatedDemoTrains(movements: DemoMovement[], viewer: vec3, morph: number): void {
        const clearance = 315;
        const occupied = new Map<string, vec3[]>();
        const lanes = new Set<string>();
        const visible = new Set<SceneObject[]>();
        const ranked = movements.map(movement => {
            const { train, slot, motion } = movement;
            const distance = Math.max(0, Math.min(train.track.distance, motion.distance - train.tailLength / 2));
            const { point } = this.sample(train.track, distance);
            const continuity = this.demoVisibleCars.has(train[slot]) ? 1500 : 0;
            return { movement, priority: this.horizontalDistance(point, viewer) - continuity };
        }).sort((a, b) => a.priority - b.priority);
        for (const { movement: { train, slot, motion } } of ranked) {
            const lane = train.number + ":" + train.direction;
            if (lanes.has(lane)) {
                this.drawTrain(train, slot, null, viewer, morph);
                continue;
            }
            const footprint: vec3[] = [];
            for (let car = 0; car < carCount; car++) {
                const center = motion.distance - car * train.carSpacing;
                if (center <= train.start || center >= train.end) continue;
                for (let offset = -train.carSpacing * 0.45; offset <= train.carSpacing * 0.45; offset += 235) {
                    const distance = Math.max(0, Math.min(train.track.distance, center + offset));
                    const { point } = this.sample(train.track, distance);
                    if (this.horizontalDistance(point, viewer) < 135000) footprint.push(point);
                }
            }

            const overlaps = footprint.some(point => {
                const x = Math.floor(point.x / clearance);
                const z = Math.floor(point.z / clearance);
                for (let dx = -1; dx <= 1; dx++) {
                    for (let dz = -1; dz <= 1; dz++) {
                        if (occupied.get((x + dx) + ":" + (z + dz))?.some(other =>
                            this.horizontalDistance(point, other) < clearance)) return true;
                    }
                }
                return false;
            });
            this.drawTrain(train, slot, overlaps ? null : motion, viewer, morph);
            if (overlaps || footprint.length === 0) continue;
            lanes.add(lane);
            visible.add(train[slot]);
            for (const point of footprint) {
                const key = Math.floor(point.x / clearance) + ":" + Math.floor(point.z / clearance);
                const cell = occupied.get(key);
                if (cell) cell.push(point);
                else occupied.set(key, [point]);
            }
        }
        this.demoVisibleCars = visible;
    }

    private drawTrain(train: Train, slot: "cars" | "reserve", motion: StopMotion | null, viewerLocal: vec3, morph: number): void {
        if (motion && !train[slot].length) train[slot] = this.makeTrainCars(train, slot === "cars" ? "Train" : "Previous Train");
        const inMapMode = morph >= 0.35;
        const zoom = this.mapWindow?.getZoom() ?? 1;
        const zoomComp = 1 / Math.sqrt(Math.max(0.22, zoom));

        if (inMapMode) {
            // In 3D Map mode: show 1 bold hero car (~2/3 full train length) riding dead-center on its colored line,
            // strictly behind the GPU depth mask AND culled outside the viewport!
            const laneIdx = this.lineLaneIndex(train.number);
            const laneShift = ((laneIdx % 5) - 2) * 1100;
            const laneY = -eyeHeight - 200 + (laneIdx % 7) * 65 + 220;
            train[slot].forEach((car, index) => {
                if (index > 0 || motion === null) {
                    car.enabled = false;
                    return;
                }
                const centerDist = motion.distance - train.tailLength * 0.4;
                const fromEdge = Math.min(centerDist - train.start, train.end - centerDist);
                const reveal = Math.min(1, fromEdge / 780);
                if (reveal <= 0.02) {
                    car.enabled = false;
                    return;
                }
                const { point, direction } = this.sample(train.track, centerDist);
                const right = new vec3(-direction.z, 0, direction.x);
                const mapPos = new vec3(point.x + right.x * laneShift, laneY, point.z + right.z * laneShift);
                // Strict viewport cull so NO train car can ever appear outside the map window!
                if (this.mapWindow && !this.mapWindow.isPointInsideViewport(mapPos, viewerLocal)) {
                    car.enabled = false;
                    return;
                }
                car.enabled = true;
                const transform = car.getTransform();
                transform.setLocalPosition(mapPos);
                transform.setLocalRotation(quat.lookAt(direction, vec3.up()));
                const w = reveal * 2.8 * zoomComp;
                const len = reveal * 4.8 * zoomComp;
                transform.setLocalScale(new vec3(w, w, len));
            });
            return;
        }

        train[slot].forEach((car, index) => {
            const routeDistance = (motion?.distance ?? train.start) - index * train.carSpacing;
            const fromEdge = Math.min(routeDistance - train.start, train.end - routeDistance);
            if (motion === null || fromEdge <= 0) {
                car.enabled = false;
                return;
            }
            const { point, direction } = this.sample(train.track, routeDistance);
            const distFade = this.horizonFade(this.horizontalDistance(point, viewerLocal), 38000, 135000);
            const reveal = Math.min(1, fromEdge / 780) * distFade;
            car.enabled = reveal > 0.02;
            if (!car.enabled) return;
            const transform = car.getTransform();
            transform.setLocalPosition(point.add(new vec3(0, 21, 0)));
            transform.setLocalRotation(quat.lookAt(direction, vec3.up()));
            transform.setLocalScale(new vec3(reveal, reveal, reveal));
        });
    }

    private trainMotion(train: Train, now: number): StopMotion | null {
        const exit = train.end + train.tailLength;
        const active = train.plan;
        const hasForecasts = now - train.feedTime < 225000 && train.feedTime > 0;
        const selection = hasForecasts ? selectTrainVisits(train.forecasts, now, train.lastArrival) : undefined;
        const next = selection?.next;

        if (active && now >= active.enter) {
            const motion = sampleStop(active, train.stop, exit, now);
            if (motion?.phase === "depart" && !train.departing && hasForecasts) {
                const following = selectTrainVisits(train.forecasts, now, active.forecast.arrival).next;
                if (following) {
                    const candidate = makeStopPlan(following, train.start, train.stop, now, train.profile);
                    if (now >= candidate.enter) {
                        train.departing = active;
                        [train.cars, train.reserve] = [train.reserve, train.cars];
                        train.lastArrival = active.forecast.arrival;
                        train.plan = candidate;
                        train.phase = undefined;
                        return sampleStop(candidate, train.stop, exit, now);
                    }
                }
            }
            if (motion) return motion;
            train.lastArrival = Math.max(train.lastArrival, active.forecast.arrival);
            train.plan = undefined;
        }

        if (next && next.arrival > train.lastArrival + 15000) {
            train.plan = makeStopPlan(next, train.start, train.stop, now, train.profile);
            if (!active && !train.departing && selection?.leaving) {
                train.departing = makeStopPlan(selection.leaving, train.start, train.stop, now, train.profile);
            }
        } else {
            if (!active && !train.departing && selection?.leaving &&
                selection.leaving.arrival > train.lastArrival) {
                train.departing = makeStopPlan(selection.leaving, train.start, train.stop, now, train.profile);
                train.lastArrival = selection.leaving.arrival;
            }
            return null;
        }

        return sampleStop(train.plan, train.stop, exit, now);
    }

    private closestDistance(track: Track, point: vec3): number {
        let distance = 0;
        let best = Infinity;
        for (let i = 1; i < track.points.length; i++) {
            const a = track.points[i - 1];
            const segment = track.points[i].sub(a);
            const squared = segment.dot(segment);
            if (squared < 0.0001) continue;
            const t = Math.max(0, Math.min(1, point.sub(a).dot(segment) / squared));
            const error = point.distance(a.add(segment.uniformScale(t)));
            if (error < best) {
                best = error;
                distance = track.lengths[i - 1] + t * (track.lengths[i] - track.lengths[i - 1]);
            }
        }
        return distance;
    }

    private smoothTrack(points: vec3[]): Track {
        const sampled: vec3[] = [points[0]];

        for (let index = 1; index < points.length - 1; index++) {
            const previous = points[index - 1];
            const corner = points[index];
            const next = points[index + 1];
            const trim = Math.min(260, previous.distance(corner) * 0.2, next.distance(corner) * 0.2);
            const a = corner.add(previous.sub(corner).normalize().uniformScale(trim));
            const b = corner.add(next.sub(corner).normalize().uniformScale(trim));
            for (let step = 0; step <= 6; step++) {
                const t = step / 6;
                sampled.push(vec3.lerp(vec3.lerp(a, corner, t), vec3.lerp(corner, b, t), t));
            }
        }
        sampled.push(points[points.length - 1]);

        return this.measureTrack(sampled.filter((point, index) => index === 0 || point.distance(sampled[index - 1]) > 0.01));
    }

    private measureTrack(points: vec3[]): Track {
        const lengths = [0];
        for (let index = 1; index < points.length; index++) {
            lengths.push(lengths[index - 1] + points[index].distance(points[index - 1]));
        }
        return { points, lengths, distance: lengths[lengths.length - 1] };
    }

    private sample(track: Track, distance: number): { point: vec3; direction: vec3 } {
        let low = 1;
        let high = track.lengths.length - 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (track.lengths[middle] <= distance) low = middle + 1;
            else high = middle;
        }
        const upper = low;
        const a = track.points[upper - 1];
        const b = track.points[upper];
        const t = (distance - track.lengths[upper - 1]) / (track.lengths[upper] - track.lengths[upper - 1]);
        const direction = track.points[Math.min(upper + 1, track.points.length - 1)]
            .sub(track.points[Math.max(0, upper - 2)]).normalize();
        return { point: vec3.lerp(a, b, t), direction };
    }

    private buildTube(points: vec3[], radius: number, capStart: boolean, capEnd: boolean, before?: vec3,
        after?: vec3, sides = 12): RenderMesh {
        const builder = new MeshBuilder([{ name: "position", components: 3 }, { name: "normal", components: 3 }]);
        builder.indexType = MeshIndexType.UInt16;
        builder.topology = MeshTopology.Triangles;
        const vertices: number[] = [];
        const indices: number[] = [];

        points.forEach((point, ring) => {
            const previous = points[ring - 1] ?? before ?? point;
            const next = points[ring + 1] ?? after ?? point;
            const forward = next.sub(previous).normalize();
            const reference = Math.abs(forward.y) < 0.95 ? vec3.up() : new vec3(1, 0, 0);
            const side = reference.cross(forward).normalize();
            const up = forward.cross(side).normalize();
            for (let face = 0; face < sides; face++) {
                const angle = face * Math.PI * 2 / sides;
                const normal = side.uniformScale(Math.cos(angle)).add(up.uniformScale(Math.sin(angle)));
                const vertex = point.add(normal.uniformScale(radius));
                vertices.push(vertex.x, vertex.y, vertex.z, normal.x, normal.y, normal.z);

                if (ring > 0) {
                    const a = (ring - 1) * sides + face;
                    const b = (ring - 1) * sides + (face + 1) % sides;
                    indices.push(a, b, a + sides, b, b + sides, a + sides);
                }
            }
        });

        for (const index of [capStart ? 0 : -1, capEnd ? points.length - 1 : -1]) {
            if (index === -1) continue;
            const origin = points[index];
            const next = points[index === 0 ? 1 : index - 1];
            const normal = origin.sub(next).normalize();
            const cap = vertices.length / 6;
            vertices.push(origin.x, origin.y, origin.z, normal.x, normal.y, normal.z);
            for (let side = 0; side < sides; side++) {
                const a = index * sides + side;
                const b = index * sides + (side + 1) % sides;
                if (index === 0) indices.push(cap, b, a);
                else indices.push(cap, a, b);
            }
        }

        builder.appendVerticesInterleaved(vertices);
        builder.appendIndices(indices);
        builder.updateMesh();
        return builder.getMesh();
    }

    private makeObject(name: string, parent: SceneObject): SceneObject {
        const object = global.scene.createSceneObject(name);
        object.setParent(parent);
        object.layer = this.cameraObject.layer;
        return object;
    }

    private mesh(name: string, mesh: RenderMesh, material: Material, renderOrder: number, parent = this.map): SceneObject {
        const object = this.makeObject(name, parent);
        const visual = object.createComponent("Component.RenderMeshVisual");
        visual.mesh = mesh;
        visual.mainMaterial = material;
        visual.renderOrder = renderOrder;
        return object;
    }

    private toColor(hex: string): vec4 {
        const value = parseInt(hex, 16);
        return new vec4((value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1);
    }

    private mixWithWhite(color: vec4, amount: number, alpha: number): vec4 {
        return new vec4(color.x + (1 - color.x) * amount, color.y + (1 - color.y) * amount,
            color.z + (1 - color.z) * amount, alpha);
    }

    private tint(color: vec4, blend: BlendMode): Material {
        const material = this.railMaterial.clone();
        material.mainPass.baseColor = color;
        material.mainPass.blendMode = blend;
        material.mainPass.depthTest = false;
        material.mainPass.depthWrite = false;
        return material;
    }

    private activeFeed(id: string, now: number): BoardFeed | undefined {
        if (this.demoRushHour) return undefined;
        const current = (this.monitoringIds.get(id) ?? [id]).flatMap(ref => {
            const feed = this.boardFeeds.get(ref);
            return feed && now - feed.received < 225000 ? [feed] : [];
        });
        if (!current.length) return undefined;
        if (current.length === 1) return current[0];
        return {
            visits: current.flatMap(feed => feed.visits),
            received: Math.max(...current.map(feed => feed.received)),
            nextRequest: Math.min(...current.map(feed => feed.nextRequest))
        };
    }

    private getTimetable(id: string, number: string, direction: number, now: number, destination?: string,
        viaStation?: number): Forecast[] {
        if (this.demoRushHour) {
            return this.demoForecasts(id, number, direction, now, destination);
        }
        const key = [id, number, direction, destination ?? "", viaStation ?? ""].join(":");
        const cached = this.timetableCache.get(key);
        if (cached && cached.until > now) return cached.visits;
        if (this.timetableCache.size >= 180) {
            for (const [entry, value] of this.timetableCache) {
                if (value.until <= now) this.timetableCache.delete(entry);
            }
        }
        const visits = scheduledVisits(id, number, direction, now, destination, viaStation);
        this.timetableCache.set(key, { visits, until: now + 12000 });
        return visits;
    }

    /**
     * Generates rush-hour train forecasts synchronized between
     * 3D trains and the right-hand Schedule board — ideal for late-night testing or offline hackathon demos.
     */
    private demoForecasts(id: string, number: string, direction: number, now: number, destination?: string): Forecast[] {
        const seedStr = id + ":" + number + ":" + direction + ":" + (destination ?? "");
        let hash = 0;
        for (let i = 0; i < seedStr.length; i++) hash = ((hash * 31) + seedStr.charCodeAt(i)) | 0;
        const absHash = Math.abs(hash);
        const headway = isRer(number) ? 116000 + (absHash % 24000) : 81000 + (absHash % 17000);
        const phase = absHash % headway;
        const dwell = 14000;
        const firstCycle = Math.floor((now - phase) / headway) * headway + phase;
        const fallbackDest = destination ?? boardLines[number]?.directions?.[direction]?.[0] ?? "";

        const visits: Forecast[] = [];
        for (let k = -1; k <= 3; k++) {
            const arrival = firstCycle + k * headway;
            const departure = arrival + dwell;
            if (departure < now - 25000) continue;
            const atPlatform = now >= arrival && now <= departure;
            visits.push({
                id: "demo:" + number + ":" + direction + ":" + arrival,
                arrival,
                departure,
                atPlatform,
                destination: fallbackDest,
                reportedTime: arrival,
                source: "demo"
            });
        }
        return visits;
    }

    private updateBoard(now: number): void {
        this.waitingForBoard = now + 1000;
        if (!this.departureBoard) return;
        const display: BoardStation[] = this.nearestStations.map(station => {
            const feed = this.activeFeed(station.id, now);
            const index = this.stationIndices.get(station.id)!;
            const rows = station.lines.filter(num => this.matchesFilter(num)).flatMap(number => {
                const line = boardLines[number];
                if (isRer(number)) return this.rerBoardRows(station.id, number, now, feed);
                const network = metroNetwork.find(item => item.number === number)!;
                const destinations = line.directions.map((terms, direction) => {
                    const variants = network.variants.filter(variant => variant.direction === direction);
                    const branchNames = new Set(variants.map(variant => variant.destination));
                    const serving = new Set(variants.filter(variant => variant.stations.includes(index))
                        .map(variant => variant.destination));
                    if (!serving.size) return [];
                    return branchNames.size > 1 ? [...serving].map(destination => [destination]) : [terms];
                });
                const count = Math.max(destinations[0].length, destinations[1].length);
                return Array.from({ length: count }, (_, row) => {
                    const directions: [string, string] = ["", ""];
                    const times: [string, string] = ["", ""];
                    for (let direction = 0; direction < 2; direction++) {
                        const terms = destinations[direction][row];
                        if (!terms?.length) continue;
                        directions[direction] = this.shortDestination(terms[0]);
                        const fresh = feed?.visits.flatMap(visit => this.readForecast(visit, line.id, terms, feed.received)) ?? [];
                        const upcoming = fresh.filter(forecast => forecast.departure >= now);
                        const filter = terms.length === 1 && network.variants.some(variant => variant.direction === direction &&
                            variant.destination === terms[0]) ? terms[0] : undefined;
                        const ordered = (upcoming.length ? upcoming :
                            this.getTimetable(station.id, number, direction, now, filter).filter(forecast => forecast.departure >= now))
                            .sort((a, b) => Number(b.atPlatform) - Number(a.atPlatform) || a.arrival - b.arrival);
                        const first = ordered[0];
                        const second = ordered.find(forecast => first && (forecast.id && first.id
                            ? forecast.id !== first.id : Math.abs(forecast.arrival - first.arrival) > 10000));
                        times[direction] = this.formatTime(first, now) + "  ·  " + this.formatTime(second, now);
                    }
                    return { line: number, color: line.color, directions, times };
                });
            });
            return { id: station.id, name: station.name, rows };
        }).filter(station => station.rows.length > 0);
        this.departureBoard.setDepartures(display, "No nearby rail stations");
    }

    private rerBoardRows(id: string, number: string, now: number, feed?: BoardFeed): BoardRow[] {
        const line = boardLines[number];
        const index = this.stationIndices.get(id)!;
        const stationName = normalizeDestination(boardStations[index].name);
        const names = [...new Set(line.directions.flat())];
        const route = metroNetwork.find(item => item.number === number)!;
        const departing = route.variants.filter(variant =>
            variant.stations.includes(index) && variant.stations[variant.stations.length - 1] !== index);
        const openTrains: Forecast[][] = [[], []];
        const upcoming = feed?.visits.flatMap(visit => this.readForecast(visit, line.id, names, feed.received)) ?? [];
        for (const forecast of upcoming) {
            if (forecast.departure < now || normalizeDestination(forecast.destination ?? "") === stationName) continue;
            const local = [...new Set(departing.filter(variant => variant.destination === forecast.destination)
                .map(variant => variant.direction))];
            const directions = local.length ? local : [0, 1].filter(direction =>
                line.directions[direction].includes(forecast.destination ?? ""));
            if (!directions.length) continue;
            const gap = (direction: number) => Math.min(...this.getTimetable(id, number, direction,
                now, forecast.destination).map(visit => Math.abs(visit.arrival - forecast.arrival)));
            const direction = directions.length === 1 || gap(directions[0]) <= gap(directions[1])
                ? directions[0] : directions[1];
            openTrains[direction].push(forecast);
        }
        const next = openTrains.map((incoming, direction) => {
            const current = incoming.filter((forecast, index) => incoming.findIndex(candidate => forecast.id
                ? candidate.id === forecast.id
                : candidate.destination === forecast.destination && Math.abs(candidate.arrival - forecast.arrival) < 10000) === index);
            const fallback = current.length >= 2 ? [] : this.getTimetable(id, number, direction, now)
                .filter(forecast => forecast.departure >= now &&
                    normalizeDestination(forecast.destination ?? "") !== stationName &&
                    !current.some(live => Math.abs(live.arrival - forecast.arrival) < 45000));
            return [...current, ...fallback]
                .sort((a, b) => Number(b.atPlatform) - Number(a.atPlatform) || a.arrival - b.arrival);
        });
        const departure = (index: number): { directions: [string, string]; times: [string, string] } => {
            const first = next[0][index];
            const second = next[1][index];
            return {
                directions: [this.rerDestination(first?.destination), this.rerDestination(second?.destination)],
                times: [this.formatTime(first, now), this.formatTime(second, now)]
            };
        };
        return [{ line: number, color: line.color, regional: true, ...departure(0), next: departure(1) }];
    }

    private rerDestination(value?: string): string {
        return (value ?? "").replace(/^Aéroport CDG.*2.+$/, "CDG Airport T2")
            .replace(/^Aéroport CDG.*(1|3).*$/, "CDG Airport T1 / T3")
            .replace("Saint-Quentin en Yvelines - Montigny-le-Bretonneux", "Saint-Quentin-en-Yvelines")
            .replace("Stade de France Saint-Denis", "Stade de France")
            .replace(/^Saint-Germain-en-Laye$/, "St-Germain-en-Laye")
            .replace(/^Saint-Rémy-lès-Chevreuse$/, "St-Rémy-lès-Chevreuse")
            .replace("Versailles Château Rive Gauche", "Versailles Château")
            .replace("Marne-la-Vallée - Chessy", "Marne-la-Vallée");
    }

    private shortDestination(name: string): string {
        return name.replace("Saint-Denis - Université", "St-Denis Université")
            .replace("Saint-Denis - Pleyel", "St-Denis Pleyel")
            .replace(/ - .+$/, "").replace(/^Porte de /, "Pte de ")
            .replace("Asnières", "Les Courtilles").replace("Boulogne Pont de Saint-Cloud", "Boulogne–St-Cloud")
            .replace("Charles de Gaulle", "Charles de Gaulle–Étoile").replace("Châtillon", "Châtillon–Montrouge");
    }

    private formatTime(forecast: Forecast | undefined, now: number): string {
        if (!forecast) return "—";
        if (forecast.atPlatform) return "Now";
        const seconds = Math.max(0, Math.ceil(((forecast.reportedTime ?? forecast.arrival) - now) / 1000));
        if (seconds === 0) return "Due";
        const prefix = forecast.source === "scheduled" ? "~" : "";
        return prefix + (seconds < 60 ? seconds + " s" : Math.ceil(seconds / 60) + " min");
    }

    private async refreshArrivals(): Promise<void> {
        const apiKey = this.primApiKey.trim();
        if (this.demoRushHour || !apiKey) return;
        const now = Date.now();
        if (now < this.quotaPauseUntil) return;
        this.requestBudget = Math.min(10, this.requestBudget + (now - this.budgetClock) / 90000);
        this.budgetClock = now;
        const visibleStations = this.departureBoard?.visibleStationIds() ?? this.nearestStations.slice(0, 2).map(station => station.id);
        const stations = [...new Set([
            ...this.nearestStations.slice(0, 2).map(station => station.id),
            ...visibleStations,
            ...this.lineStations.values()
        ])];
        const requests = [...new Set(stations.flatMap(id => this.monitoringIds.get(id) ?? [id]))];
        const primary = new Set(stations.slice(0, 2).flatMap(id => this.monitoringIds.get(id) ?? [id]));
        const priority = new Map(requests.map(id => [id, primary.has(id) ? 50000 : 0]));
        const rank = (id: string) => (this.boardFeeds.get(id)?.nextRequest ?? 0) - (priority.get(id) ?? 0);
        requests.sort((a, b) => rank(a) - rank(b));
        for (const id of requests) {
            const feed = this.boardFeeds.get(id);
            if (this.demoRushHour || this.primApiKey.trim() !== apiKey ||
                this.requestBudget < 1 || Date.now() < this.quotaPauseUntil) return;
            if (feed && feed.nextRequest > now) continue;
            this.requestBudget -= 1;
            await this.refreshStation(id, now, apiKey, feed);
        }
    }

    private async refreshStation(id: string, now: number, apiKey: string, previous?: BoardFeed): Promise<void> {
        const feed = previous ?? { visits: [], received: 0, nextRequest: 0 };
        feed.nextRequest = now + 100000;
        this.boardFeeds.set(id, feed);
        try {
            const station = encodeURIComponent("STIF:StopArea:SP:" + id + ":");
            const internet: InternetModule = require("LensStudio:InternetModule");
            const response = await internet.fetch(
                "https://prim.iledefrance-mobilites.fr/marketplace/stop-monitoring?MonitoringRef=" + station,
                { method: "GET", headers: { apikey: apiKey } }
            );
            if (response.status !== 200) {
                if (response.status === 429) this.quotaPauseUntil = now + 900000;
                print("PRIM " + id + ": HTTP " + response.status);
                return;
            }

            const payload = await response.json();
            const deliveries = payload.Siri?.ServiceDelivery?.StopMonitoringDelivery ?? [];
            const visits: Visit[] = deliveries.flatMap((delivery: { MonitoredStopVisit?: Visit[] }) => delivery.MonitoredStopVisit ?? []);
            const railIds = new Set(Object.values(boardLines).map(line => line.id));
            const railVisits = visits.filter(visit => {
                const line = visit.MonitoredVehicleJourney?.LineRef?.value?.split(":").find(value => /^C[0-9]+$/.test(value));
                return !!line && railIds.has(line);
            });
            feed.visits = railVisits;
            feed.received = Date.now();
            const soon = railVisits.some(visit => {
                const call = visit.MonitoredVehicleJourney?.MonitoredCall;
                const eta = Date.parse(call?.ExpectedArrivalTime ?? call?.ExpectedDepartureTime ?? "");
                return call?.VehicleAtStop === true || (eta >= feed.received && eta - feed.received < 90000);
            });
            feed.nextRequest = feed.received + (soon ? 25000 : 100000);
            for (const train of this.trains) {
                if (this.monitoringIds.get(train.stationId)?.includes(id)) this.refreshTrain(train, feed.received);
            }
            this.updateBoard(feed.received);
            const numbers = Object.keys(boardLines).filter(number => railVisits.some(visit =>
                visit.MonitoredVehicleJourney?.LineRef?.value?.includes(":" + boardLines[number].id + ":")));
            print("PRIM " + id + ": " + railVisits.length + " rail forecasts (" +
                numbers.map(railLabel).join(", ") + ")");

        } catch {
            print("PRIM " + id + ": request unavailable");
        }
    }

    private refreshTrain(train: Train, now: number): void {
        train.nextForecastRefresh = now + 12000;
        const feed = this.activeFeed(train.stationId, now);
        const fresh = feed?.visits.flatMap(visit =>
            this.readForecast(visit, train.line, [train.destination], feed.received)
                .filter(forecast => forecast.departure >= now - 35000).map(forecast => ({ visit, forecast }))) ?? [];
        const usable = fresh.filter(({ visit, forecast }) =>
            train.viaStation === undefined || this.routeBranch(train, forecast, visit, now)).map(entry => entry.forecast);
        const forecasts = (fresh.length ? usable :
            this.getTimetable(train.stationId, train.number, train.direction, now, train.destination, train.viaStation))
            .map(visit => visit.source === "scheduled" && visit.departure === visit.arrival && train.hasNext
                ? { ...visit, departure: visit.arrival + 12000 } : visit)
            .sort((a, b) => a.arrival - b.arrival);
        train.forecasts = forecasts;
        train.feedTime = now;
        const active = train.plan;
        if (!active || now < active.enter) return;
        const exit = train.end + train.tailLength;
        const motion = sampleStop(active, train.stop, exit, now);
        if (!motion || motion.phase === "depart") return;
        const sameRun = forecasts.find(forecast => active.forecast.id
            ? forecast.id === active.forecast.id
            : !forecast.id && Math.abs(forecast.arrival - active.forecast.arrival) < 45000);
        const atPlatform = forecasts.find(forecast => forecast.atPlatform && forecast.departure >= now);
        const preferred = atPlatform ?? sameRun ??
            (active.forecast.source !== "live" ? forecasts.find(forecast => forecast.source === "live" &&
                forecast.departure >= now && Math.abs(forecast.arrival - active.forecast.arrival) < 120000) : undefined);
        if (!preferred) return;
        if (preferred.atPlatform && motion.phase === "approach") {
            train.plan = makeStopPlan(preferred, train.start, train.stop, now, train.profile);
        } else {
            train.plan = retimeStop(active, preferred, train.stop, exit, now);
        }
    }

    private routeBranch(train: Train, forecast: Forecast, visit: Visit, now: number): boolean {
        const siblings = this.trains.filter(candidate => candidate.number === train.number &&
            candidate.direction === train.direction && candidate.destination === train.destination);
        const origin = (visit.MonitoredVehicleJourney?.OriginName ?? []).map(item => item.value ?? "").join(" ");
        const explicit = siblings.find(candidate => candidate.viaStation !== undefined &&
            matchesDestination(origin, [boardStations[candidate.viaStation].name.replace("–", " - ")]));
        if (explicit) return explicit === train;

        let nearest = siblings[0];
        let error = Infinity;
        for (const candidate of siblings) {
            const times = this.getTimetable(candidate.stationId, candidate.number, candidate.direction,
                now, candidate.destination, candidate.viaStation);
            const difference = Math.min(...times.map(time => Math.abs(time.arrival - forecast.arrival)));
            if (difference >= error) continue;
            nearest = candidate;
            error = difference;
        }
        return nearest === train;
    }

    private readForecast(visit: Visit, lineId: string, terms: string[], now: number): Forecast[] {
        const journey = visit.MonitoredVehicleJourney;
        const call = journey?.MonitoredCall;
        if (!journey || !call || !journey.LineRef?.value?.includes(":" + lineId + ":")) return [];
        if ([call.ArrivalStatus, call.DepartureStatus].some(status => status === "cancelled" || status === "missed")) return [];

        const destination = [...(journey.DestinationName ?? []), ...(call.DestinationDisplay ?? [])]
            .map(name => name.value ?? "").join(" ");
        const matchedDestination = terms.filter(term => matchesDestination(destination, [term]))
            .sort((a, b) => normalizeDestination(b).length - normalizeDestination(a).length)[0];
        if (!matchedDestination) return [];

        const optArrival = Date.parse(call.ExpectedArrivalTime ?? "");
        const optDeparture = Date.parse(call.ExpectedDepartureTime ?? "");
        const plannedArrival = Date.parse(call.AimedArrivalTime ?? "");
        const plannedDeparture = Date.parse(call.AimedDepartureTime ?? "");
        const live = Number.isFinite(optArrival) || Number.isFinite(optDeparture) || call.VehicleAtStop === true;
        const receivedArrival = live ? optArrival : plannedArrival;
        const receivedDeparture = live ? optDeparture : plannedDeparture;
        const atPlatform = call.VehicleAtStop === true;
        const hasSeparateTimes = !Number.isFinite(receivedDeparture) || receivedArrival < receivedDeparture;
        const arrival = atPlatform ? Math.min(now, Number.isFinite(receivedArrival) ? receivedArrival : now)
            : Number.isFinite(receivedArrival) && hasSeparateTimes ? receivedArrival : receivedDeparture - assumedDwell;
        if (!Number.isFinite(arrival) || arrival < now - 120000) return [];
        const departure = receivedDeparture > arrival && (!atPlatform || receivedDeparture > now)
            ? receivedDeparture : Math.max(arrival, atPlatform ? now : arrival) + assumedDwell;
        const reference = journey.FramedVehicleJourneyRef?.DatedVehicleJourneyRef;
        const id = typeof reference === "string" ? reference : reference?.value ?? "";
        const reportedTime = Number.isFinite(receivedArrival) && hasSeparateTimes ? receivedArrival : receivedDeparture;
        return [{ id, arrival, departure, atPlatform, destination: matchedDestination,
            reportedTime: Number.isFinite(reportedTime) ? reportedTime : now, source: live ? "live" : "scheduled" }];
    }

}

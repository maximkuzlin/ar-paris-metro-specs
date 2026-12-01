import { FlexLayout } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout";
import { FlexItem } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem";
import { FlexAlign, FlexContentHorizontalAlignment, FlexContentVerticalAlignment, FlexDirection, FlexJustify } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes";
import { RoundedRectangle, RoundedRectBlendMode } from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle";
import { Button } from "UIKit.lspkg/Scripts/Components/Button/Button";
import { addContentToElement } from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory";
import { ScrollWindow } from "UIKit.lspkg/Scripts/Components/ScrollWindow/ScrollWindow";
import { ScrollBar } from "UIKit.lspkg/Scripts/ScrollBar";
import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { createChildSceneObjectWithParentLayer } from "UIKit.lspkg/Scripts/Utility/SceneUtilities";

const ICON_DOWN = requireAsset("../Icons/keyboard_arrow_down.png") as Texture;
const ICON_UP = requireAsset("../Icons/keyboard_arrow_up.png") as Texture;

export type BoardRow = {
    line: string;
    color: string;
    regional?: boolean;
    directions: [string, string];
    times: [string, string];
    next?: { directions: [string, string]; times: [string, string] };
};

export type BoardStation = { id: string; name: string; rows: BoardRow[] };

const boardWidth = 47.5;
const boardHeight = 38.0;
const launcherWidth = 18.5;
const headerHeight = 5.8;
const launcherHeight = 6.8;
const viewportWidth = 43.0;
const viewportHeight = 29.2;
const rowHeight = 6.8;
const regionalRowHeight = 7.6;
const white = new vec4(0.97, 0.98, 1, 1);
const subdued = new vec4(0.72, 0.77, 0.87, 1);

@component
export class MetroDepartureBoard extends BaseScriptComponent {
    @input content!: SceneObject;

    private body?: SceneObject;
    private launcher?: SceneObject;
    private camera?: SceneObject;
    private scroll?: ScrollWindow;
    private labels: Text[] = [];
    private destinationLabels: Array<{ label: Text; fontBudget: number }> = [];
    private stationRanges: Array<{ id: string; start: number; end: number }> = [];
    private pendingStations: BoardStation[] = [];
    private pendingMessage = "";
    private layoutKey = "";
    private canvas?: CanvasController;
    private launcherCanvas?: CanvasController;
    private minimized = true;
    private dragging = false;
    private hasPose = false;
    private openProgress = 1;
    private filterSuffix = "";
    private headerTitle?: Text;

    setFilterLabel(filter: "all" | "metro" | "rer"): void {
        this.filterSuffix = filter === "metro" ? " · Métro" : filter === "rer" ? " · RER" : "";
        if (this.headerTitle) this.headerTitle.text = "Schedule" + this.filterSuffix;
    }

    setVisible(visible: boolean): void {
        if (this.content) this.content.enabled = visible;
    }

    onAwake(): void {
        this.createEvent("LateUpdateEvent").bind(event => this.follow(event.getDeltaTime()));
    }

    bindCamera(camera: SceneObject): void {
        this.camera = camera;
        this.getSceneObject().layer = camera.layer;
        if (this.content) {
            this.content.layer = camera.layer;
            if (!this.launcher) this.buildLauncher();
        }
        this.follow(1);
    }

    visibleStationIds(): string[] {
        if (this.minimized) return [];
        const top = Math.max(0, this.scroll?.scrollPosition.y ?? 0);
        return this.stationRanges.filter(station => station.end > top && station.start < top + viewportHeight + 3)
            .map(station => station.id);
    }

    setDepartures(stations: BoardStation[], emptyMessage = ""): void {
        if (!this.content) return;
        this.pendingStations = stations;
        this.pendingMessage = emptyMessage;
        if (this.minimized) return;
        const key = stations.length
            ? JSON.stringify(stations.map(station => [station.id, station.rows.map(row => row.line)]))
            : emptyMessage;
        if (key !== this.layoutKey && !this.dragging) {
            const previousScroll = Math.max(0, this.scroll?.scrollPosition.y ?? 0);
            const previousStation = previousScroll > 0
                ? this.stationRanges.find(station => station.end > previousScroll) : undefined;
            this.canvas?.release();
            this.body?.destroy();
            this.labels = [];
            this.destinationLabels = [];
            this.layoutKey = key;
            this.build(stations, previousScroll, previousStation, emptyMessage);
        }
        if (key !== this.layoutKey) return;
        const entries = stations.flatMap(station => station.rows.flatMap(row => row.times.flatMap((time, index) => {
            const current = { time, destination: row.directions[index] };
            return row.next ? [current, { time: row.next.times[index], destination: row.next.directions[index] }] : [current];
        })));
        this.labels.forEach((label, index) => {
            const value = entries[index]?.time ?? "—  ·  —";
            if (label.text !== value) label.text = value;
        });
        this.destinationLabels.forEach(({ label, fontBudget }, index) => {
            const value = entries[index]?.destination ?? "";
            if (label.text === value) return;
            label.text = value;
            label.size = Math.min(56, fontBudget / Math.max(1, value.length));
        });
    }

    private setMinimized(value: boolean): void {
        this.minimized = value;
        this.dragging = false;
        this.openProgress = 0;
        if (!value) this.setDepartures(this.pendingStations, this.pendingMessage);
        if (this.body) this.body.enabled = !value;
        if (this.launcher) this.launcher.enabled = value;
        print("Metro departures: " + (value ? "collapsed" : "expanded"));
    }

    private follow(delta: number): void {
        if (!this.camera || this.dragging) return;
        const pose = this.camera.getTransform();
        const rotation = pose.getWorldRotation();
        const root = this.getTransform();
        const offset = this.minimized
            ? new vec3(13.5 + (boardWidth - launcherWidth) / 2, 6 + (boardHeight - launcherHeight) / 2, -155)
            : new vec3(13.5, 6, -155);
        const target = pose.getWorldPosition().add(rotation.multiplyVec3(offset));
        const targetRot = rotation.multiply(quat.fromEulerAngles(0, -0.08, 0));
        const blend = this.hasPose ? 1 - Math.exp(-Math.max(0, delta) / 0.17) : 1;
        root.setWorldPosition(vec3.lerp(root.getWorldPosition(), target, blend));
        root.setWorldRotation(quat.slerp(root.getWorldRotation(), targetRot, blend));
        this.hasPose = true;

        const active = this.minimized ? this.launcher : this.body;
        if (active && this.openProgress < 1) {
            this.openProgress = Math.min(1, this.openProgress + delta / 0.2);
            const scale = 1 - 0.13 * (1 - this.openProgress) ** 2;
            active.getTransform().setLocalScale(new vec3(scale, scale, scale));
        }
    }

    private buildLauncher(): void {
        const launcher = createChildSceneObjectWithParentLayer("Metro Departure Icon", this.content);
        this.launcher = launcher;
        this.launcherCanvas = new CanvasController(launcher);
        this.launcherCanvas.ensure(new vec2(launcherWidth, launcherHeight));
        const glass = createChildSceneObjectWithParentLayer("Compact Glass", launcher);
        this.surface(glass, launcherWidth, launcherHeight, 3.25, new vec4(0.074, 0.091, 0.132, 0.96), 58, true);
        const header = createChildSceneObjectWithParentLayer("Compact Header", launcher);
        header.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
        this.makeHeader(header, launcherWidth - 2.1, true);
        launcher.enabled = this.minimized;
    }

    private build(stations: BoardStation[], previousScroll: number, previousStation?: { id: string; start: number }, emptyMessage = ""): void {
        const body = createChildSceneObjectWithParentLayer("Departure Board Surface", this.content);
        this.body = body;
        this.canvas = new CanvasController(body);
        this.canvas.ensure(new vec2(boardWidth, boardHeight));
        const back = createChildSceneObjectWithParentLayer("Board Glass", body);
        this.surface(back, boardWidth, boardHeight, 3.7, new vec4(0.074, 0.091, 0.132, 0.96), 58, true);
        const stack = createChildSceneObjectWithParentLayer("Board Layout", body);
        stack.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
        const layout = this.layout(stack, boardWidth - 2.8, boardHeight - 2.6, FlexDirection.Column, 0);
        const header = this.item(stack, "Board Header", boardWidth - 2.8, headerHeight);
        this.makeHeader(header, boardWidth - 2.8, false);

        const viewport = this.item(stack, "Departure Viewport", boardWidth - 2.8, viewportHeight);
        const viewportLayout = this.layout(viewport, boardWidth - 2.8, viewportHeight, FlexDirection.Row, 0.35);
        const scrollHost = this.item(viewport, "Scroll Departures", viewportWidth, viewportHeight);
        const scroll = scrollHost.createComponent(ScrollWindow.getTypeName()) as ScrollWindow;
        this.scroll = scroll;
        scroll.contentOrigin = "TopLeft";
        scroll.windowSize = new vec2(viewportWidth, viewportHeight);
        scroll.horizontal = false;
        scroll.vertical = true;
        scroll.feel = "smooth";
        scroll.initialize();
        scroll.onScrollEngaged.add(() => { this.dragging = true; });
        scroll.onScrollDisengaged.add(() => { this.dragging = false; });

        const barSlot = this.item(viewport, "Scroll Bar Slot", 1.35, viewportHeight);
        const barHost = createChildSceneObjectWithParentLayer("Departure Scroll Indicator", barSlot);
        barHost.getTransform().setLocalRotation(quat.fromEulerAngles(0, 0, -Math.PI / 2));
        const scrollbar = barHost.createComponent(ScrollBar.getTypeName()) as ScrollBar;
        scrollbar.size = new vec2(viewportHeight - 0.9, 0.48);
        scrollbar.renderOrder = 67;
        scrollbar.setScrollWindow(scroll);
        viewportLayout.refreshChildren();

        const stationHeight = (station: BoardStation) => 3.8 + station.rows.reduce((sum, row) =>
            sum + (row.next ? regionalRowHeight : rowHeight), 0);
        const height = stations.reduce((sum, station, index) =>
            sum + stationHeight(station) + (index ? 1.1 : 0), stations.length ? 0 : 6.2);
        const column = createChildSceneObjectWithParentLayer("Nearby Stations", scrollHost);
        scroll.addObject(column);
        const columnLayout = this.layout(column, viewportWidth, height, FlexDirection.Column, 0);
        columnLayout.horizontalAlignment = FlexContentHorizontalAlignment.Left;
        columnLayout.verticalAlignment = FlexContentVerticalAlignment.Top;
        this.stationRanges = [];
        let cursor = 0;
        if (!stations.length && emptyMessage) {
            const message = this.item(column, "Schedule Status", viewportWidth, 6.2);
            this.text(message, emptyMessage, 72, 600, subdued);
        }
        stations.forEach((station, index) => {
            const start = cursor;
            if (index) {
                const separator = this.item(column, "Station Divider", viewportWidth, 1.1);
                this.surface(separator, viewportWidth - 3, 0.08, 0.04, new vec4(0.44, 0.53, 0.69, 0.20), 60);
                cursor += 1.1;
            }
            const heading = this.item(column, station.name + " Heading", viewportWidth, 3.8);
            this.text(heading, station.name, Math.min(66, 2250 / station.name.length), 700, subdued);
            station.rows.forEach(row => this.makeRow(column, row));
            cursor += stationHeight(station);
            this.stationRanges.push({ id: station.id, start, end: cursor });
        });
        columnLayout.refreshChildren();
        scroll.scrollDimensions = new vec2(viewportWidth, Math.max(viewportHeight, height));
        const sameStation = this.stationRanges.find(station => station.id === previousStation?.id);
        const scrollTarget = sameStation && previousStation
            ? sameStation.start + previousScroll - previousStation.start : previousScroll;
        scroll.scrollPosition = new vec2(0, Math.max(0, Math.min(scrollTarget, height - viewportHeight)));
        layout.refreshChildren();
        body.enabled = !this.minimized;
    }

    private makeHeader(header: SceneObject, width: number, compact: boolean): void {
        const row = this.layout(header, width, headerHeight, FlexDirection.Row, 0);
        row.justifyContent = FlexJustify.SpaceBetween;
        const title = this.item(header, "Schedule Title", compact ? 11.4 : 26, headerHeight);
        const label = this.text(title, compact ? "Schedule" : "Schedule" + this.filterSuffix, 88, 700, white);
        if (!compact) this.headerTitle = label;
        const control = this.item(header, compact ? "Expand Control" : "Collapse Control", 5.1, 5.1);
        this.control(control, compact ? "Expand Departures" : "Collapse Departures", compact, () => this.setMinimized(!compact));
        row.refreshChildren();
    }

    private control(parent: SceneObject, name: string, pointsDown: boolean, onTrigger: () => void): void {
        const node = createChildSceneObjectWithParentLayer(name, parent);
        const button = node.createComponent(Button.getTypeName()) as Button;
        button.setVariant({ theme: "System3", shape: "Round", style: "Secondary" });
        const diameter = 4.65;
        button.size = new vec3(diameter, diameter, 0.8);
        button.initialize();
        button.renderOrder = 69;
        const content = addContentToElement(node, {
            leadingIcon: pointsDown ? ICON_DOWN : ICON_UP,
            iconLayout: "left",
            sizeOverride: new vec2(diameter, diameter)
        });
        content.leadingIconSize = 2.4;
        content.renderOrder = 70;
        button.onTriggerUp.add(onTrigger);
    }

    private makeRow(parent: SceneObject, row: BoardRow): void {
        const lineColor = this.color(row.color);
        const accent = new vec4(lineColor.x * 0.58 + 0.42, lineColor.y * 0.58 + 0.42, lineColor.z * 0.58 + 0.42, 1);
        const height = row.next ? regionalRowHeight : rowHeight;
        const host = this.item(parent, (row.regional ? "RER " : "Metro Line ") + row.line, viewportWidth, height);
        const rowLayout = this.layout(host, viewportWidth, height, FlexDirection.Row, 1);
        const badge = this.item(host, "Line Badge", 4.2, 4.2);
        this.surface(badge, 3.65, 3.65, 1.825, lineColor, 60);
        const digit = createChildSceneObjectWithParentLayer("Line Number", badge);
        digit.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
        this.text(digit, row.line, 84, 700, white);

        row.directions.forEach((direction, index) => {
            const columnHeight = row.next ? 7.2 : 6.2;
            const colWidth = 18.4;
            const column = this.item(host, "Direction " + direction, colWidth, columnHeight);
            const columns = this.layout(column, colWidth, columnHeight, FlexDirection.Column, 0);
            if (row.next) {
                this.makeRegionalDeparture(column, direction, row.times[index], accent);
                this.makeRegionalDeparture(column, row.next.directions[index], row.next.times[index], accent);
            } else {
                const time = this.item(column, "Arrival Times", colWidth, 3.55);
                const destination = this.item(column, "Destination", colWidth, 2.35);
                this.labels.push(this.text(time, row.times[index], 98, 700, accent));
                this.addDestination(destination, direction, 960);
            }
            columns.refreshChildren();
        });
        rowLayout.refreshChildren();
    }

    private makeRegionalDeparture(parent: SceneObject, name: string, eta: string, color: vec4): void {
        const entry = this.item(parent, "RER Departure", 18.4, 3.6);
        const layout = this.layout(entry, 18.4, 3.6, FlexDirection.Row, 0.2);
        const time = this.item(entry, "Arrival Times", 5.4, 3.4);
        const destination = this.item(entry, "Destination", 12.6, 3.4);
        this.labels.push(this.text(time, eta, 70, 700, color));
        this.addDestination(destination, name, 720);
        layout.refreshChildren();
    }

    private addDestination(object: SceneObject, name: string, fontBudget: number): void {
        const label = this.text(object, name, Math.min(56, fontBudget / Math.max(1, name.length)), 600, white);
        this.destinationLabels.push({ label, fontBudget });
    }

    private layout(object: SceneObject, width: number, height: number, direction: FlexDirection, gap: number): FlexLayout {
        const flow = object.createComponent(FlexLayout.getTypeName()) as FlexLayout;
        flow.direction = direction;
        flow.width = width;
        flow.height = height;
        flow.justifyContent = FlexJustify.Start;
        flow.alignItems = FlexAlign.Center;
        flow.rowGap = gap;
        flow.columnGap = gap;
        return flow;
    }

    private item(parent: SceneObject, name: string, width: number, height: number): SceneObject {
        const node = createChildSceneObjectWithParentLayer(name, parent);
        const item = node.createComponent(FlexItem.getTypeName()) as FlexItem;
        item.overrideWidth = width;
        item.overrideHeight = height;
        item.flexShrink = 0;
        return node;
    }

    private text(object: SceneObject, value: string, size: number, weight: number, color: vec4): Text {
        const text = object.createComponent("Component.Text");
        text.text = value;
        text.size = size;
        text.weight = weight;
        text.textFill.color = color;
        text.depthTest = false;
        text.renderOrder = 64;
        return text;
    }

    private surface(object: SceneObject, width: number, height: number, radius: number, color: vec4,
        order: number, edge = false): void {
        const rect = object.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle;
        rect.initialize();
        rect.size = new vec2(width, height);
        rect.cornerRadius = radius;
        rect.backgroundColor = color;
        rect.blendMode = RoundedRectBlendMode.Normal;
        rect.renderOrder = order;
        if (edge) {
            rect.border = true;
            rect.borderSize = 0.08;
            rect.borderColor = new vec4(0.62, 0.73, 0.88, 0.52);
        }
    }

    private color(hex: string): vec4 {
        const value = parseInt(hex, 16);
        return new vec4((value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1);
    }
}

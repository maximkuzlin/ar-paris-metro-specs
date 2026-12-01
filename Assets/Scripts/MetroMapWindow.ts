import { RoundedRectangle, RoundedRectBlendMode } from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle";
import { Button } from "UIKit.lspkg/Scripts/Components/Button/Button";
import { addContentToElement } from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory";
import { FlexItem } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem";
import { FlexLayout } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout";
import { FlexAlign, FlexDirection, FlexJustify } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes";
import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { createChildSceneObjectWithParentLayer } from "UIKit.lspkg/Scripts/Utility/SceneUtilities";
import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { InteractorEvent } from "InteractionKit.lspkg/Core/Interactor/InteractorEvent";
import { NetworkFilter } from "./MetroControlMenu";

const ICON_CLOSE = requireAsset("../Icons/close_wght500.png") as Texture;
const ICON_ZOOM_IN = requireAsset("../Icons/zoom_in.png") as Texture;
const ICON_ZOOM_OUT = requireAsset("../Icons/zoom_out.png") as Texture;
const ICON_MY_LOCATION = requireAsset("../Icons/my_location.png") as Texture;

export type TerminusLabelSpec = {
    line: string;
    name: string;
    color: vec4;
    anchorLocal: vec3;   // nearest point of this line to the user in map-local cm
    terminusLocal: vec3; // actual terminus position in map-local cm
};

type LiveBadge = {
    spec: TerminusLabelSpec;
    node: SceneObject;
    pillW: number;
    curX: number;
    curY: number;
    hasPos: boolean;
};

export const BASE_MAP_SCALE = 0.00020; // 1000m (100000cm) -> 20cm inside window at 1.0x zoom

const windowWidth = 60;
const windowHeight = 42;
const windowDistance = 145;
const mapTiltRad = Math.PI * 0.5; // Parallel to window glass so per-pixel GPU depth mask clips with zero parallax!

const panelInset = 2.8;
const headerHeight = 4.4;
const headerY = windowHeight / 2 - 4.5;
const dividerY = headerY - headerHeight / 2 - 0.6;
const toolbarWidth = 5.8;
const toolbarGap = 1.6;
const controlSize = 3.8;
const controlGap = 0.8;
const viewportLeft = -windowWidth / 2 + panelInset;
const viewportRight = windowWidth / 2 - panelInset - toolbarWidth - toolbarGap;
const viewportTop = dividerY - 1.4;
const viewportBottom = -windowHeight / 2 + panelInset;
const viewportCenterX = (viewportLeft + viewportRight) / 2;
const viewportCenterY = (viewportTop + viewportBottom) / 2;
const viewportHalfW = (viewportRight - viewportLeft) / 2;
const viewportHalfH = (viewportTop - viewportBottom) / 2;
const beaconConeRadius = 4.4;

const minZoom = 0.15; // Zoom all the way out across Paris + Île-de-France!
const maxZoom = 2.8;
const maxPanCm = 650000; // ±6.5 km pan across Paris

const glassBg = new vec4(0.055, 0.074, 0.118, 0.94);
const borderCol = new vec4(0.62, 0.73, 0.88, 0.65);
const dividerCol = new vec4(0.44, 0.53, 0.69, 0.28);
const pillBg = new vec4(0.045, 0.068, 0.115, 0.98);
const white = new vec4(0.98, 0.99, 1, 1);
const youColor = new vec4(0.24, 0.80, 1, 1);

export class MetroMapWindow {
    private readonly root: SceneObject;
    private readonly frame: SceneObject;
    private readonly mapAnchor: SceneObject;
    private readonly camera: SceneObject;
    private readonly onClose: () => void;
    private readonly onFilterChange: (filter: NetworkFilter) => void;
    private readonly railMaterial: Material;

    private canvas?: CanvasController;
    private userBeacon?: SceneObject;
    private beaconPulse?: SceneObject;
    private viewCone?: SceneObject;
    private filterButtons = new Map<NetworkFilter, Button>();

    private hasPose = false;
    private open = false;
    private morph = 0;
    private pulseTime = 0;
    private mapYawOffset = 0;
    private currentFilter: NetworkFilter = "all";

    // Interactive Pan & Zoom state (smoothly damped)
    private zoom = 1.0;
    private targetZoom = 1.0;
    private panLocal = new vec3(0, 0, 0);
    private targetPanLocal = new vec3(0, 0, 0);

    // Drag / Pinch tracking
    private activeDrags = new Map<string, vec2>();
    private lastPinchDist = 0;

    constructor(
        parent: SceneObject,
        camera: SceneObject,
        railMaterial: Material,
        onClose: () => void,
        onFilterChange: (filter: NetworkFilter) => void
    ) {
        this.camera = camera;
        this.railMaterial = railMaterial;
        this.onClose = onClose;
        this.onFilterChange = onFilterChange;

        this.root = global.scene.createSceneObject("Snap OS 3D Map Window");
        this.root.setParent(parent);
        this.root.layer = camera.layer;

        this.frame = createChildSceneObjectWithParentLayer("Map Window Frame", this.root);
        this.canvas = new CanvasController(this.frame);
        this.canvas.ensure(new vec2(windowWidth, windowHeight));

        // Glass backing sits at z = -3.0 cm so the 3D map (z = 0.0, tube radius <= 0.9 cm) is ALWAYS strictly in front of glass!
        const glass = createChildSceneObjectWithParentLayer("Map Window Glass", this.frame);
        glass.getTransform().setLocalPosition(new vec3(0, 0, -3.0));
        const rect = glass.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle;
        rect.initialize();
        rect.size = new vec2(windowWidth, windowHeight);
        rect.cornerRadius = 3.8;
        rect.backgroundColor = glassBg;
        rect.blendMode = RoundedRectBlendMode.Normal;
        rect.renderOrder = 2;
        rect.border = true;
        rect.borderSize = 0.1;
        rect.borderColor = borderCol;

        const headerLine = createChildSceneObjectWithParentLayer("Header Divider", this.frame);
        headerLine.getTransform().setLocalPosition(new vec3(0, dividerY, 2.55));
        const divRect = headerLine.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle;
        divRect.initialize();
        divRect.size = new vec2(windowWidth - panelInset * 2, 0.08);
        divRect.cornerRadius = 0.04;
        divRect.backgroundColor = dividerCol;
        divRect.blendMode = RoundedRectBlendMode.Normal;
        divRect.renderOrder = 40;

        this.buildHeader();
        this.buildPanZoomSurface();
        this.buildZoomControls();
        this.buildDepthMask();

        this.mapAnchor = createChildSceneObjectWithParentLayer("Map Window Anchor", this.frame);
        this.mapAnchor.getTransform().setLocalPosition(new vec3(viewportCenterX, viewportCenterY, 0));
        this.buildUserBeacon();

        this.frame.enabled = false;
        if (this.userBeacon) this.userBeacon.enabled = false;
    }

    private buildHeader(): void {
        const header = createChildSceneObjectWithParentLayer("Map Header", this.frame);
        header.getTransform().setLocalPosition(new vec3(0, headerY, 2.65));
        const row = this.makeLayout(header, windowWidth - panelInset * 2, headerHeight, FlexDirection.Row, 1.2);
        row.justifyContent = FlexJustify.SpaceBetween;
        const titleObj = this.makeLayoutItem(header, "Map Window Title", 19.8, headerHeight);
        const title = titleObj.createComponent("Component.Text");
        title.text = "Paris Underground";
        title.size = 62;
        title.weight = 700;
        title.textFill.color = white;
        title.depthTest = false;
        title.renderOrder = 44;

        const filters = this.makeLayoutItem(header, "Map Filters", 19.2, headerHeight);
        const filterRow = this.makeLayout(filters, 19.2, headerHeight, FlexDirection.Row, 1.2);
        this.makeHeaderFilterBtn(filters, "All", "all");
        this.makeHeaderFilterBtn(filters, "Métro", "metro");
        this.makeHeaderFilterBtn(filters, "RER", "rer");
        filterRow.refreshChildren();
        const closeHost = this.makeLayoutItem(header, "Map Window Close", controlSize, controlSize);
        this.makeMapControlBtn(closeHost, ICON_CLOSE, () => this.onClose());
        row.refreshChildren();
    }

    private makeHeaderFilterBtn(parent: SceneObject, label: string, mode: NetworkFilter): void {
        const w = 5.6;
        const h = 3.2;
        const btnNode = this.makeLayoutItem(parent, "MapFilter " + label, w, h);
        const btn = btnNode.createComponent(Button.getTypeName()) as Button;
        btn.setVariant({
            theme: "System3",
            shape: "Capsule",
            style: mode === this.currentFilter ? "Primary" : "Secondary"
        });
        btn.size = new vec3(w, h, 0.65);
        btn.initialize();
        btn.renderOrder = 43;
        const content = addContentToElement(btnNode, {
            text: label,
            textSize: 44,
            sizeOverride: new vec2(w - 0.4, h)
        });
        content.renderOrder = 46;
        content.useTextColorOverride = true;
        content.textColorOverride = white;
        btn.onTriggerUp.add(() => {
            this.currentFilter = mode;
            this.refreshFilterVisuals();
            this.onFilterChange(mode);
        });
        this.filterButtons.set(mode, btn);
    }

    private refreshFilterVisuals(): void {
        for (const [mode, btn] of this.filterButtons) {
            btn.setVariant({
                theme: "System3",
                shape: "Capsule",
                style: mode === this.currentFilter ? "Primary" : "Secondary"
            });
        }
    }

    private buildZoomControls(): void {
        const controlsHeight = controlSize * 3 + controlGap * 2;
        const toolbarHeight = controlsHeight + 1.6;
        const x = viewportRight + toolbarGap + toolbarWidth / 2;
        const y = viewportBottom + toolbarHeight / 2;
        const backing = createChildSceneObjectWithParentLayer("Map Controls Backing", this.frame);
        backing.getTransform().setLocalPosition(new vec3(x, y, 2.4));
        const plate = backing.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle;
        plate.initialize();
        plate.size = new vec2(toolbarWidth, toolbarHeight);
        plate.cornerRadius = toolbarWidth / 2;
        plate.backgroundColor = pillBg;
        plate.blendMode = RoundedRectBlendMode.Normal;
        plate.renderOrder = 40;
        plate.border = true;
        plate.borderSize = 0.06;
        plate.borderColor = dividerCol;

        const controls = createChildSceneObjectWithParentLayer("Map Controls", this.frame);
        controls.getTransform().setLocalPosition(new vec3(x, y, 2.65));
        const column = this.makeLayout(controls, toolbarWidth, controlsHeight, FlexDirection.Column, controlGap);
        const zoomIn = this.makeLayoutItem(controls, "Zoom In", controlSize, controlSize);
        this.makeMapControlBtn(zoomIn, ICON_ZOOM_IN, () => {
            this.targetZoom = Math.min(maxZoom, this.targetZoom * 1.4);
        });
        const zoomOut = this.makeLayoutItem(controls, "Zoom Out", controlSize, controlSize);
        this.makeMapControlBtn(zoomOut, ICON_ZOOM_OUT, () => {
            this.targetZoom = Math.max(minZoom, this.targetZoom / 1.45);
        });
        const recenter = this.makeLayoutItem(controls, "Recenter", controlSize, controlSize);
        this.makeMapControlBtn(recenter, ICON_MY_LOCATION, () => {
            this.targetPanLocal = vec3.zero();
            this.targetZoom = 1.0;
        });
        column.refreshChildren();
    }

    private makeMapControlBtn(host: SceneObject, icon: Texture, onTap: () => void): void {
        const btn = host.createComponent(Button.getTypeName()) as Button;
        btn.setVariant({ theme: "System3", shape: "Round", style: "Secondary" });
        btn.size = new vec3(controlSize, controlSize, 0.8);
        btn.initialize();
        btn.renderOrder = 44;
        const content = addContentToElement(host, {
            leadingIcon: icon,
            iconLayout: "left",
            sizeOverride: new vec2(controlSize, controlSize)
        });
        content.leadingIconSize = 2.0;
        content.renderOrder = 46;
        btn.onTriggerUp.add(onTap);
    }

    private makeLayout(host: SceneObject, width: number, height: number, direction: FlexDirection, gap: number): FlexLayout {
        const layout = host.createComponent(FlexLayout.getTypeName()) as FlexLayout;
        layout.width = width;
        layout.height = height;
        layout.direction = direction;
        layout.justifyContent = FlexJustify.Start;
        layout.alignItems = FlexAlign.Center;
        layout.columnGap = gap;
        layout.rowGap = gap;
        return layout;
    }

    private makeLayoutItem(parent: SceneObject, name: string, width: number, height: number): SceneObject {
        const host = createChildSceneObjectWithParentLayer(name, parent);
        const item = host.createComponent(FlexItem.getTypeName()) as FlexItem;
        item.overrideWidth = width;
        item.overrideHeight = height;
        item.flexShrink = 0;
        return host;
    }

    private buildPanZoomSurface(): void {
        const pad = createChildSceneObjectWithParentLayer("Map Pan Surface", this.frame);
        pad.getTransform().setLocalPosition(new vec3(viewportCenterX, viewportCenterY, 0.35));

        const collider = pad.createComponent("Physics.ColliderComponent") as ColliderComponent;
        const shape = Shape.createBoxShape();
        shape.size = new vec3(viewportHalfW * 2, viewportHalfH * 2, 0.8);
        collider.shape = shape;
        collider.fitVisual = false;

        const interactable = pad.createComponent(Interactable.getTypeName()) as Interactable;
        interactable.allowMultipleInteractors = true;

        const keyOf = (event: InteractorEvent): string =>
            String((event.interactor as unknown as { inputType?: unknown })?.inputType ?? "ptr");

        interactable.onTriggerStart.add(event => {
            const pt = this.rayToWindowXY(event);
            if (!pt) return;
            this.activeDrags.set(keyOf(event), pt);
            if (this.activeDrags.size === 2) {
                const pts = [...this.activeDrags.values()];
                this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            }
        });

        interactable.onTriggerUpdate.add(event => {
            const key = keyOf(event);
            const prev = this.activeDrags.get(key);
            const curr = this.rayToWindowXY(event);
            if (!prev || !curr) return;

            if (this.activeDrags.size === 1) {
                const dxWin = curr.x - prev.x;
                const dyWin = curr.y - prev.y;
                const currentScale = BASE_MAP_SCALE * this.zoom;
                const cosY = Math.cos(-this.mapYawOffset);
                const sinY = Math.sin(-this.mapYawOffset);
                const rx = -dxWin / currentScale;
                const rz = dyWin / (currentScale * Math.sin(mapTiltRad));
                const panDx = rx * cosY + rz * sinY;
                const panDz = -rx * sinY + rz * cosY;
                const nextX = Math.max(-maxPanCm, Math.min(maxPanCm, this.targetPanLocal.x + panDx));
                const nextZ = Math.max(-maxPanCm, Math.min(maxPanCm, this.targetPanLocal.z + panDz));
                this.targetPanLocal = new vec3(nextX, 0, nextZ);
            } else if (this.activeDrags.size === 2) {
                this.activeDrags.set(key, curr);
                const pts = [...this.activeDrags.values()];
                const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
                if (this.lastPinchDist > 1 && dist > 1) {
                    const ratio = dist / this.lastPinchDist;
                    this.targetZoom = Math.max(minZoom, Math.min(maxZoom, this.targetZoom * ratio));
                }
                this.lastPinchDist = dist;
                return;
            }
            this.activeDrags.set(key, curr);
        });

        const endDrag = (event: InteractorEvent) => {
            this.activeDrags.delete(keyOf(event));
            this.lastPinchDist = 0;
        };
        interactable.onTriggerEnd.add(endDrag);
        interactable.onTriggerEndOutside.add(endDrag);
        interactable.onTriggerCanceled.add(endDrag);
    }

    private rayToWindowXY(event: InteractorEvent): vec2 | null {
        const interactor = event.interactor;
        if (!interactor) return null;
        const origin = interactor.startPoint;
        const dir = interactor.direction;
        if (!origin || !dir) return null;
        const frameTransform = this.frame.getTransform();
        const planeCenter = frameTransform.getWorldPosition();
        const planeNormal = frameTransform.getWorldRotation().multiplyVec3(new vec3(0, 0, 1));
        const denom = dir.dot(planeNormal);
        if (Math.abs(denom) < 0.0001) return null;
        const t = planeCenter.sub(origin).dot(planeNormal) / denom;
        if (t < 0) return null;
        const hitWorld = origin.add(dir.uniformScale(t));
        const hitLocal = frameTransform.getInvertedWorldTransform().multiplyPoint(hitWorld);
        return new vec2(hitLocal.x, hitLocal.y);
    }

    setOpen(open: boolean, worldMapRotation?: quat): void {
        if (open && !this.open) {
            this.zoom = 1.0;
            this.targetZoom = 1.0;
            this.panLocal = vec3.zero();
            this.targetPanLocal = vec3.zero();
            this.activeDrags.clear();
            if (worldMapRotation) {
                const camForward = this.camera.getTransform().getWorldRotation().multiplyVec3(new vec3(0, 0, -1));
                const camYaw = Math.atan2(camForward.x, -camForward.z);
                const mapForward = worldMapRotation.multiplyVec3(new vec3(0, 0, -1));
                const mapYaw = Math.atan2(mapForward.x, -mapForward.z);
                this.mapYawOffset = mapYaw - camYaw;
            }
        }
        this.open = open;
    }

    isOpen(): boolean {
        return this.open;
    }

    isActive(): boolean {
        return this.open || this.morph > 0.005;
    }

    getZoom(): number {
        return this.zoom;
    }

    getPanCenter(viewerLocalOnMap: vec3): vec3 {
        return viewerLocalOnMap.add(this.panLocal);
    }

    setFilterLabel(filter: NetworkFilter): void {
        this.currentFilter = filter;
        this.refreshFilterVisuals();
    }

    private projectToViewport(pointLocal: vec3, viewerLocalOnMap: vec3): { x: number; y: number } {
        const scale = BASE_MAP_SCALE * this.zoom;
        const dx = pointLocal.x - (viewerLocalOnMap.x + this.panLocal.x);
        const dz = pointLocal.z - (viewerLocalOnMap.z + this.panLocal.z);
        const cosY = Math.cos(this.mapYawOffset);
        const sinY = Math.sin(this.mapYawOffset);
        return {
            x: (dx * cosY + dz * sinY) * scale,
            y: -(-dx * sinY + dz * cosY) * scale * Math.sin(mapTiltRad)
        };
    }

    /**
     * Returns true if a map-local point projects inside the visible map viewport opening.
     */
    isPointInsideViewport(pointLocal: vec3, viewerLocalOnMap: vec3): boolean {
        const { x, y } = this.projectToViewport(pointLocal, viewerLocalOnMap);
        return Math.abs(x) <= viewportHalfW - 0.5 && Math.abs(y) <= viewportHalfH - 0.5;
    }

    /**
     * Soft rectangular opacity vignette strictly INSIDE the glass window borders.
     * Any rail or train fades smoothly from 1 -> 0 well before touching the glass edge or header.
     */
    windowClipFade(pointLocal: vec3, viewerLocalOnMap: vec3): number {
        const { x, y } = this.projectToViewport(pointLocal, viewerLocalOnMap);
        const fx = this.edgeFade(Math.abs(x), viewportHalfW - 5.4, viewportHalfW - 2.0);
        const fy = this.edgeFade(Math.abs(y), viewportHalfH - 4.6, viewportHalfH - 1.8);
        return fx * fy;
    }

    private edgeFade(value: number, start: number, end: number): number {
        if (value <= start) return 1;
        if (value >= end) return 0;
        const t = (value - start) / (end - start);
        return 1 - t * t * (3 - 2 * t);
    }

    getTargetMapPose(viewerLocalOnMap: vec3): { position: vec3; rotation: quat; scale: number } {
        const anchorTransform = this.mapAnchor.getTransform();
        const tilt = quat.fromEulerAngles(mapTiltRad, 0, 0);
        const yaw = quat.fromEulerAngles(0, this.mapYawOffset, 0);
        const rotation = anchorTransform.getWorldRotation().multiply(tilt).multiply(yaw);
        const scale = BASE_MAP_SCALE * this.zoom;
        const centerLocal = viewerLocalOnMap.add(this.panLocal);

        const scaledOffset = new vec3(
            centerLocal.x * scale,
            centerLocal.y * scale,
            centerLocal.z * scale
        );
        const position = anchorTransform.getWorldPosition().sub(rotation.multiplyVec3(scaledOffset));
        return { position, rotation, scale };
    }

    update(delta: number, viewerLocalOnMap: vec3, worldMapRotation?: quat): number {
        const speed = 1 / 0.42;
        this.morph = this.open
            ? Math.min(1, this.morph + delta * speed)
            : Math.max(0, this.morph - delta * speed);

        // Smooth pan & zoom damping
        const panBlend = 1 - Math.exp(-Math.max(0, delta) / 0.08);
        this.zoom += (this.targetZoom - this.zoom) * panBlend;
        this.panLocal = vec3.lerp(this.panLocal, this.targetPanLocal, panBlend);

        const active = this.morph > 0.005;
        this.frame.enabled = active;

        if (active) {
            const pose = this.camera.getTransform();
            const rotation = pose.getWorldRotation();
            const target = pose.getWorldPosition().add(rotation.multiplyVec3(new vec3(0, 0, -windowDistance)));
            const blend = this.hasPose ? 1 - Math.exp(-Math.max(0, delta) / 0.14) : 1;
            const rootTransform = this.root.getTransform();
            rootTransform.setWorldPosition(vec3.lerp(rootTransform.getWorldPosition(), target, blend));
            rootTransform.setWorldRotation(quat.slerp(rootTransform.getWorldRotation(), rotation, blend));
            this.hasPose = true;

            const eased = this.ease(this.morph);
            const frameScale = 0.85 + 0.15 * eased;
            this.frame.getTransform().setLocalScale(new vec3(frameScale, frameScale, frameScale));

            // Position YOU beacon + live heading cone relative to pan & zoom
            if (this.userBeacon) {
                const { x: ux, y: uy } = this.projectToViewport(viewerLocalOnMap, viewerLocalOnMap);
                const inBounds = Math.abs(ux) <= viewportHalfW - beaconConeRadius &&
                    Math.abs(uy) <= viewportHalfH - beaconConeRadius;
                this.userBeacon.enabled = this.morph > 0.45 && inBounds;
                this.userBeacon.getTransform().setLocalPosition(new vec3(viewportCenterX + ux, viewportCenterY + uy, 2.6));

                if (this.viewCone && worldMapRotation) {
                    const camFwd = rotation.multiplyVec3(new vec3(0, 0, -1));
                    const camYaw = Math.atan2(camFwd.x, -camFwd.z);
                    const mapFwd = worldMapRotation.multiplyVec3(new vec3(0, 0, -1));
                    const mapYaw = Math.atan2(mapFwd.x, -mapFwd.z);
                    const relHeading = (mapYaw - camYaw) - this.mapYawOffset;
                    this.viewCone.getTransform().setLocalRotation(quat.fromEulerAngles(0, 0, relHeading));
                }
            }

            this.pulseTime += delta;
            if (this.beaconPulse) {
                const s = 1 + 0.65 * ((Math.sin(this.pulseTime * 3.8) + 1) * 0.5);
                this.beaconPulse.getTransform().setLocalScale(new vec3(s, s, 1));
            }
        } else {
            this.hasPose = false;
            if (this.userBeacon) this.userBeacon.enabled = false;
        }

        return this.ease(this.morph);
    }

    setTerminusLabels(_specs: TerminusLabelSpec[]): void {
        // Terminus pills intentionally omitted on the 3D map for clean holographic readability
    }

    private buildUserBeacon(): void {
        const beacon = createChildSceneObjectWithParentLayer("You Are Here Beacon", this.frame);
        beacon.getTransform().setLocalPosition(new vec3(viewportCenterX, viewportCenterY, 2.6));
        this.userBeacon = beacon;

        // Soft glowing directional viewing cone pointing where the user is looking
        this.viewCone = this.makeViewCone("View Cone", beacon, beaconConeRadius, new vec4(youColor.x, youColor.y, youColor.z, 0.24), 19);

        this.beaconPulse = this.makeDisc("Beacon Pulse", beacon, 2.0, new vec4(youColor.x, youColor.y, youColor.z, 0.34), 20);
        this.makeDisc("Beacon Ring", beacon, 1.1, white, 21);
        this.makeDisc("Beacon Core", beacon, 0.8, youColor, 22);

        const pillObj = createChildSceneObjectWithParentLayer("You Pill", beacon);
        pillObj.getTransform().setLocalPosition(new vec3(0, -2.2, 0.06));
        const pill = pillObj.createComponent(RoundedRectangle.getTypeName()) as RoundedRectangle;
        pill.initialize();
        pill.size = new vec2(4.6, 2.1);
        pill.cornerRadius = 1.05;
        pill.backgroundColor = pillBg;
        pill.blendMode = RoundedRectBlendMode.Normal;
        pill.renderOrder = 23;
        pill.border = true;
        pill.borderSize = 0.06;
        pill.borderColor = youColor;

        const labelObj = createChildSceneObjectWithParentLayer("You Label", beacon);
        labelObj.getTransform().setLocalPosition(new vec3(0, -2.2, 0.14));
        const label = labelObj.createComponent("Component.Text");
        label.text = "YOU";
        label.size = 36;
        label.weight = 800;
        label.textFill.color = white;
        label.depthTest = false;
        label.renderOrder = 25;
    }

    /**
     * 4-quad invisible GPU depth-only mask framing the exact viewport opening.
     * Renders at renderOrder = 10 (after glass=2, before map lines=12 & trains=16) with depthWrite=true and alpha=0,
     * clipping every single rail and train pixel-perfectly at the window borders with zero chunk popping!
     */
    private buildDepthMask(): void {
        const maskRoot = createChildSceneObjectWithParentLayer("Map Depth Mask", this.frame);
        maskRoot.getTransform().setLocalPosition(new vec3(0, 0, 2.2));

        const mat = this.railMaterial.clone();
        mat.mainPass.baseColor = new vec4(0, 0, 0, 0);
        mat.mainPass.blendMode = BlendMode.Normal;
        mat.mainPass.depthTest = true;
        mat.mainPass.depthWrite = true;

        const pad = 4000;
        this.makeMaskQuad("Mask Top", maskRoot, viewportCenterX, viewportTop + pad * 0.5, pad * 2, pad, mat);
        this.makeMaskQuad("Mask Bottom", maskRoot, viewportCenterX, viewportBottom - pad * 0.5, pad * 2, pad, mat);
        this.makeMaskQuad("Mask Left", maskRoot, viewportLeft - pad * 0.5, viewportCenterY, pad, viewportHalfH * 2 + 2, mat);
        this.makeMaskQuad("Mask Right", maskRoot, viewportRight + pad * 0.5, viewportCenterY, pad, viewportHalfH * 2 + 2, mat);
    }

    private makeViewCone(name: string, parent: SceneObject, radius: number, color: vec4, renderOrder: number): SceneObject {
        const builder = new MeshBuilder([{ name: "position", components: 3 }]);
        builder.topology = MeshTopology.Triangles;
        builder.indexType = MeshIndexType.UInt16;
        const segments = 12;
        const spread = 0.52; // ~60 deg FOV wedge pointing UP (+Y)
        const vertices = [0, 0, 0];
        const indices: number[] = [];
        for (let i = 0; i <= segments; i++) {
            const angle = Math.PI * 0.5 - spread + (i / segments) * spread * 2;
            vertices.push(Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
            if (i > 0) indices.push(0, i, i + 1);
        }
        builder.appendVerticesInterleaved(vertices);
        builder.appendIndices(indices);
        builder.updateMesh();

        const obj = createChildSceneObjectWithParentLayer(name, parent);
        const visual = obj.createComponent("Component.RenderMeshVisual");
        visual.mesh = builder.getMesh();
        const mat = this.railMaterial.clone();
        mat.mainPass.baseColor = color;
        mat.mainPass.blendMode = BlendMode.Normal;
        mat.mainPass.depthTest = false;
        mat.mainPass.depthWrite = false;
        visual.mainMaterial = mat;
        visual.renderOrder = renderOrder;
        return obj;
    }

    private makeMaskQuad(name: string, parent: SceneObject, cx: number, cy: number, w: number, h: number, mat: Material): void {
        const hw = w * 0.5;
        const hh = h * 0.5;
        const builder = new MeshBuilder([{ name: "position", components: 3 }]);
        builder.topology = MeshTopology.Triangles;
        builder.indexType = MeshIndexType.UInt16;
        builder.appendVerticesInterleaved([
            cx - hw, cy - hh, 0,
            cx + hw, cy - hh, 0,
            cx + hw, cy + hh, 0,
            cx - hw, cy + hh, 0
        ]);
        builder.appendIndices([0, 1, 2, 0, 2, 3]);
        builder.updateMesh();

        const obj = createChildSceneObjectWithParentLayer(name, parent);
        const visual = obj.createComponent("Component.RenderMeshVisual");
        visual.mesh = builder.getMesh();
        visual.mainMaterial = mat;
        visual.renderOrder = 10;
    }

    private makeDisc(name: string, parent: SceneObject, radius: number, color: vec4, renderOrder: number): SceneObject {
        const builder = new MeshBuilder([{ name: "position", components: 3 }]);
        builder.topology = MeshTopology.Triangles;
        builder.indexType = MeshIndexType.UInt16;
        const segments = 20;
        const vertices = [0, 0, 0];
        const indices: number[] = [];
        for (let i = 0; i <= segments; i++) {
            const angle = (i / segments) * Math.PI * 2;
            vertices.push(Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
            if (i > 0) indices.push(0, i, i + 1);
        }
        builder.appendVerticesInterleaved(vertices);
        builder.appendIndices(indices);
        builder.updateMesh();

        const obj = createChildSceneObjectWithParentLayer(name, parent);
        const visual = obj.createComponent("Component.RenderMeshVisual");
        visual.mesh = builder.getMesh();
        const mat = this.railMaterial.clone();
        mat.mainPass.baseColor = color;
        mat.mainPass.blendMode = BlendMode.Normal;
        mat.mainPass.depthTest = false;
        mat.mainPass.depthWrite = false;
        visual.mainMaterial = mat;
        visual.renderOrder = renderOrder;
        return obj;
    }

    private ease(t: number): number {
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }
}

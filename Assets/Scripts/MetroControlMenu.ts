import { FlexLayout } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexLayout";
import { FlexItem } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexItem";
import { FlexAlign, FlexDirection, FlexJustify } from "UIKit.lspkg/Scripts/Components/Layout2D/Flex/FlexTypes";
import { RoundedRectangle, RoundedRectBlendMode } from "UIKit.lspkg/Scripts/Visuals/RoundedRectangle/RoundedRectangle";
import { Button } from "UIKit.lspkg/Scripts/Components/Button/Button";
import { addContentToElement } from "UIKit.lspkg/Scripts/Components/Content/ElementContentFactory";
import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { createChildSceneObjectWithParentLayer } from "UIKit.lspkg/Scripts/Utility/SceneUtilities";

const ICON_MAP = requireAsset("../Icons/map.png") as Texture;
const ICON_SYNC = requireAsset("../Icons/sync.png") as Texture;
const ICON_DOWN = requireAsset("../Icons/keyboard_arrow_down.png") as Texture;
const ICON_UP = requireAsset("../Icons/keyboard_arrow_up.png") as Texture;

export type NetworkFilter = "all" | "metro" | "rer";

export type ControlMenuCallbacks = {
    onFilterChange: (filter: NetworkFilter) => void;
    onRefreshTraffic: () => void;
    onToggleMapWindow: (open: boolean) => void;
};

const panelWidth = 23.5;
const panelHeight = 37.2;
const launcherWidth = 17.5;
const launcherHeight = 6.8;
const headerHeight = 5.4;
const innerWidth = panelWidth - 3.2; // 20.3 cm with clean 1.6 cm horizontal padding

const glassBg = new vec4(0.074, 0.091, 0.132, 0.96);
const borderCol = new vec4(0.62, 0.73, 0.88, 0.52);
const dividerCol = new vec4(0.44, 0.53, 0.69, 0.22);
const white = new vec4(0.97, 0.98, 1, 1);
const subdued = new vec4(0.72, 0.77, 0.87, 1);

export class MetroControlMenu {
    private readonly root: SceneObject;
    private readonly content: SceneObject;
    private readonly camera: SceneObject;
    private readonly callbacks: ControlMenuCallbacks;

    private launcher?: SceneObject;
    private launcherCanvas?: CanvasController;
    private body?: SceneObject;
    private canvas?: CanvasController;

    private filterButtons = new Map<NetworkFilter, Button>();
    private mapButton?: Button;
    private mapButtonText?: ReturnType<typeof addContentToElement>;
    private statusLabel?: Text;

    private minimized = false;
    private filter: NetworkFilter = "all";
    private mapWindowOpen = false;
    private hasPose = false;
    private openProgress = 1;

    constructor(parent: SceneObject, camera: SceneObject, callbacks: ControlMenuCallbacks) {
        this.camera = camera;
        this.callbacks = callbacks;

        this.root = global.scene.createSceneObject("Metro Control Menu");
        this.root.setParent(parent);
        this.root.layer = camera.layer;

        this.content = createChildSceneObjectWithParentLayer("Control Menu Content", this.root);
        this.buildLauncher();
        this.buildPanel();
        this.follow(1);
    }

    update(delta: number): void {
        this.follow(delta);
    }

    setMapWindowOpen(open: boolean): void {
        this.mapWindowOpen = open;
        this.refreshMapButtonVisual();
    }

    setVisible(visible: boolean): void {
        this.root.enabled = visible;
    }

    setFilterFromExternal(next: NetworkFilter): void {
        this.filter = next;
        this.refreshFilterVisuals();
    }

    setStatus(message: string): void {
        if (this.statusLabel) this.statusLabel.text = message;
    }

    private setMinimized(value: boolean): void {
        this.minimized = value;
        this.openProgress = 0;
        if (this.body) this.body.enabled = !value;
        if (this.launcher) this.launcher.enabled = value;
    }

    private setFilter(next: NetworkFilter): void {
        if (this.filter === next) return;
        this.filter = next;
        this.refreshFilterVisuals();
        this.callbacks.onFilterChange(next);
    }

    private refreshFilterVisuals(): void {
        for (const [mode, btn] of this.filterButtons) {
            btn.setVariant({
                theme: "System3",
                shape: "Capsule",
                style: mode === this.filter ? "Primary" : "Secondary"
            });
        }
    }

    private refreshMapButtonVisual(): void {
        if (this.mapButtonText) {
            this.mapButtonText.text = this.mapWindowOpen ? "Close 3D Map" : "3D Map View";
        }
        this.mapButton?.setVariant({
            theme: "System3",
            shape: "Capsule",
            style: this.mapWindowOpen ? "Secondary" : "Primary"
        });
    }

    private follow(delta: number): void {
        const pose = this.camera.getTransform();
        const rotation = pose.getWorldRotation();
        const root = this.root.getTransform();
        // Symmetrically paired with Schedule board on the right at z = -155, subtle cockpit cant (+4.5 deg)
        const offset = this.minimized
            ? new vec3(-24.5 - (panelWidth - launcherWidth) / 2, 6 + (panelHeight - launcherHeight) / 2, -155)
            : new vec3(-24.5, 6, -155);
        const targetPos = pose.getWorldPosition().add(rotation.multiplyVec3(offset));
        const targetRot = rotation.multiply(quat.fromEulerAngles(0, 0.08, 0));
        const blend = this.hasPose ? 1 - Math.exp(-Math.max(0, delta) / 0.17) : 1;
        root.setWorldPosition(vec3.lerp(root.getWorldPosition(), targetPos, blend));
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
        const launcher = createChildSceneObjectWithParentLayer("Control Launcher", this.content);
        this.launcher = launcher;
        this.launcherCanvas = new CanvasController(launcher);
        this.launcherCanvas.ensure(new vec2(launcherWidth, launcherHeight));
        const glass = createChildSceneObjectWithParentLayer("Launcher Glass", launcher);
        this.surface(glass, launcherWidth, launcherHeight, 3.25, glassBg, 58, true);
        const header = createChildSceneObjectWithParentLayer("Launcher Header", launcher);
        header.getTransform().setLocalPosition(new vec3(0, 0, 0.08));
        this.makeHeader(header, launcherWidth - 2.4, true);
        launcher.enabled = this.minimized;
    }

    private buildPanel(): void {
        const body = createChildSceneObjectWithParentLayer("Control Panel Surface", this.content);
        this.body = body;
        this.canvas = new CanvasController(body);
        this.canvas.ensure(new vec2(panelWidth, panelHeight));
        const back = createChildSceneObjectWithParentLayer("Control Glass", body);
        this.surface(back, panelWidth, panelHeight, 3.7, glassBg, 58, true);

        const stack = createChildSceneObjectWithParentLayer("Control Stack", body);
        stack.getTransform().setLocalPosition(new vec3(0, 0, 0.12));
        // Total children height = 5.4 + 0.3 + 2.2 + 4.0 + 0.3 + 2.2 + 4.4 + 0.3 + 4.2 + 2.4 + 9*0.85 = 33.35 <= 35.5 - 2.0
        const layout = this.layout(stack, innerWidth, panelHeight - 2.2, FlexDirection.Column, 0.85);
        layout.justifyContent = FlexJustify.Center;

        // Header
        const header = this.item(stack, "Control Header", innerWidth, headerHeight);
        this.makeHeader(header, innerWidth, false);

        // Divider
        const div1 = this.item(stack, "Divider 1", innerWidth, 0.3);
        this.surface(div1, innerWidth - 0.4, 0.08, 0.04, dividerCol, 60);

        // Network filter section (native Snap OS System3 Capsule buttons — zero double borders!)
        const filterLabel = this.item(stack, "Filter Heading", innerWidth, 2.2);
        this.text(filterLabel, "NETWORK", 46, 700, subdued);

        const filterRow = this.item(stack, "Filter Buttons", innerWidth, 4.0);
        const filterLayout = this.layout(filterRow, innerWidth, 4.0, FlexDirection.Row, 0.55);
        filterLayout.justifyContent = FlexJustify.SpaceBetween;
        const btnW = (innerWidth - 1.1) / 3;
        this.makeFilterButton(filterRow, "All", "all", btnW, 3.8);
        this.makeFilterButton(filterRow, "Métro", "metro", btnW, 3.8);
        this.makeFilterButton(filterRow, "RER", "rer", btnW, 3.8);
        filterLayout.refreshChildren();

        // Divider
        const div2 = this.item(stack, "Divider 2", innerWidth, 0.3);
        this.surface(div2, innerWidth - 0.4, 0.08, 0.04, dividerCol, 60);

        // 3D Map Window CTA (Primary Capsule button)
        const mapHeading = this.item(stack, "Map Heading", innerWidth, 2.2);
        this.text(mapHeading, "SPATIAL MAP", 46, 700, subdued);

        const mapSlot = this.item(stack, "Map View Slot", innerWidth, 4.4);
        const mapRes = this.makeNativeButton(mapSlot, "3D Map View", innerWidth, 4.2, "Primary", 58, () => {
            this.mapWindowOpen = !this.mapWindowOpen;
            this.refreshMapButtonVisual();
            this.callbacks.onToggleMapWindow(this.mapWindowOpen);
        }, ICON_MAP);
        this.mapButton = mapRes.button;
        this.mapButtonText = mapRes.content;

        // Divider
        const div3 = this.item(stack, "Divider 3", innerWidth, 0.3);
        this.surface(div3, innerWidth - 0.4, 0.08, 0.04, dividerCol, 60);

        // Refresh Traffic action (Secondary Capsule button with crisp sync icon)
        const refreshSlot = this.item(stack, "Refresh Slot", innerWidth, 4.2);
        this.makeNativeButton(refreshSlot, "Refresh Traffic", innerWidth, 4.0, "Secondary", 56, () => {
            this.setStatus("Refreshing...");
            this.callbacks.onRefreshTraffic();
        }, ICON_SYNC);

        // Status footer — cleanly inside card padding
        const statusSlot = this.item(stack, "Status Slot", innerWidth, 2.4);
        this.statusLabel = this.text(statusSlot, "Live / GTFS ready", 44, 500, subdued);

        layout.refreshChildren();
        this.refreshFilterVisuals();
        this.refreshMapButtonVisual();
        body.enabled = !this.minimized;
    }

    private makeHeader(header: SceneObject, width: number, compact: boolean): void {
        const row = this.layout(header, width, headerHeight, FlexDirection.Row, 0);
        row.justifyContent = FlexJustify.SpaceBetween;
        const title = this.item(header, "Control Title", compact ? 10.2 : 14.5, headerHeight);
        // Keep title consistently "Controls" in both collapsed and expanded states
        this.text(title, "Controls", compact ? 76 : 82, 700, white);
        const control = this.item(header, compact ? "Expand Controls" : "Collapse Controls", 4.6, 4.6);
        this.roundControl(control, compact ? "Expand" : "Collapse", compact ? ICON_DOWN : ICON_UP, () => this.setMinimized(!compact));
        row.refreshChildren();
    }

    private roundControl(parent: SceneObject, name: string, icon: Texture, onTrigger: () => void): void {
        const node = createChildSceneObjectWithParentLayer(name, parent);
        const button = node.createComponent(Button.getTypeName()) as Button;
        button.setVariant({ theme: "System3", shape: "Round", style: "Secondary" });
        const diameter = 4.3;
        button.size = new vec3(diameter, diameter, 0.8);
        button.initialize();
        button.renderOrder = 69;
        const content = addContentToElement(node, {
            leadingIcon: icon,
            iconLayout: "left",
            sizeOverride: new vec2(diameter, diameter)
        });
        content.leadingIconSize = 2.3;
        content.renderOrder = 70;
        button.onTriggerUp.add(onTrigger);
    }

    private makeFilterButton(parent: SceneObject, labelText: string, mode: NetworkFilter, width: number, height: number): void {
        const slot = this.item(parent, "Filter " + labelText, width, height);
        const res = this.makeNativeButton(slot, labelText, width, height, mode === this.filter ? "Primary" : "Secondary", 54, () => {
            this.setFilter(mode);
        });
        this.filterButtons.set(mode, res.button);
    }

    private makeNativeButton(
        parent: SceneObject,
        labelText: string,
        width: number,
        height: number,
        style: "Primary" | "Secondary",
        textSize: number,
        onTrigger: () => void,
        icon?: Texture
    ): { button: Button; content: ReturnType<typeof addContentToElement> } {
        const btnNode = createChildSceneObjectWithParentLayer("Btn " + labelText, parent);
        const button = btnNode.createComponent(Button.getTypeName()) as Button;
        button.setVariant({ theme: "System3", shape: "Capsule", style });
        button.size = new vec3(width, height, 0.75);
        button.initialize();
        button.renderOrder = 64;

        const content = addContentToElement(btnNode, {
            text: labelText,
            leadingIcon: icon,
            iconLayout: icon ? "left" : undefined,
            spacing: icon ? 0.65 : 0,
            textSize,
            sizeOverride: new vec2(width - 1.2, height)
        });
        if (icon) content.leadingIconSize = 1.9;
        content.renderOrder = 66;
        content.useTextColorOverride = true;
        content.textColorOverride = white;
        button.onTriggerUp.add(onTrigger);
        return { button, content };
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
        text.renderOrder = 66;
        return text;
    }

    private surface(object: SceneObject, width: number, height: number, radius: number, color: vec4,
        order: number, edge = false): RoundedRectangle {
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
            rect.borderColor = borderCol;
        }
        return rect;
    }
}

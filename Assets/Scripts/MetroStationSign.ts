type LineBadge = { number: string; color: vec4 };

export type MetroStationSign = {
    anchor: SceneObject;
    plaque: SceneObject;
    mast: SceneObject;
    mastHeight: number;
    appear: number;
    setOpacity: (opacity: number) => void;
};

const defaultMastHeight = 145;
const plaqueHeight = 81;
const referenceDistance = 1450;
const appearDuration = 0.28;
const maxElevationSlope = Math.tan(6 * Math.PI / 180);

export function makeMetroStationSign(parent: SceneObject, layer: LayerSet, source: Material, position: vec3,
    badges: LineBadge[], stationName: string, objectName = stationName + " Station Sign",
    mastHeight = defaultMastHeight): MetroStationSign {
    const panels: Array<{ material: Material; color: vec4 }> = [];
    const labels: Text[] = [];
    let lastOpacity = -1;

    function make(name: string, host: SceneObject): SceneObject {
        const object = global.scene.createSceneObject(name);
        object.setParent(host);
        object.layer = layer;
        return object;
    }

    function panel(name: string, host: SceneObject, width: number, height: number, radius: number, color: vec4, z: number): SceneObject {
        const builder = new MeshBuilder([{ name: "position", components: 3 }]);
        builder.topology = MeshTopology.Triangles;
        builder.indexType = MeshIndexType.UInt16;
        const vertices = [0, 0, z];
        const indices: number[] = [];
        const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
        corners.forEach(([x, y], corner) => {
            const centerX = x * (width / 2 - radius);
            const centerY = y * (height / 2 - radius);
            for (let step = 0; step <= (radius * 2 === width ? 7 : 8); step++) {
                const angle = (corner + step / 8) * Math.PI / 2;
                vertices.push(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius, z);
            }
        });
        const rim = vertices.length / 3 - 1;
        for (let index = 1; index <= rim; index++) indices.push(0, index, index === rim ? 1 : index + 1);
        builder.appendVerticesInterleaved(vertices);
        builder.appendIndices(indices);
        builder.updateMesh();
        const object = make(name, host);
        const visual = object.createComponent("Component.RenderMeshVisual");
        visual.mesh = builder.getMesh();
        const material = source.clone();
        material.mainPass.baseColor = new vec4(color.x, color.y, color.z, 0);
        material.mainPass.blendMode = BlendMode.Normal;
        material.mainPass.depthTest = false;
        material.mainPass.depthWrite = false;
        visual.mainMaterial = material;
        visual.renderOrder = 30 + Math.round(z);
        panels.push({ material, color });
        return object;
    }

    function label(value: string, host: SceneObject, x: number, size: number, weight: number): void {
        const object = make(value, host);
        object.getTransform().setLocalPosition(new vec3(x, 0, 10));
        const text = object.createComponent("Component.Text");
        text.text = value;
        text.size = size;
        text.weight = weight;
        text.textFill.color = new vec4(1, 1, 1, 0);
        text.depthTest = false;
        text.renderOrder = 46;
        labels.push(text);
    }

    const sign = make(objectName, parent);
    sign.getTransform().setLocalPosition(position);
    sign.enabled = false;
    const plaque = make("Station Sign Plaque", sign);
    panel("Station Sign Border", plaque, 327, plaqueHeight, 25, new vec4(0.48, 0.58, 0.71, 0.83), 1);
    panel("Station Sign Face", plaque, 323, 77, 23, new vec4(0.037, 0.059, 0.11, 0.98), 2);
    const mast = panel("Station Sign Mast", sign, 5, mastHeight, 2, new vec4(0.74, 0.83, 0.94, 1), 0);
    mast.getTransform().setLocalPosition(new vec3(0, mastHeight / 2, 0));

    const badgeStart = badges.length === 1 ? -110 : -131;
    const badgeSpacing = badges.length > 3 ? 32 : 42;
    badges.forEach(({ number, color }, index) => {
        const badge = make("Line " + number + " Badge", plaque);
        badge.getTransform().setLocalPosition(new vec3(badgeStart + index * badgeSpacing, 0, 0));
        const size = badges.length > 3 ? 28 : 36;
        panel("Colored Line Disc", badge, size, size, size / 2, color, 4);
        label(number, badge, 0, badges.length > 3 ? 650 : 760, 700);
    });
    const textX = 23 + Math.max(0, badges.length - 1) * 15;
    const textSize = Math.min(760, Math.max(420, (285 - textX * 2) * 70 / Math.max(12, stationName.length)));
    label(stationName, plaque, textX, textSize, 700);
    return {
        anchor: sign, plaque, mast, mastHeight, appear: 0,
        setOpacity: opacity => {
            if (Math.abs(lastOpacity - opacity) < 0.001) return;
            lastOpacity = opacity;
            for (const { material, color } of panels) {
                material.mainPass.baseColor = new vec4(color.x, color.y, color.z, color.w * opacity);
            }
            const textColor = new vec4(1, 1, 1, opacity);
            for (const text of labels) text.textFill.color = textColor;
        }
    };
}

export function updateMetroStationSign(station: MetroStationSign, viewer: vec3, visible: boolean, delta: number): boolean {
    const step = Math.min(delta, 0.05) / appearDuration;
    station.appear = visible ? Math.min(1, station.appear + step) : Math.max(0, station.appear - step);
    const opacity = station.appear * station.appear * (3 - 2 * station.appear);
    station.anchor.enabled = opacity > 0.001;
    if (!station.anchor.enabled) return visible || station.appear > 0;
    station.setOpacity(opacity);

    const anchor = station.anchor.getTransform();
    const offset = viewer.sub(anchor.getWorldPosition());
    const horizontalDistance = Math.hypot(offset.x, offset.z);
    if (horizontalDistance > 1) {
        const facing = new vec3(offset.x / horizontalDistance, 0, offset.z / horizontalDistance);
        anchor.setWorldRotation(quat.lookAt(facing, vec3.up()));
    }

    const scale = Math.max(50, horizontalDistance) / referenceDistance;
    const animatedScale = scale * (0.94 + 0.06 * opacity);
    const halfHeight = plaqueHeight * animatedScale / 2;
    const elevationRange = horizontalDistance * maxElevationSlope;
    const centerHeight = Math.max(halfHeight, offset.y - elevationRange,
        Math.min(station.mastHeight + halfHeight, offset.y + elevationRange));
    const plaque = station.plaque.getTransform();
    plaque.setLocalPosition(new vec3(0, centerHeight, 0));
    plaque.setLocalScale(new vec3(animatedScale, animatedScale, animatedScale));
    if (horizontalDistance > 1) {
        const facing = new vec3(offset.x, offset.y - centerHeight, offset.z).normalize();
        plaque.setWorldRotation(quat.lookAt(facing, vec3.up()));
    }

    const mastLength = centerHeight - halfHeight;
    const mast = station.mast.getTransform();
    mast.setLocalPosition(new vec3(0, mastLength / 2, 0));
    mast.setLocalScale(new vec3(scale, mastLength / station.mastHeight, 1));
    return true;
}

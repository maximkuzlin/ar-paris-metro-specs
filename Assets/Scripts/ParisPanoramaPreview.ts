const imageCenterHeading = 24 * Math.PI / 180;

const SLICE_TEXTURES: Texture[] = [
    requireAsset("../Panorama/Paris360_Slice_0.jpg") as Texture,
    requireAsset("../Panorama/Paris360_Slice_1.jpg") as Texture,
    requireAsset("../Panorama/Paris360_Slice_2.jpg") as Texture,
    requireAsset("../Panorama/Paris360_Slice_3.jpg") as Texture,
    requireAsset("../Panorama/Paris360_Slice_4.jpg") as Texture,
    requireAsset("../Panorama/Paris360_Slice_5.jpg") as Texture
];

function buildSliceMesh(uStart: number, uEnd: number): RenderMesh {
    const longitudeSteps = 16;
    const latitudeSteps = 48;
    const radius = 4500;
    const vertices: number[] = [];
    const indices: number[] = [];
    const builder = new MeshBuilder([
        { name: "position", components: 3 },
        { name: "texture0", components: 2 }
    ]);
    builder.topology = MeshTopology.Triangles;
    builder.indexType = MeshIndexType.UInt16;

    for (let row = 0; row <= latitudeSteps; row++) {
        const v = row / latitudeSteps;
        const elevation = Math.PI * (0.5 - v);
        const ring = Math.cos(elevation) * radius;
        const height = Math.sin(elevation) * radius;
        for (let column = 0; column <= longitudeSteps; column++) {
            const localU = column / longitudeSteps;
            const globalU = uStart + (uEnd - uStart) * localU;
            const heading = imageCenterHeading + (globalU - 0.5) * 2 * Math.PI;
            // Slight inward UV clamp prevents trilinear Repeat sampler seam bleeding between slices
            const uvU = 0.001 + localU * 0.998;
            vertices.push(Math.sin(heading) * ring, height, -Math.cos(heading) * ring, uvU, 1 - v);

            if (row && column) {
                const lowerRight = row * (longitudeSteps + 1) + column;
                const upperRight = lowerRight - longitudeSteps - 1;
                if (row > 1) indices.push(upperRight - 1, lowerRight - 1, upperRight);
                if (row < latitudeSteps) indices.push(upperRight, lowerRight - 1, lowerRight);
            }
        }
    }

    builder.appendVerticesInterleaved(vertices);
    builder.appendIndices(indices);
    builder.updateMesh();
    return builder.getMesh();
}

export function makeParisPanorama(parent: SceneObject, layer: LayerSet, material: Material): SceneObject {
    const panorama = global.scene.createSceneObject("AI Paris 360 Preview");
    panorama.setParent(parent);
    panorama.layer = layer;

    const count = SLICE_TEXTURES.length;
    for (let i = 0; i < count; i++) {
        const slice = global.scene.createSceneObject("Panorama Slice " + i);
        slice.setParent(panorama);
        slice.layer = layer;
        const visual = slice.createComponent("Component.RenderMeshVisual");
        visual.mesh = buildSliceMesh(i / count, (i + 1) / count);
        const mat = material.clone();
        mat.mainPass.baseTex = SLICE_TEXTURES[i];
        visual.mainMaterial = mat;
        visual.renderOrder = -100;
    }

    return panorama;
}

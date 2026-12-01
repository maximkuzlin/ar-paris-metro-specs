const origin = Object.freeze({
    latitude: 48.8661804,
    longitude: 2.3525054
});

const degreesPerCentimeter = 180 / (Math.PI * 637813700);
const longitudeDegreesPerCentimeter =
    degreesPerCentimeter / Math.cos(origin.latitude * Math.PI / 180);

function getPreviewLocation(cameraPosition, cameraForward, previewOrigin = origin) {
    const horizontalLength = Math.hypot(cameraForward.x, cameraForward.z);
    const heading = horizontalLength > 0.000001
        ? (Math.atan2(cameraForward.x, -cameraForward.z) * 180 / Math.PI + 360) % 360
        : null;

    return {
        latitude: previewOrigin.latitude - cameraPosition.z * degreesPerCentimeter,
        longitude: previewOrigin.longitude + cameraPosition.x * longitudeDegreesPerCentimeter,
        heading
    };
}

if (typeof module !== "undefined") {
    module.exports = { origin, getPreviewLocation };
}

if (typeof script !== "undefined") {
    require("LensStudio:RawLocationModule");
}

const isPreview = typeof script !== "undefined" && global.deviceInfoSystem.isEditor();

if (isPreview) {
    const transform = script.getSceneObject().getTransform();
    const forward = new vec3(0, 0, -1);
    let previewOrigin = origin;
    let cameraOrigin = vec3.zero();
    let worldToGeographic = quat.fromEulerAngles(0, 0, 0);
    let lastReading = "";

    script.setPreviewOrigin = (location, cameraPosition, geographicRotation) => {
        previewOrigin = location;
        cameraOrigin = cameraPosition;
        worldToGeographic = geographicRotation;
    };
    script.getLocation = () => getPreviewLocation(
        worldToGeographic.multiplyVec3(transform.getWorldPosition().sub(cameraOrigin)),
        worldToGeographic.multiplyVec3(transform.getWorldRotation().multiplyVec3(forward)),
        previewOrigin
    );

    const sample = script.createEvent("DelayedCallbackEvent");
    sample.bind(() => {
        const { latitude, longitude, heading } = script.getLocation();
        const bearing = heading === null ? "—" : (Math.round(heading) % 360) + "°";
        const reading = latitude.toFixed(6) + ", " + longitude.toFixed(6) + " | " + bearing;
        if (reading !== lastReading) {
            print("Paris Preview | " + reading);
            lastReading = reading;
        }
        sample.reset(0.5);
    });
    sample.reset(0.5);
}

if (typeof script !== "undefined" && !isPreview) {
    let location = null;
    let orientation = null;
    script.getLocation = () => {
        const now = Date.now();
        return location && now - location.timestamp < 30000
            ? { ...location, yaw: orientation && now - orientation.timestamp < 12000 ? orientation.yaw : null }
            : null;
    };

    script.createEvent("OnStartEvent").bind(() => {
        const service = GeoLocation.createLocationService();
        service.accuracy = GeoLocationAccuracy.Navigation;
        const transform = script.getSceneObject().getTransform();
        const cameraForward = new vec3(0, 0, -1);
        service.onNorthAlignedOrientationUpdate.add((northAligned, accuracy) => {
            if (accuracy !== undefined && accuracy < CompassTrackingData.Accuracy.Low) return;
            const forward = transform.getWorldRotation().multiplyVec3(cameraForward);
            if (Math.hypot(forward.x, forward.z) < 0.3) return;
            const heading = GeoLocation.getNorthAlignedHeading(northAligned);
            if (!Number.isFinite(heading)) return;
            orientation = {
                yaw: heading * Math.PI / 180 - Math.atan2(forward.x, -forward.z),
                timestamp: Date.now()
            };
        });

        const poll = script.createEvent("DelayedCallbackEvent");
        poll.bind(() => {
            service.getCurrentPosition(position => {
                if (Number.isFinite(position.latitude) && Number.isFinite(position.longitude)) {
                    location = {
                        latitude: position.latitude,
                        longitude: position.longitude,
                        accuracy: position.horizontalAccuracy,
                        timestamp: position.timestamp ? position.timestamp.getTime() : Date.now()
                    };
                }
                poll.reset(1);
            }, () => poll.reset(2));
        });
        poll.reset(0);
    });
}

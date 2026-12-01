export type Forecast = {
    id: string;
    arrival: number;
    departure: number;
    atPlatform: boolean;
    reportedTime?: number;
    destination?: string;
    source: "live" | "scheduled" | "demo";
};

export type RunningProfile = { acceleration: number; braking: number; approachSpeed: number };

export type StopPlan = {
    forecast: Forecast;
    enter: number;
    distance: number;
    speed: number;
    profile: RunningProfile;
};

export type StopMotion = { distance: number; speed: number; phase: "approach" | "dwell" | "depart" };

const finalApproachDistance = 12000;

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

export function runSeconds(distance: number): number {
    return Math.max(12, distance / 900);
}

export function exitSeconds(distance: number): number {
    return Math.max(12, distance / 1120);
}

function travel(span: number, seconds: number, elapsed: number, initialSpeed: number,
    acceleration: number, finalSpeed?: number): { distance: number; speed: number } {
    if (span <= 0) return { distance: 0, speed: 0 };
    const average = span / seconds;
    const startRamp = Math.min(seconds * 0.3, 0.1 + Math.abs(average - initialSpeed) / acceleration,
        span / Math.max(1, initialSpeed));
    const endRamp = finalSpeed === undefined ? 0 : Math.min(seconds * 0.3,
        0.1 + Math.abs(finalSpeed - average) / acceleration, span / Math.max(1, finalSpeed));
    const cruise = (span - (initialSpeed * startRamp + (finalSpeed ?? 0) * endRamp) / 2) /
        (seconds - (startRamp + endRamp) / 2);
    if (elapsed <= startRamp) {
        const speed = initialSpeed + (cruise - initialSpeed) * elapsed / startRamp;
        return { distance: elapsed * (initialSpeed + speed) / 2, speed };
    }
    if (finalSpeed !== undefined && elapsed > seconds - endRamp) {
        const remaining = seconds - elapsed;
        const speed = finalSpeed + (cruise - finalSpeed) * remaining / endRamp;
        return { distance: span - remaining * (finalSpeed + speed) / 2, speed };
    }
    return { distance: startRamp * (initialSpeed + cruise) / 2 + (elapsed - startRamp) * cruise, speed: cruise };
}

function finalApproach(distance: number, profile: RunningProfile) {
    const speed = Math.min(profile.approachSpeed, Math.sqrt(2 * profile.braking * distance));
    const brakingTime = speed / profile.braking;
    const brakingDistance = speed * brakingTime / 2;
    return { speed, brakingTime, duration: (distance - brakingDistance) / speed + brakingTime };
}

export function makeStopPlan(forecast: Forecast, start: number, stop: number, now: number,
    profile: RunningProfile = { acceleration: 90, braking: 225, approachSpeed: 1000 }): StopPlan {
    const enter = forecast.arrival - runSeconds(stop - start) * 1000;
    return forecast.atPlatform
        ? { forecast: { ...forecast, arrival: Math.min(now, forecast.arrival) }, enter: now, distance: stop, speed: 0, profile }
        : { forecast, enter, distance: start, speed: 0, profile };
}

export function sampleStop(plan: StopPlan, stop: number, exit: number, now: number): StopMotion | null {
    if (now < plan.enter) return null;
    const { arrival, departure } = plan.forecast;
    if (now < arrival) {
        const finalDistance = Math.min(finalApproachDistance, stop - plan.distance);
        if (finalDistance <= 0) return { distance: stop, speed: 0, phase: "approach" };
        const totalTime = (arrival - plan.enter) / 1000;
        const remaining = (arrival - now) / 1000;
        const final = finalApproach(finalDistance, plan.profile);
        const finalTime = Math.min(final.duration, totalTime);
        const timeScale = final.duration / finalTime;

        if (remaining > finalTime) {
            const leg = travel(stop - plan.distance - finalDistance, totalTime - finalTime,
                totalTime - remaining, plan.speed, plan.profile.acceleration, final.speed * timeScale);
            return { distance: plan.distance + leg.distance, speed: leg.speed, phase: "approach" };
        }

        const adjusted = remaining * timeScale;
        const speed = final.speed * Math.min(1, adjusted / final.brakingTime);
        const distanceToStop = adjusted <= final.brakingTime ? adjusted * speed / 2
            : final.speed * (adjusted - final.brakingTime / 2);
        return { distance: stop - distanceToStop, speed: speed * timeScale, phase: "approach" };
    }
    if (now <= departure) return { distance: stop, speed: 0, phase: "dwell" };

    const seconds = exitSeconds(exit - stop);
    const elapsed = (now - departure) / 1000;
    if (elapsed >= seconds) return null;
    const leg = travel(exit - stop, seconds, elapsed, 0, plan.profile.acceleration);
    return { distance: stop + leg.distance, speed: leg.speed, phase: "depart" };
}

export function retimeStop(plan: StopPlan, forecast: Forecast, stop: number, exit: number, now: number): StopPlan {
    const motion = sampleStop(plan, stop, exit, now);
    if (!motion || motion.phase === "depart") return plan;
    if (motion.phase === "dwell") {
        return { ...plan, forecast: { ...forecast, arrival: plan.forecast.arrival, departure: Math.max(now, forecast.departure) } };
    }
    const remainingDistance = stop - motion.distance;
    if (remainingDistance <= finalApproachDistance) {
        return { ...plan, forecast: { ...forecast, arrival: plan.forecast.arrival,
            departure: Math.max(forecast.departure, plan.forecast.arrival + 1000) } };
    }
    if (Math.abs(forecast.arrival - plan.forecast.arrival) < 100 && !forecast.atPlatform) return { ...plan, forecast };

    const arrival = forecast.atPlatform ? Math.min(now, forecast.arrival) : forecast.arrival;
    const finalTime = finalApproach(finalApproachDistance, plan.profile).duration;
    const upstreamTime = Math.max(1, (remainingDistance - finalApproachDistance) / 1750);
    const feasibleArrival = Math.max(arrival, now + (upstreamTime + finalTime) * 1000);
    return {
        forecast: { ...forecast, arrival: feasibleArrival, departure: Math.max(forecast.departure, feasibleArrival + 1000) },
        enter: now,
        distance: motion.distance,
        speed: motion.speed,
        profile: plan.profile
    };
}

export function selectTrainVisits(forecasts: Forecast[], now: number, lastArrival: number) {
    const upcoming = forecasts.filter(forecast => forecast.arrival > lastArrival + 15000 && forecast.departure >= now);
    return {
        next: upcoming.find(forecast => forecast.atPlatform) ?? upcoming[0],
        leaving: forecasts.filter(forecast => !forecast.atPlatform && forecast.departure < now &&
            forecast.departure >= now - 35000).sort((a, b) => b.departure - a.departure)[0]
    };
}

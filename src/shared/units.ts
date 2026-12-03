export const KPH_TO_MPH = 0.621371;
export const KG_TO_LBS = 2.20462;

export function kphToMph(kph: number): number {
  return Math.round(kph * KPH_TO_MPH * 10) / 10;
}

export function cToF(celsius: number): number {
  return Math.round(((celsius * 9) / 5 + 32) * 10) / 10;
}

export function kgToLbs(kg: number): number {
  return Math.round(kg * KG_TO_LBS * 10) / 10;
}

export function formatLapTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return "--:--.---";
  }
  const mins = Math.floor(seconds / 60);
  const rem = seconds - mins * 60;
  const secs = Math.floor(rem);
  const ms = Math.round((rem - secs) * 1000);
  if (ms === 1000) {
    return `${mins}:${String(secs + 1).padStart(2, "0")}.000`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

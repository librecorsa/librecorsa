export type CockpitTelemetry = {
  speedKmh: number;
  throttle: number | null;
  brake: number | null;
  rpm: number | null;
  gear: number | null;
  hybrid?: HaloHybridTelemetry;
};

export type HaloHybridTelemetry = {
  batteryPercent?: number; powerKw?: number; boost?: boolean;
  overtake?: "available" | "active" | "off"; aeroOpen?: boolean; turn?: number; turnDirection?: -1 | 0 | 1;
  turnShape?: number;
};

export const LIMITS = { sublayersPerConsumer: 8, markersPerConsumer: 2000, markersPerCall: 1000, routesPerConsumer: 16, legsPerRoute: 512,
  areaItems: 256, idsPerArea: 2000, avoid: 256, withinMaxJumps: 10, withinResult: 1024, distanceTargets: 256, skippedListed: 64, removeIds: 1000,
  defaultTtlMs: 3_600_000, maxTtlMs: 86_400_000 } as const;
export const STR = { layerId: 32, label: 40, itemId: 64, markerLabel: 24, text: 200, tag: 24, tags: 8, legend: 60, areaText: 400, name: 64 } as const;
// numbers: system ids integer 1..99999999; count integer 0..9999; at/expiresAt number 0..8.64e15 (ms); jumps integer 0..10; jdc integer 0..5

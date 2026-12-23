"use strict";

const fleetData = (() => {
  function usageValues(data) {
    const usage = data?.usage;
    const disk = Number.isFinite(usage?.diskUsedBytes) && usage.diskSizeBytes > 0
      ? 100 * usage.diskUsedBytes / usage.diskSizeBytes : null;
    const values = [usage?.cpuPercent, usage?.memoryPercent, disk];
    return values.map((value) => Number.isFinite(value) && value >= 0 && value <= 100 ? value : null);
  }

  return { usageValues };
})();

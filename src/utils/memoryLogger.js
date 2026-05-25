const MB = 1024 * 1024;

const toMb = (value) => Number((value / MB).toFixed(1));

const formatDelta = (current, previous, key) => {
  if (!previous) return undefined;
  return Number(((current[key] - previous[key]) / MB).toFixed(1));
};

export function getMemorySnapshot() {
  const mem = process.memoryUsage();
  return {
    rss: mem.rss,
    heapUsed: mem.heapUsed,
    heapTotal: mem.heapTotal,
    external: mem.external,
    arrayBuffers: mem.arrayBuffers,
  };
}

export function logMemoryUsage(label, context = {}, previous = null) {
  const current = getMemorySnapshot();
  const payload = {
    ...context,
    rssMB: toMb(current.rss),
    heapUsedMB: toMb(current.heapUsed),
    heapTotalMB: toMb(current.heapTotal),
    externalMB: toMb(current.external),
    arrayBuffersMB: toMb(current.arrayBuffers),
  };

  if (previous) {
    payload.deltaRssMB = formatDelta(current, previous, "rss");
    payload.deltaHeapUsedMB = formatDelta(current, previous, "heapUsed");
    payload.deltaExternalMB = formatDelta(current, previous, "external");
    payload.deltaArrayBuffersMB = formatDelta(current, previous, "arrayBuffers");
  }

  console.info(`[MEMORY] ${label}`, payload);
  return current;
}

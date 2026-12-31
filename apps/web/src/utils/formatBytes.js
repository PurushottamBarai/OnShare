const units = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log2(bytes) / 10)));
  return Number((bytes / 1024 ** index).toFixed(1)) + ' ' + units[index];
}

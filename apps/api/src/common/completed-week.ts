export function utcWeekStart(date: Date): Date {
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday));
}

export function latestCompletedWeekStart(now = new Date()): Date {
  const start = utcWeekStart(now);
  start.setUTCDate(start.getUTCDate() - 7);
  return start;
}

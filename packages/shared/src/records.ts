export function mapRecord<
  T extends Record<string, unknown>,
  R extends { [K in keyof T]: unknown },
>(
  table: T,
  map: <K extends Extract<keyof T, string>>(key: K, entry: T[K]) => R[K],
): { [K in keyof T]: R[K] } {
  const pairs = [];
  for (const key in table) {
    if (Object.hasOwn(table, key)) pairs.push([key, map(key, table[key])]);
  }
  // Each key comes from the same table used to look up its mapped value.
  return Object.fromEntries(pairs) as { [K in keyof T]: R[K] };
}

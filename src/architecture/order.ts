// Use a fixed locale for displayed labels and break collation ties between distinct strings.
export function compareLabels(a: string, b: string) {
  return a.localeCompare(b, "en-US") || compareStableKeys(a, b);
}

// Persisted v1 identities and cycle witness selection use the original UTF-16 order.
export function compareStableKeys(a: string, b: string) {
  if (a < b) return -1;
  return a === b ? 0 : 1;
}

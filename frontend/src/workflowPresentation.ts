const localDateTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  timeZoneName: "shortOffset"
});

export function formatLocalTimestamp(value: string | undefined, fallback = "—") {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? localDateTime.format(timestamp) : fallback;
}

export function isTerminalWorkflow(status: string) {
  return status === "succeeded" || status === "incomplete" || status === "failed";
}

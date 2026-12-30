const full = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeStyle: 'short' });
const short = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const month = new Intl.DateTimeFormat('en-IN', { month: 'short' });
const time = new Intl.DateTimeFormat('en-IN', { weekday: 'long', hour: 'numeric', minute: '2-digit' });

export const formatFull = (iso) => full.format(new Date(iso));
export const formatShort = (iso) => short.format(new Date(iso));
export const formatDayTime = (iso) => time.format(new Date(iso));
export const dayAndMonth = (iso) => ({ day: new Date(iso).getDate(), month: month.format(new Date(iso)) });

/** ISO time to the local value a datetime-local input expects. */
export function toInputValue(iso) {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
/** The reverse. An empty input stays empty, so the server can explain it. */
export const fromInputValue = (value) => (value ? new Date(value).toISOString() : '');

const clock = new Intl.DateTimeFormat('en-IN', { timeStyle: 'medium' });

/** With seconds, so gate staff can tell "just now" from "an hour ago". */
export const formatClock = (date) => clock.format(new Date(date));

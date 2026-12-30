import { formatPaise } from '@eventsphere/shared';
import { memo, useRef, useState } from 'react';

const TIER_COLORS = [
  '#d6336c', '#0b8a6a', '#d98200', '#3661c9', '#8a4fbf',
  '#0a87a3', '#9a5b2c', '#5f7d12', '#b3261e', '#5c6670',
];
const STATE_TEXT = { available: 'available', held: 'held', sold: 'sold' };

const SEAT = 'M1 3a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1z';

/** Filled = available, tick = chosen, outline = held, small grey dot = sold. Never colour alone. */
function SeatShape({ state, color, x = 0, y = 0 }) {
  if (state === 'chosen') {
    return (
      <g transform={`translate(${x} ${y})`} fill="none">
        <path d={SEAT} fill="#123c33" stroke="#123c33" strokeWidth="1" />
        <path d="M3 5.2 4.5 6.8 7.2 3.4" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    );
  }
  if (state === 'sold') return <circle cx={x + 5} cy={y + 5} r="1.8" fill="#8b9c97" />;
  const held = state === 'held';
  return (
    <path
      transform={`translate(${x} ${y})`}
      d={SEAT}
      fill={held ? '#fff' : color}
      stroke={color}
      strokeWidth="1"
    />
  );
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The closest seat in the arrow's direction. Up and down skip the gaps between sections. */
function nextSeat(seats, from, [dx, dy]) {
  let best = null;
  let bestDistance = Infinity;
  for (const s of seats) {
    const along = dx ? (s.x - from.x) * dx : (s.y - from.y) * dy;
    const across = dx ? Math.abs(s.y - from.y) : Math.abs(s.x - from.x);
    if (along <= 0 || (dx && across > 0)) continue;
    const distance = along * 1000 + across;
    if (distance < bestDistance) [best, bestDistance] = [s, distance];
  }
  return best;
}

/**
 * @param {{ tiers: object[], seats: object[], plain?: boolean, chosen?: Set<number>, onToggle?: (seat: object) => void }} props
 * plain draws only the seats, for use as a picture. onToggle makes seats selectable.
 */
export const SeatMap = memo(function SeatMap({ tiers, seats, plain = false, chosen, onToggle }) {
  // One Tab stop for the whole map, then arrow keys. Tabbing through 5,000 seats would be a trap.
  const [focusId, setFocusId] = useState(null);
  const elements = useRef(new Map());
  const tabStop = focusId ?? seats[0]?.id;

  function onKeyDown(e, seat) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      onToggle(seat);
    } else if (ARROWS[e.key]) {
      e.preventDefault();
      const next = nextSeat(seats, seat, ARROWS[e.key]);
      if (next) elements.current.get(next.id)?.focus();
    }
  }

  const color = new Map(tiers.map((t, i) => [t.id, TIER_COLORS[i % TIER_COLORS.length]]));
  const price = new Map(tiers.map((t) => [t.id, t.pricePaise]));
  const columns = seats.reduce((m, s) => Math.max(m, s.x + 1), 1);
  const rows = seats.reduce((m, s) => Math.max(m, s.y + 1), 1);
  const width = columns * 11;
  const free = new Map();
  for (const s of seats) if (s.state === 'available') free.set(s.tierId, (free.get(s.tierId) ?? 0) + 1);
  const totalFree = [...free.values()].reduce((a, b) => a + b, 0);

  return (
    <div>
      <div className="overflow-x-auto">
        <svg
          role={onToggle ? 'group' : 'img'}
          aria-label={`Seat map: ${totalFree} of ${seats.length} seats available`}
          viewBox={`-2 0 ${width + 4} ${rows * 12 + 20}`}
          className="mx-auto block w-full"
          style={plain ? { maxHeight: 340 } : { minWidth: columns * (onToggle ? 28 : 14), maxWidth: columns * 30 }}
        >
          <path
            d={`M0 11 Q${width / 2} -3 ${width} 11`}
            fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
          />
          <text x={width / 2} y="13" textAnchor="middle" fontSize="6" fill="currentColor">Stage</text>
          <g transform="translate(0 20)">
            {seats.map((s) => {
              const isChosen = chosen?.has(s.id) ?? false;
              const label = plain ? undefined
                : `${s.section}, row ${s.rowLabel}, seat ${s.seatNumber}. ${formatPaise(price.get(s.tierId))}, ${isChosen ? 'chosen' : STATE_TEXT[s.state]}`;
              const controls = onToggle && {
                ref: (el) => {
                  elements.current.set(s.id, el);
                  return () => elements.current.delete(s.id);
                },
                className: 'seat',
                role: 'checkbox',
                'aria-checked': isChosen,
                'aria-disabled': s.state !== 'available' && !isChosen,
                'aria-label': label,
                tabIndex: s.id === tabStop ? 0 : -1,
                onFocus: () => setFocusId(s.id),
                onClick: () => onToggle(s),
                onKeyDown: (e) => onKeyDown(e, s),
              };
              return (
                <g key={s.id} {...controls}>
                  {label && <title>{label}</title>}
                  {/* Fills the gaps between seats, so taps near a seat still count. */}
                  {onToggle && (
                    <rect className="seat-focus" x={s.x * 11 - 0.5} y={s.y * 12 - 0.5} width="11" height="11" rx="2.5" fill="transparent" />
                  )}
                  <SeatShape state={isChosen ? 'chosen' : s.state} color={color.get(s.tierId)} x={s.x * 11} y={s.y * 12} />
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      {!plain && (
        <div className="mt-6 flex flex-wrap gap-x-8 gap-y-3">
          {tiers.map((t) => (
            <p key={t.id} className="flex items-center gap-2">
              <svg viewBox="0 0 10 10" className="size-5" aria-hidden="true"><SeatShape state="available" color={color.get(t.id)} /></svg>
              <span>{t.name} <strong>{formatPaise(t.pricePaise)}</strong>, {free.get(t.id) ?? 0} left</span>
            </p>
          ))}
          {['held', 'sold'].map((state) => (
            <p key={state} className="flex items-center gap-2 text-ink-soft">
              <svg viewBox="0 0 10 10" className="size-5" aria-hidden="true"><SeatShape state={state} color="#48665f" /></svg>
              {state === 'held' ? 'Held' : 'Sold'}
            </p>
          ))}
        </div>
      )}
    </div>
  );
});

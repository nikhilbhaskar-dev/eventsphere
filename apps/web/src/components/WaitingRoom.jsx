import { useLocation, useNavigate } from 'react-router';
import { formatShort } from '../lib/dates.js';
import { useSession } from '../lib/session.jsx';
import { useWaitingRoom } from '../lib/use-waiting-room.js';
import { Countdown } from './Countdown.jsx';
import { ErrorNote } from './ui.jsx';

/**
 * Shows the line, and then what children(pass, end) returns once it is this person's turn.
 * @param {{ event: object, children: (pass: string, end: () => void) => object, map: object }} props
 */
export function WaitingRoom({ event, map, children }) {
  const { user } = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { status, room, error, join, end } = useWaitingRoom(event.id);

  if (status === 'admitted') {
    return (
      <>
        <Countdown className="mb-8" label="It is your turn. Choose and hold your seats within" seconds={room.secondsLeft} onEnd={end} />
        {children(room.pass, end)}
      </>
    );
  }
  return (
    <>
      <div className="mb-8 rounded-md bg-ticket p-6">
        {status === 'waiting' ? (
          <div role="status">
            <p className="text-lg">Your place in line</p>
            <p className="text-7xl font-bold tabular-nums leading-none">{room.position}</p>
            <p className="mt-3">
              {room.saleOpen ? 'Keep this page open. We let people in every few seconds.'
                : `Sales open ${formatShort(event.saleStartsAt)}. Your place is saved while this page is open.`}
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-prose">
              {status === 'ended' && <strong className="block">Your turn ended.</strong>}
              Many people want these seats, so everyone waits in one line. First come, first served.
            </p>
            {user
              ? <button type="button" className="button" disabled={status === 'joining'} onClick={join}>Join the line</button>
              : <button type="button" className="button" onClick={() => navigate('/login', { state: { from: pathname } })}>Sign in to join the line</button>}
          </div>
        )}
        {error && <div className="mt-4 rounded-md bg-white"><ErrorNote error={error} /></div>}
      </div>
      {map}
    </>
  );
}

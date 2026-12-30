// Adds demo accounts and events. Safe to run again: it adds only what is missing,
// such as an event that was cancelled or whose date has passed.
//
// --live is for the public website. Its logins are printed in the README, so anyone
// can use them. The main events then belong to an account nobody can sign in to, and
// the demo organizer owns only a practice event. DEPLOYMENT.md has the command.
import { randomBytes } from 'node:crypto';
import { isConnectionString } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createUser } from '../src/modules/auth/service.js';
import { createEvent, publishEvent, replaceSeatMap } from '../src/modules/events/service.js';

const live = process.argv.includes('--live');
const url = process.env.DATABASE_URL;
const password = process.env.SEED_PASSWORD;
if (!url || !password) throw new Error('Set DATABASE_URL and SEED_PASSWORD. See .env.example');
if (!isConnectionString(url, 'postgres', 'postgresql')) throw new Error('DATABASE_URL is not a plain postgresql:// address');
if (!live && !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) {
  throw new Error('Refusing to seed a database that is not on this machine without --live');
}

const DAY = 24 * 60 * 60 * 1000;
const inDays = (n, hour = 19) => {
  const d = new Date(Date.now() + n * DAY);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

const ORGANIZER = 'organizer@example.com';
const MAIN = live ? 'box-office@example.com' : ORGANIZER;
const shows = [
  {
    owner: MAIN,
    event: {
      title: 'Monsoon Strings', venue: 'Convocation Hall, Roorkee',
      description: 'An evening of sitar and cello, with two short sets and an interval.',
      startsAt: inDays(21), saleStartsAt: inDays(-1), maxSeatsPerUser: 6,
    },
    map: {
      tiers: [{ name: 'Front', pricePaise: 149900 }, { name: 'Standard', pricePaise: 79900 }],
      sections: [
        { name: 'Stalls', tier: 'Front', rows: 4, seatsPerRow: 18 },
        { name: 'Balcony', tier: 'Standard', rows: 6, seatsPerRow: 24 },
      ],
    },
  },
  {
    owner: MAIN,
    event: {
      title: 'Late Night Stand-up', venue: 'The Basement, Dehradun',
      description: 'Six comics, ten minutes each. Hindi and English.',
      startsAt: inDays(35, 21), saleStartsAt: inDays(7, 12), maxSeatsPerUser: 4,
    },
    map: {
      tiers: [{ name: 'General', pricePaise: 49900 }],
      sections: [{ name: 'Floor', tier: 'General', rows: 8, seatsPerRow: 12 }],
    },
  },
  ...(live ? [{
    owner: ORGANIZER,
    event: {
      title: 'Open Mic Night', venue: 'Practice Room',
      description: 'A practice event. Anyone can manage it with the demo organizer login.',
      startsAt: inDays(60), saleStartsAt: inDays(-1), maxSeatsPerUser: 6,
    },
    map: {
      tiers: [{ name: 'General', pricePaise: 19900 }],
      sections: [{ name: 'Floor', tier: 'General', rows: 5, seatsPerRow: 10 }],
    },
  }] : []),
];

const pool = createPool(url);
async function ensureUser(email, name, role, secret = password) {
  const { rows } = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
  return rows[0]?.id ?? (await createUser(pool, { email, password: secret, name, role })).id;
}
try {
  const owners = { [ORGANIZER]: await ensureUser(ORGANIZER, 'Demo Organizer', 'organizer') };
  // The password is random and shown to nobody.
  if (live) owners[MAIN] = await ensureUser(MAIN, 'EventSphere Box Office', 'organizer', randomBytes(32).toString('hex'));
  await ensureUser('attendee@example.com', 'Demo Attendee', 'attendee');

  let added = 0;
  for (const { owner, event, map } of shows) {
    const { rowCount } = await pool.query(
      "SELECT 1 FROM events WHERE organizer_id = $1 AND title = $2 AND status = 'published' AND starts_at > now()",
      [owners[owner], event.title],
    );
    if (rowCount > 0) continue;
    const { id } = await createEvent(pool, owners[owner], event);
    await replaceSeatMap(pool, id, owners[owner], map);
    await publishEvent(pool, id, owners[owner]);
    added += 1;
  }
  console.log(`Ready: organizer@example.com and attendee@example.com. Events added: ${added}`);
} finally {
  await pool.end();
}

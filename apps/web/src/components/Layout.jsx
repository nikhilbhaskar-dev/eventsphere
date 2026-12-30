import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.jsx';

export function Layout() {
  const { user, setUser } = useSession();
  const navigate = useNavigate();

  async function signOut() {
    await api('/auth/logout', { method: 'POST' });
    setUser(null);
    navigate('/');
  }

  return (
    <>
      <header className="bg-ticket">
        <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3">
          <Link to="/" className="mr-auto text-xl font-bold">EventSphere</Link>
          {user?.role === 'organizer' && <NavLink to="/organizer" className="py-2 hover:underline">Your events</NavLink>}
          {(user?.isStaff || user?.role === 'organizer') && <NavLink to="/gate" className="py-2 hover:underline">Check in</NavLink>}
          {user && <NavLink to="/orders" className="py-2 hover:underline">Your orders</NavLink>}
          {user && (
            <button type="button" onClick={signOut} className="cursor-pointer py-2 hover:underline">Sign out</button>
          )}
          {user === null && (
            <>
              <NavLink to="/login" className="py-2 hover:underline">Sign in</NavLink>
              <NavLink to="/signup" className="py-2 font-semibold hover:underline">Create account</NavLink>
            </>
          )}
        </nav>
      </header>
      <main><Outlet /></main>
    </>
  );
}

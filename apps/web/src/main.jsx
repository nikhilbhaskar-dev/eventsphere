import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { Layout } from './components/Layout.jsx';
import { Loading } from './components/ui.jsx';
import './index.css';
import { SessionProvider, useSession } from './lib/session.jsx';
import { AuthPage } from './pages/AuthPage.jsx';
import { EventPage } from './pages/EventPage.jsx';
import { Home } from './pages/Home.jsx';
import { ManageEvent, NewEvent } from './pages/ManageEvent.jsx';
import { OrderPage, Orders } from './pages/Orders.jsx';
import { Rush, RushRun } from './pages/Rush.jsx';
import { OrganizerEvents } from './pages/OrganizerEvents.jsx';

// The QR reader is large and only gate staff need it.
const GateEvents = lazy(() => import('./pages/Gate.jsx').then((m) => ({ default: m.GateEvents })));
const Gate = lazy(() => import('./pages/Gate.jsx').then((m) => ({ default: m.Gate })));

/** Only a convenience. The API checks the user and role on every request. */
function SignedIn({ role }) {
  const { user } = useSession();
  const { pathname } = useLocation();
  if (user === undefined) return <Loading />;
  if (!user) return <Navigate to="/login" state={{ from: pathname }} replace />;
  if (role && user.role !== role) return <Message title="This page is for organizers" />;
  return <Outlet />;
}

function Message({ title }) {
  return (
    <div className="mx-auto max-w-5xl px-5 py-12">
      <h1 className="mb-4 text-4xl">{title}</h1>
      <Link to="/" className="font-semibold underline">See upcoming events</Link>
    </div>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="events/:id" element={<EventPage />} />
            <Route path="rush" element={<Rush />} />
            <Route path="rush/:id" element={<RushRun />} />
            <Route path="login" element={<AuthPage key="login" mode="login" />} />
            <Route path="signup" element={<AuthPage key="signup" mode="signup" />} />
            <Route path="orders" element={<SignedIn />}>
              <Route index element={<Orders />} />
              <Route path=":id" element={<OrderPage />} />
            </Route>
            <Route path="gate" element={<SignedIn />}>
              <Route index element={<Suspense fallback={<Loading />}><GateEvents /></Suspense>} />
              <Route path=":id" element={<Suspense fallback={<Loading />}><Gate /></Suspense>} />
            </Route>
            <Route path="organizer" element={<SignedIn role="organizer" />}>
              <Route index element={<OrganizerEvents />} />
              <Route path="events/new" element={<NewEvent />} />
              <Route path="events/:id" element={<ManageEvent />} />
            </Route>
            <Route path="*" element={<Message title="Page not found" />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionProvider>
  </StrictMode>,
);

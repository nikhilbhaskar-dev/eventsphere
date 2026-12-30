import { createContext, useContext, useEffect, useState } from 'react';
import { apiWhenAwake } from './api.js';

const SessionContext = createContext(null);

export function SessionProvider({ children }) {
  // undefined means "still checking", null means signed out
  const [user, setUser] = useState(undefined);
  useEffect(() => {
    apiWhenAwake('/auth/me').then((r) => setUser(r.user), () => setUser(null));
  }, []);
  return <SessionContext value={{ user, setUser }}>{children}</SessionContext>;
}

export const useSession = () => useContext(SessionContext);

import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';

const SessionContext = createContext(null);

export function SessionProvider({ children }) {
  // undefined means "still checking", null means signed out
  const [user, setUser] = useState(undefined);
  useEffect(() => {
    api('/auth/me').then((r) => setUser(r.user), () => setUser(null));
  }, []);
  return <SessionContext value={{ user, setUser }}>{children}</SessionContext>;
}

export const useSession = () => useContext(SessionContext);

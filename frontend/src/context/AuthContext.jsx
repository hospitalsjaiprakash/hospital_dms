import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from 'react-query';
import toast from 'react-hot-toast';
import { authApi, AUTH_UNAUTHORIZED_EVENT, clearStoredAuth } from '../services/api';
import * as offlineQueue from '../services/offlineQueue';
import * as actionQueue from '../services/actionQueue';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const userRef = useRef(null);

  const clearSession = useCallback(({ clearQueues = false, notifyExpired = false } = {}) => {
    const hadUser = Boolean(userRef.current);
    clearStoredAuth();
    userRef.current = null;
    setUser(null);
    queryClient.clear();

    if (clearQueues) {
      Promise.allSettled([
        offlineQueue.clearAll(),
        actionQueue.clearAllActions(),
      ]).catch(() => {});
    }

    if (notifyExpired && hadUser) {
      toast.error('Session expired. Please sign in again.', { id: 'session-expired' });
    }
  }, [queryClient]);

  useEffect(() => {
    let active = true;
    const token = localStorage.getItem('hms_token');

    if (!token) {
      clearStoredAuth();
      userRef.current = null;
      setUser(null);
      setLoading(false);
      return;
    }

    authApi.getMe()
      .then((res) => {
        if (!active) return;
        const userData = res?.data || res;
        if (userData && userData.id) {
          userRef.current = userData;
          setUser(userData);
          localStorage.setItem('hms_user', JSON.stringify(userData));
        } else {
          clearSession({ clearQueues: false });
        }
      })
      .catch((error) => {
        if (!active) return;
        if (error?.isNetworkError) {
          try {
            const stored = localStorage.getItem('hms_user');
            const cachedUser = stored ? JSON.parse(stored) : null;
            if (cachedUser && cachedUser.id) {
              console.warn('Network error: keeping offline session');
              userRef.current = cachedUser;
              setUser(cachedUser);
              return;
            }
          } catch {}
        }
        clearSession({ clearQueues: false });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [clearSession]);

  useEffect(() => {
    const handleUnauthorized = () => {
      clearSession({ clearQueues: false, notifyExpired: true });
    };

    const handleStorage = (e) => {
      if (e.key === 'hms_token' && !e.newValue && userRef.current) {
        clearSession({ clearQueues: false });
      }
    };

    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
      window.removeEventListener('storage', handleStorage);
    };
  }, [clearSession]);

  const login = useCallback(async (credentials) => {
    const res = await authApi.login(credentials);
    const payload = res?.data || res; // Handle both wrapped and unwrapped responses safely
    
    if (!payload || !payload.user) {
      throw new Error('Invalid response from server: User data missing');
    }
    
    const { user, token } = payload;
    
    // Store in localStorage for offline persistence
    if (token) localStorage.setItem('hms_token', token);
    localStorage.setItem('hms_user', JSON.stringify(user));
    userRef.current = user;
    setUser(user);
    queryClient.clear();
    return user;
  }, [queryClient]);

  const signup = useCallback(async (data) => {
    const res = await authApi.signup(data);
    return res.data;
  }, []);

  const logout = useCallback(() => {
    clearSession({ clearQueues: true });
  }, [clearSession]);

  const hasRole = useCallback((...roles) => roles.includes(user?.role), [user]);
  const canEdit = useCallback((uploaderId, uploaderRole) => {
    if (!user) return false;
    if (user.role === 'admin' || user.role === 'hod') return true;
    if (user.id === uploaderId) return true;
    return false;
  }, [user]);

  return (
    <AuthContext.Provider value={{ user, loading, login, signup, logout, hasRole, canEdit }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};

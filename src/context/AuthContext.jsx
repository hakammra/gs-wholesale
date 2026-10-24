import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { clearWorkspaceValues, workspaceAuthSessionKey } from '../lib/workspaceStorage';

const AuthContext = createContext();

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [activeStaff, setActiveStaff] = useState(null);
  const [loading, setLoading] = useState(true);
  const [staffLoading, setStaffLoading] = useState(true);
  const sessionKeyRef = useRef(null);
  const staffRequestRef = useRef(0);

  const refreshStaffSession = useCallback(async ({ background = false } = {}) => {
    const requestId = ++staffRequestRef.current;
    if (!background) setStaffLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_wholesale_security_state');
      if (requestId !== staffRequestRef.current) return { success: false };
      if (error) {
        // A temporary offline refresh must not destroy an unfinished form.
        // Database permissions still apply to every cloud operation.
        if (!background) setActiveStaff(null);
        return { success: false, error: error.message };
      }
      setActiveStaff(data?.active_staff || null);
      return { success: true, staff: data?.active_staff || null };
    } catch (error) {
      if (!background && requestId === staffRequestRef.current) setActiveStaff(null);
      return { success: false, error: error.message };
    } finally {
      if (requestId === staffRequestRef.current) setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    let refreshTimer;
    const applySession = (session) => {
      if (!mounted) return;
      const nextKey = workspaceAuthSessionKey(session);
      const sameSession = nextKey !== null && nextKey === sessionKeyRef.current;
      sessionKeyRef.current = nextKey;
      setUser(session?.user || null);
      setLoading(false);
      clearTimeout(refreshTimer);
      if (!sameSession) {
        ++staffRequestRef.current;
        setActiveStaff(null);
        setStaffLoading(Boolean(session?.user));
      }
      if (session?.user) {
        // Supabase emits SIGNED_IN again on focus and TOKEN_REFRESHED during
        // normal use. Recheck access without replacing the mounted workspace.
        refreshTimer = setTimeout(() => refreshStaffSession({ background: sameSession }), 0);
      } else {
        setStaffLoading(false);
      }
    };
    supabase.auth.getSession().then(({ data }) => {
      if (mounted && sessionKeyRef.current === null) applySession(data.session);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });
    return () => { mounted = false; clearTimeout(refreshTimer); ++staffRequestRef.current; subscription?.unsubscribe(); };
  }, [refreshStaffSession]);

  const login = async (email, password) => {
    setLoading(true);
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (error) return { success: false, error: error.message };
    setUser(data.user);
    await refreshStaffSession();
    return { success: true };
  };

  const registerOwner = async (email, password, name = 'Wholesale Owner') => {
    setLoading(true);
    const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { name } } });
    setLoading(false);
    if (error) return { success: false, error: error.message };
    if (data.session) {
      setUser(data.user);
      await refreshStaffSession();
    }
    return { success: true, needsEmailConfirmation: !data.session };
  };

  const listUnlockStaff = async () => {
    const { data, error } = await supabase.rpc('list_wholesale_staff_for_unlock');
    return error ? { success: false, error: error.message, staff: [] } : { success: true, staff: data || [] };
  };

  const unlockStaff = async (staffId, pin) => {
    const { data, error } = await supabase.rpc('unlock_wholesale_staff', { p_staff_id: staffId, p_pin: pin });
    if (error) return { success: false, error: error.message };
    setActiveStaff(data);
    return { success: true, staff: data };
  };

  const lockStaff = async () => {
    ++staffRequestRef.current;
    await supabase.rpc('lock_wholesale_staff');
    ++staffRequestRef.current;
    setActiveStaff(null);
  };

  const listStaff = async () => {
    const { data, error } = await supabase.rpc('admin_list_wholesale_staff');
    return error ? { success: false, error: error.message, staff: [] } : { success: true, staff: data || [] };
  };

  const saveStaff = async ({ id = null, full_name, role, pin, is_active = true }) => {
    const { data, error } = await supabase.rpc('admin_save_wholesale_staff', {
      p_staff_id: id, p_full_name: full_name, p_role: role,
      p_pin: pin || null, p_is_active: is_active
    });
    return error ? { success: false, error: error.message } : { success: true, staff: data };
  };

  const logout = async () => {
    ++staffRequestRef.current;
    try { await supabase.auth.signOut(); } catch {}
    try { clearWorkspaceValues(window.sessionStorage); } catch { /* Storage can be unavailable. */ }
    setUser(null);
    setActiveStaff(null);
  };

  return <AuthContext.Provider value={{
    user, activeStaff, isAdmin: activeStaff?.role === 'admin', isReadOnly: activeStaff?.role === 'viewer',
    loading, staffLoading, login, registerOwner, logout,
    refreshStaffSession, listUnlockStaff, unlockStaff, lockStaff, listStaff, saveStaff
  }}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

let session = { user: { id: 'owner' }, access_token: 'header.' + btoa(JSON.stringify({ session_id: 'session-1' })) + '.signature' };
let activeStaff = { id: 'admin', role: 'admin' };
let listener;
window.mockAuth = {
  emit() { listener('TOKEN_REFRESHED', session); },
  setStaff(staff) { activeStaff = staff; listener('SIGNED_IN', session); },
  changeUser() {
    session = { user: { id: 'other' }, access_token: 'header.' + btoa(JSON.stringify({ session_id: 'session-2' })) + '.signature' };
    listener('SIGNED_IN', session);
  },
  offline: false
};
export const supabase = {
  auth: {
    getSession: async () => ({ data: { session } }),
    onAuthStateChange(callback) { listener = callback; return { data: { subscription: { unsubscribe() {} } } }; },
    signOut: async () => { session = null; listener('SIGNED_OUT', null); }
  },
  rpc: async () => window.mockAuth.offline
    ? { error: { message: 'Offline' } }
    : { data: { active_staff: activeStaff }, error: null }
};

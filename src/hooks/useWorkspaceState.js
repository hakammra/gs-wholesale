import { useCallback, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { readWorkspaceValue, writeWorkspaceValue, workspaceStorageKey } from '../lib/workspaceStorage';

const browserStorage = () => {
  try { return window.sessionStorage; } catch { return null; }
};

// Session storage survives a tab reload/discard without sharing unfinished
// payments or drafts with another tab, email account, or staff member.
export function useWorkspaceState(name, initialValue) {
  const { user, activeStaff } = useAuth();
  const key = workspaceStorageKey(user?.id, activeStaff?.id, name);
  const [value, setValue] = useState(() => readWorkspaceValue(browserStorage(), key, initialValue));
  const valueRef = useRef(value);
  const updateValue = useCallback(update => {
    const next = typeof update === 'function' ? update(valueRef.current) : update;
    valueRef.current = next;
    // Write in the event handler; waiting for an effect can lose the last
    // keystroke when a phone immediately suspends the browser.
    writeWorkspaceValue(browserStorage(), key, next);
    setValue(next);
  }, [key]);
  return [value, updateValue];
}

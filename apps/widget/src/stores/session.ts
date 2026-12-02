import { createSignal } from 'solid-js';
import type { MerchantProfile, SessionState } from '../types';
import type { ApiClient } from '../api/client';
import { generateFingerprint } from '../lib/fingerprint';
import { emitToParent } from '../lib/bridge';
import { readWidgetStorage, removeWidgetStorage, writeWidgetStorage } from '../lib/widget-storage';

const SESSION_KEY = 'kiva_session';

const [sessionToken, setSessionToken] = createSignal<string | null>(null);
const [sessionId, setSessionId] = createSignal<string | null>(null);
const [sessionStatus, setSessionStatus] = createSignal<string>('active');
const [merchantProfile, setMerchantProfile] = createSignal<MerchantProfile | null>(null);
const [isInitializing, setIsInitializing] = createSignal(false);
const [sessionError, setSessionError] = createSignal<string | null>(null);
let sessionInitialization: Promise<boolean> | null = null;

/** Whether we have a valid session */
const isAuthenticated = () => sessionToken() !== null;

function readLegacySession(): SessionState | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) as SessionState : null;
  } catch {
    return null;
  }
}

function writeLegacySession(state: SessionState): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(state));
  } catch {
    // The persistent widget storage is preferred; session storage is legacy fallback.
  }
}

function clearLegacySession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Session storage can be unavailable in privacy-restricted browsers.
  }
}

function fingerprintFromToken(token: string): string | null {
  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return null;
    const base64 = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as {
      fingerprint?: unknown;
    };
    return typeof payload.fingerprint === "string" && payload.fingerprint.startsWith("fp_")
      ? payload.fingerprint
      : null;
  } catch {
    return null;
  }
}

/** Restore persistent widget state, with sessionStorage as a legacy fallback. */
function restoreSession(apiClient: ApiClient, apiKey: string): SessionState | null {
  try {
    const legacyState = readLegacySession();
    const state = readWidgetStorage<SessionState>('session') ||
      legacyState;
    if (!state) return null;

    const fingerprint = state.fingerprint || fingerprintFromToken(state.token) || generateFingerprint();
    const restoredState = { ...state, fingerprint };
    setMerchantProfile(restoredState.merchantProfile || null);
    apiClient.setApiKey(apiKey);
    apiClient.setResumeToken(restoredState.resumeToken || '');
    apiClient.setFingerprint(fingerprint);
    writeWidgetStorage('device-fingerprint', fingerprint);
    if (new Date(restoredState.expiresAt) > new Date()) {
      setSessionToken(restoredState.token);
      setSessionId(restoredState.sessionId);
      apiClient.setToken(restoredState.token);
      writeWidgetStorage('session', restoredState);
    }
    return restoredState;
  } catch {
    clearLegacySession();
    removeWidgetStorage('session');
    return null;
  }
}

/**
 * Initialize a new session by calling POST /v1/session.
 */
async function initializeSession(apiClient: ApiClient, apiKey: string, allowCreate: boolean): Promise<boolean> {
  const previousState = restoreSession(apiClient, apiKey);
  if (previousState && new Date(previousState.expiresAt) > new Date()) {
    if (!previousState.resumeToken || !previousState.merchantProfile) {
      try {
        const renewed = previousState.resumeToken
          ? await apiClient.createSession(apiKey, previousState.fingerprint || generateFingerprint(), previousState.resumeToken, true)
          : await apiClient.renewSession();
        const upgraded: SessionState = {
          token: renewed.token,
          sessionId: renewed.sessionId,
          expiresAt: renewed.expiresAt,
          resumeToken: renewed.resumeToken,
          fingerprint: previousState.fingerprint,
          merchantProfile: renewed.merchantProfile || previousState.merchantProfile,
        };
        setSessionToken(upgraded.token);
        setSessionId(upgraded.sessionId);
        setMerchantProfile(upgraded.merchantProfile || null);
        writeWidgetStorage('session', upgraded);
        writeLegacySession(upgraded);
      } catch {
        // Keep a valid existing session if the one-time resume-token upgrade is unavailable.
      }
    }
    setSessionStatus('active');
    return true;
  }

  if (!allowCreate && !previousState) return false;

  setIsInitializing(true);
  setSessionError(null);

  try {
    const fp = previousState?.fingerprint || generateFingerprint();
    const data = await apiClient.createSession(apiKey, fp, previousState?.resumeToken, !allowCreate);

    setSessionToken(data.token);
    setSessionId(data.sessionId);
    setSessionStatus('active');

    // Persist across browser and API restarts.
    const state: SessionState = {
      token: data.token,
      sessionId: data.sessionId,
      expiresAt: data.expiresAt,
      resumeToken: data.resumeToken,
      fingerprint: fp,
      merchantProfile: data.merchantProfile,
    };
    setMerchantProfile(data.merchantProfile || null);
    writeWidgetStorage('session', state);
    writeLegacySession(state);

    emitToParent('SESSION_CREATED', { sessionId: data.sessionId });
    return true;
  } catch (e) {
    if (!allowCreate && (e as { status?: number })?.status === 410) {
      clearSession();
      setSessionError(null);
      return false;
    }
    const message = e instanceof Error ? e.message : 'Session initialization failed';
    setSessionError(message);
    console.error('[Kiva Widget] Session error:', e);
    return false;
  } finally {
    setIsInitializing(false);
  }
}

/**
 * Serialize session recovery across duplicate widget frames/tabs. The stored
 * resume token is re-read after acquiring the lock by initializeSession, so
 * only the first frame creates or resumes a session.
 */
function initSession(apiClient: ApiClient, apiKey: string, allowCreate = true): Promise<boolean> {
  if (sessionInitialization) return sessionInitialization;

  const lockManager = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  const work = lockManager
    ? lockManager.request(`kiva-widget-session:${apiKey}`, () =>
        initializeSession(apiClient, apiKey, allowCreate),
      )
    : initializeSession(apiClient, apiKey, allowCreate);

  const current = Promise.resolve(work).finally(() => {
    if (sessionInitialization === current) sessionInitialization = null;
  });
  sessionInitialization = current;
  return current;
}

/**
 * Clear session data.
 */
function clearSession(): void {
  setSessionToken(null);
  setSessionId(null);
  setSessionStatus('active');
  setMerchantProfile(null);
  setSessionError(null);
  clearLegacySession();
  removeWidgetStorage('session');
}

export {
  sessionToken,
  sessionId,
  sessionStatus,
  merchantProfile,
  setSessionStatus,
  isAuthenticated,
  isInitializing,
  sessionError,
  initSession,
  clearSession,
};

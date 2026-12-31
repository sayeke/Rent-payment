import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type Auth,
  type UserCredential,
} from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import firebaseConfigJson from '../../firebase-applet-config.json';

export interface FirebaseAppletConfig {
  apiKey: string;
  appId: string;
  authDomain: string;
  messagingSenderId: string;
  projectId: string;
  projectNumber?: string;
  storageBucket?: string;
  version?: string;
  firestoreDatabaseId: string;
}

export const firebaseConfig: FirebaseAppletConfig = firebaseConfigJson as FirebaseAppletConfig;

export const app: FirebaseApp =
  getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

export const db: Firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth: Auth = getAuth(app);

// ============================================================================
// Structured Firestore Error Handling (firebase-integration references/web.md)
// ============================================================================

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo:
        u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ============================================================================
// Admin Google Sign-In Helpers (signInWithPopup only + 127.0.0.1 guard)
// ============================================================================

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain',
]);

export class AuthPopupError extends Error {
  readonly code: string;
  readonly standaloneUrl: string;
  readonly requiresStandaloneBrowser: boolean;

  constructor(code: string, message: string, standaloneUrl: string, requiresStandaloneBrowser: boolean) {
    super(message);
    this.name = 'AuthPopupError';
    this.code = code;
    this.standaloneUrl = standaloneUrl;
    this.requiresStandaloneBrowser = requiresStandaloneBrowser;
  }
}

export function getStandaloneBrowserUrl(): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function isEmbeddedPreview(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Signs in the house admin via Google Sign-In popup.
 * Automatically normalizes `127.0.0.1` to `localhost` before invoking popup auth,
 * and surfaces `AuthPopupError` with a standalone URL when popups are blocked or inside an iframe.
 */
export async function signInWithGoogle(): Promise<UserCredential | null> {
  if (typeof window !== 'undefined') {
    const standaloneUrl = new URL(window.location.href);
    if (standaloneUrl.hostname === '127.0.0.1') {
      standaloneUrl.hostname = 'localhost';
      window.location.replace(standaloneUrl.toString());
      return null;
    }
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    return await signInWithPopup(auth, provider);
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
        ? err.code
        : 'auth/unknown';
    const standaloneUrl = getStandaloneBrowserUrl();
    const embedded = isEmbeddedPreview();

    if (POPUP_FALLBACK_CODES.has(code) || embedded) {
      const friendlyMessage =
        code === 'auth/unauthorized-domain'
          ? 'This domain is not yet authorized for sign-in. Open the app in your main browser or try again in a moment.'
          : 'Google Sign-In popup could not complete here. Open the app in a standalone browser tab to sign in.';
      throw new AuthPopupError(code, friendlyMessage, standaloneUrl, true);
    }

    throw err;
  }
}

export async function signOutAdmin(): Promise<void> {
  await signOut(auth);
}

export async function getAdminIdToken(forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Admin sign-in required.');
  }
  return user.getIdToken(forceRefresh);
}

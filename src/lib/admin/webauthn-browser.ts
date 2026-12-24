/**
 * Browser side of the console passkey checks, with the native WebAuthn API (no extra package). Turns the server's JSON
 * options into what `navigator.credentials` takes, and the credential back into JSON for the server.
 */
type CreationJSON = {
  challenge: string;
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: { id: string; type: 'public-key'; transports?: string[] }[];
  [key: string]: unknown;
};

type RequestJSON = {
  challenge: string;
  allowCredentials?: { id: string; type: 'public-key'; transports?: string[] }[];
  [key: string]: unknown;
};

function fromB64u(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return bytes.buffer;
}

function toB64u(buffer: ArrayBuffer | null): string | undefined {
  if (!buffer) return undefined;
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const descriptor = (c: { id: string; type: 'public-key'; transports?: string[] }) => ({
  type: c.type,
  id: fromB64u(c.id),
  transports: c.transports as AuthenticatorTransport[] | undefined,
});

export async function createPasskey(options: CreationJSON) {
  const credential = (await navigator.credentials.create({
    publicKey: {
      ...(options as unknown as PublicKeyCredentialCreationOptions),
      challenge: fromB64u(options.challenge),
      user: { ...options.user, id: fromB64u(options.user.id) },
      excludeCredentials: options.excludeCredentials?.map(descriptor),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey was created');
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    id: credential.id,
    rawId: toB64u(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: toB64u(response.clientDataJSON),
      attestationObject: toB64u(response.attestationObject),
      transports: response.getTransports?.() ?? [],
    },
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  };
}

export async function signWithPasskey(options: RequestJSON) {
  const credential = (await navigator.credentials.get({
    publicKey: {
      ...(options as unknown as PublicKeyCredentialRequestOptions),
      challenge: fromB64u(options.challenge),
      allowCredentials: options.allowCredentials?.map(descriptor),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey was used');
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: toB64u(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: toB64u(response.clientDataJSON),
      authenticatorData: toB64u(response.authenticatorData),
      signature: toB64u(response.signature),
      userHandle: toB64u(response.userHandle),
    },
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  };
}

/** POST JSON to a console endpoint; throws with the server's message on failure. */
export async function consolePost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? (res.status === 404 ? 'Not available' : `Request failed (${res.status})`));
  return data as T;
}

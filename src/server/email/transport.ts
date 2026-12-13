import "server-only";

/**
 * Sending email (DECISIONS.md ADR-255). No provider is connected yet (the
 * choice is open, PROJECT_PLAN Q-10): `emailTransport()` is null and nothing
 * is sent; callers keep the in-app notice. Connecting a provider means
 * setting a transport here, after testing it with a real account (ADR-048).
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<void>;
}

let transport: EmailTransport | null = null;

export function emailTransport(): EmailTransport | null {
  return transport;
}

/** For tests, and for wiring a provider at startup once one is chosen. */
export function setEmailTransport(t: EmailTransport | null) {
  transport = t;
}

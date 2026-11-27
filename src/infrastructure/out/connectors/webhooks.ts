import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { WebhookEvent, WebhookRequest } from '../../../application/ports/out/connector-catalog.ts';

// Cómo verifica y lee una plataforma sus avisos (webhooks).
export interface WebhookFormat {
  parse(request: WebhookRequest): WebhookEvent;
}

const ZERO = /^0+$/;

// Comparación en tiempo constante (sobre los resúmenes, para no filtrar la longitud).
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function hmacHex(secret: string, body: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

// Evento de push con el formato común de las forjas: { ref, after, deleted? }.
export function pushEvent(body: string): WebhookEvent {
  let payload: unknown;
  try {
    // GitHub puede enviar el JSON como formulario (payload=...) si así se configuró.
    const text = body.startsWith('payload=') ? decodeURIComponent(body.slice('payload='.length).replace(/\+/g, ' ')) : body;
    payload = JSON.parse(text);
  } catch {
    return { kind: 'ignored', reason: 'El aviso no es JSON válido.' };
  }
  const data = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>;
  const ref = typeof data['ref'] === 'string' ? data['ref'] : '';
  const after = typeof data['after'] === 'string' ? data['after'] : '';
  const deleted = data['deleted'] === true || ZERO.test(after);
  if (ref.startsWith('refs/heads/')) return { kind: 'branch', branch: ref.slice('refs/heads/'.length), commit: deleted ? null : after };
  if (ref.startsWith('refs/tags/')) return { kind: 'tag' };
  return { kind: 'ignored', reason: 'El aviso no es de una rama ni de una etiqueta.' };
}

// GitHub: firma HMAC-SHA256 del cuerpo en X-Hub-Signature-256 ("sha256=<hex>"); tipo en X-GitHub-Event.
export const githubWebhooks: WebhookFormat = {
  parse({ headers, body, secret }) {
    const signature = headers['x-hub-signature-256'] ?? '';
    if (!signature.startsWith('sha256=') || !safeEqual(signature.slice(7), hmacHex(secret, body))) return { kind: 'unauthorized' };
    const event = headers['x-github-event'] ?? '';
    if (event === 'ping') return { kind: 'ping' };
    if (event !== 'push') return { kind: 'ignored', reason: `Evento de GitHub que Minigit no usa: ${event || '(ninguno)'}.` };
    return pushEvent(body);
  },
};

// GitLab: el secreto llega tal cual en X-Gitlab-Token; tipo en X-Gitlab-Event.
export const gitlabWebhooks: WebhookFormat = {
  parse({ headers, body, secret }) {
    if (!safeEqual(headers['x-gitlab-token'] ?? '', secret)) return { kind: 'unauthorized' };
    const event = headers['x-gitlab-event'] ?? '';
    if (event === 'Push Hook' || event === 'Tag Push Hook') return pushEvent(body);
    return { kind: 'ignored', reason: `Evento de GitLab que Minigit no usa: ${event || '(ninguno)'}.` };
  },
};

// Forgejo (y Gitea): firma HMAC-SHA256 del cuerpo en hexadecimal, sin prefijo; tipo en X-Forgejo-Event.
export const forgejoWebhooks: WebhookFormat = {
  parse({ headers, body, secret }) {
    const signature = headers['x-forgejo-signature'] ?? headers['x-gitea-signature'] ?? '';
    if (!signature || !safeEqual(signature, hmacHex(secret, body))) return { kind: 'unauthorized' };
    const event = headers['x-forgejo-event'] ?? headers['x-gitea-event'] ?? '';
    if (event === 'push') return pushEvent(body);
    return { kind: 'ignored', reason: `Evento de Forgejo que Minigit no usa: ${event || '(ninguno)'}.` };
  },
};

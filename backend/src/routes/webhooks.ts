import { Router, Request, Response } from 'express';
import crypto from 'crypto';

const router = Router();

function getRawBody(req: Request): Buffer | undefined {
  return (req as Request & { rawBody?: Buffer }).rawBody;
}

// Smartlead's real, documented scheme (Standard Webhooks spec): headers
// webhook-id / webhook-timestamp / webhook-signature, secret format
// "whsec_<base64>", HMAC-SHA256 over "{id}.{timestamp}.{rawBody}".
// https://helpcenter.smartlead.ai/en/articles/470-secure-your-smartlead-webhooks-with-signing-hmac
function verifySmartleadSignature(rawBody: Buffer, headers: Request['headers'], secret: string): boolean {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signatureHeader = headers['webhook-signature'];
  if (!id || !timestamp || !signatureHeader) return false;

  let secretBytes: Buffer;
  try {
    secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  } catch {
    return false;
  }

  const signedContent = `${id}.${timestamp}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');

  // The header can carry multiple space-separated "v1,<sig>" values.
  const candidates = String(signatureHeader)
    .split(' ')
    .map((v) => v.split(',')[1])
    .filter(Boolean) as string[];

  return candidates.some((c) => {
    try {
      return crypto.timingSafeEqual(Buffer.from(c, 'base64'), Buffer.from(expected, 'base64'));
    } catch {
      return false;
    }
  });
}

// Calendly's real, documented scheme: header "Calendly-Webhook-Signature",
// format "t=<unix ts>,v1=<hex HMAC-SHA256>", computed over "{t}.{rawBody}"
// using the subscription's signing key, 3-minute replay tolerance.
// https://developer.calendly.com/api-docs/overview/webhooks/webhook-signatures
function verifyCalendlySignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): boolean {
  if (!signatureHeader) return false;
  const parts: Record<string, string> = {};
  for (const kv of signatureHeader.split(',')) {
    const [k, v] = kv.split('=');
    if (k && v) parts[k.trim()] = v.trim();
  }
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return false;

  const toleranceSeconds = 180;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(t)) || Math.abs(nowSeconds - Number(t)) > toleranceSeconds) return false;

  const signedPayload = `${t}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');

  try {
    return crypto.timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

// Apollo and HeyReach publish no signature-verification scheme in their
// public docs (checked before writing this). Rather than guess at a
// signing scheme that doesn't exist, both are gated by a shared secret
// token embedded in the webhook URL path itself — configure the webhook
// URL in each provider's dashboard as .../apollo/<APOLLO_WEBHOOK_TOKEN>
// (see the operational checklist). This works regardless of what headers
// a provider can or can't send, and fails closed if the token isn't set.
function tokenMatches(provided: string | undefined, expectedEnvVar: string | undefined): boolean {
  if (!expectedEnvVar || !provided) return false;
  try {
    const a = Buffer.from(provided);
    const b = Buffer.from(expectedEnvVar);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ── POST /api/webhooks/apollo/:token ───────────────────────────
router.post('/apollo/:token', async (req: Request, res: Response) => {
  if (!tokenMatches(req.params.token, process.env.APOLLO_WEBHOOK_TOKEN)) {
    return res.status(401).json({ success: false, error: 'Invalid webhook token' });
  }
  try {
    const payload = req.body;
    console.log('[WebhookRouter] Received Apollo webhook event:', payload.event_type || 'unknown');

    const email = payload.contact?.email || payload.email || payload.lead?.email;
    const eventType = payload.event_type || 'Apollo: email_replied';

    if (email) {
      console.log(`[WebhookRouter] Webhook for ${email} - event: ${eventType} (Processing skipped for now)`);
    }

    res.json({ success: true, message: 'Apollo webhook processed' });
  } catch (error) {
    console.error('[WebhookRouter] Apollo webhook error:', error);
    res.status(200).json({ success: false, error: 'Failed to process' }); // Ack to avoid retries
  }
});

// ── POST /api/webhooks/smartlead ──────────────────────────────
router.post('/smartlead', async (req: Request, res: Response) => {
  const secret = process.env.SMARTLEAD_WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({ success: false, error: 'Webhook not configured' });
  }
  const rawBody = getRawBody(req);
  if (!rawBody || !verifySmartleadSignature(rawBody, req.headers, secret)) {
    return res.status(401).json({ success: false, error: 'Invalid signature' });
  }
  try {
    const payload = req.body;
    console.log('[WebhookRouter] Received Smartlead webhook event:', payload.event_type || 'unknown');

    const email = payload.lead?.email || payload.email;
    const eventType = payload.event_type || 'Smartlead: email_replied';

    if (email) {
      console.log(`[WebhookRouter] Webhook for ${email} - event: ${eventType} (Processing skipped for now)`);
    }

    res.json({ success: true, message: 'Smartlead webhook processed' });
  } catch (error) {
    console.error('[WebhookRouter] Smartlead webhook error:', error);
    res.status(200).json({ success: false, error: 'Failed to process' });
  }
});

// ── POST /api/webhooks/heyreach/:token ─────────────────────────
router.post('/heyreach/:token', async (req: Request, res: Response) => {
  if (!tokenMatches(req.params.token, process.env.HEYREACH_WEBHOOK_TOKEN)) {
    return res.status(401).json({ success: false, error: 'Invalid webhook token' });
  }
  try {
    const payload = req.body;
    console.log('[WebhookRouter] Received HeyReach webhook event:', payload.event || 'unknown');

    const email = payload.lead?.email || payload.email;
    const eventType = payload.event || 'HeyReach: linkedin_replied';

    if (email) {
      console.log(`[WebhookRouter] Webhook for ${email} - event: ${eventType} (Processing skipped for now)`);
    }

    res.json({ success: true, message: 'HeyReach webhook processed' });
  } catch (error) {
    console.error('[WebhookRouter] HeyReach webhook error:', error);
    res.status(200).json({ success: false, error: 'Failed to process' });
  }
});

// ── POST /api/webhooks/calendly ───────────────────────────────
router.post('/calendly', async (req: Request, res: Response) => {
  const secret = process.env.CALENDLY_WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({ success: false, error: 'Webhook not configured' });
  }
  const rawBody = getRawBody(req);
  if (!rawBody || !verifyCalendlySignature(rawBody, req.headers['calendly-webhook-signature'] as string | undefined, secret)) {
    return res.status(401).json({ success: false, error: 'Invalid signature' });
  }
  try {
    const payload = req.body;
    const event = payload.event;
    console.log('[WebhookRouter] Received Calendly webhook event:', event || 'unknown');

    const invitee = payload.payload?.invitee || payload.invitee;
    const email = invitee?.email || payload.email;
    const eventType = event || 'Calendly: meeting_booked';

    if (email) {
      console.log(`[WebhookRouter] Webhook for ${email} - event: ${eventType} (Processing skipped for now)`);
    }

    res.json({ success: true, message: 'Calendly webhook processed' });
  } catch (error) {
    console.error('[WebhookRouter] Calendly webhook error:', error);
    res.status(200).json({ success: false, error: 'Failed to process' });
  }
});

export default router;

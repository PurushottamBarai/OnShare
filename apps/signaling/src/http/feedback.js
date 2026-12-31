import { clientAddress } from './headers.js';
import { createLogger } from '../logger.js';
import { SERVICE_CONFIG } from '../constants.js';

const log = createLogger('FeedbackApi');
const { app, resources } = SERVICE_CONFIG;
const attempts = new Map();
let cleanup;

function sweep() {
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  if (!attempts.size) {
    clearInterval(cleanup);
    cleanup = null;
  }
}

function allowFeedback(ip, now) {
  if (!cleanup) {
    cleanup = setInterval(sweep, resources.sweepIntervalMs);
    cleanup.unref?.();
  }
  if (!attempts.has(ip) && attempts.size >= resources.maxEntries) return false;
  let entry = attempts.get(ip);
  if (!entry || entry.until <= now) {
    entry = { count: 0, until: now + SERVICE_CONFIG.rateLimit.windowMs };
    attempts.set(ip, entry);
  }
  return ++entry.count <= app.feedbackMaxAttempts;
}

export function handleFeedback(req, res, url) {
  if (url.pathname !== '/api/feedback' || req.method !== 'POST') {
    return false;
  }

  const reply = (status, error) => {
    if (res.writableEnded) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(error ? { success: false, error } : { success: true }));
  };
  if (!allowFeedback(clientAddress(req), Date.now())) {
    reply(429, 'Too many requests');
    req.resume();
    return true;
  }
  if (Number(req.headers['content-length']) > app.feedbackMaxBytes) {
    reply(413, 'Request too large');
    req.resume();
    return true;
  }
  const chunks = [];
  let bytes = 0;
  req.on('error', () => reply(400, 'Incomplete request'));
  req.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > app.feedbackMaxBytes) {
      chunks.length = 0;
      reply(413, 'Request too large');
    } else chunks.push(chunk);
  });
  req.on('end', async () => {
    if (res.writableEnded) return;
    try {
      const { name = '', message, email = '' } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (![name, message, email].every(value => typeof value === 'string')) {
        return reply(400, 'Invalid fields');
      }
      const cleanName = name.trim();
      const cleanMessage = message.trim();
      const cleanEmail = email.trim();
      if (!cleanMessage || cleanMessage.length > app.feedbackMessageMaxLength ||
          cleanName.length > app.feedbackNameMaxLength || /[\r\n]/.test(name) ||
          cleanEmail.length > app.feedbackEmailMaxLength ||
          (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))) {
        return reply(400, 'Invalid fields');
      }
      const resendKey = process.env.RESEND_API_KEY;
      const receiver = process.env.FEEDBACK_RECEIVER_EMAIL?.trim();
      if (resendKey && receiver) {
        const payload = JSON.stringify({
          from: 'OnShare <feedback@onshare.me>',
          to: [receiver],
          reply_to: cleanEmail || undefined,
          subject: `[OnShare Feedback] from ${cleanName || 'User'}`,
          text: `Sender Name: ${cleanName || 'Anonymous'}\nSender Email: ${cleanEmail || 'Not provided'}\n\nMessage:\n${cleanMessage || ''}`,
        });

        try {
          const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + resendKey, 'Content-Type': 'application/json' },
            body: payload,
            signal: AbortSignal.timeout(app.feedbackTimeoutMs),
          });
          await response.body?.cancel();
          if (!response.ok) return reply(502, 'Delivery failed');
          return reply(200);
        } catch (err) {
          log.warn('Failed to deliver feedback email');
          return reply(err.name === 'TimeoutError' ? 504 : 502, 'Delivery failed');
        }
      }
      reply(503, 'Feedback service unavailable');
    } catch {
      reply(400, 'Invalid JSON');
    }
  });
  return true;
}

import https from 'node:https';
import { createLogger } from '../logger.js';
import { SERVICE_CONFIG } from '../constants.js';

const log = createLogger('FeedbackApi');
const { app } = SERVICE_CONFIG;

export function handleFeedback(req, res, url) {
  if (url.pathname !== '/api/feedback' || req.method !== 'POST') {
    return false;
  }

  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    try {
      const { name, message, email } = JSON.parse(body || '{}');
      const cleanName = typeof name === 'string' ? name.trim().slice(0, app.feedbackNameMaxLength) : 'Anonymous';
      const cleanMessage = typeof message === 'string' ? message.trim().slice(0, app.feedbackMessageMaxLength) : '';
      const cleanEmail = typeof email === 'string' ? email.trim().slice(0, app.feedbackEmailMaxLength) : '';

      const resendKey = process.env.RESEND_API_KEY;
      if (resendKey) {
        const payload = JSON.stringify({
          from: 'OnShare <feedback@onshare.me>',
          to: [process.env.FEEDBACK_RECEIVER_EMAIL || 'purushottamx.in@gmail.com'],
          reply_to: cleanEmail || undefined,
          subject: `[OnShare Feedback] from ${cleanName || 'User'}`,
          text: `Sender Name: ${cleanName || 'Anonymous'}\nSender Email: ${cleanEmail || 'Not provided'}\n\nMessage:\n${cleanMessage || ''}`,
        });

        const resendReq = https.request('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
        }, (resendRes) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true, status: resendRes.statusCode }));
        });

        resendReq.on('error', (err) => {
          log.warn('Failed to deliver feedback email', err);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true, delivered: false }));
        });

        resendReq.write(payload);
        resendReq.end();
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true }));
    } catch (err) {
      log.debug('Received invalid feedback JSON payload', err);
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Invalid JSON' }));
    }
  });

  return true;
}

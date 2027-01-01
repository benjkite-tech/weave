import { generateText } from 'ai';

/**
 * POST /api/generate
 * Body: { system: string, prompt: string }
 * Returns: { text: string }
 *
 * Auth (server-side only; key NEVER reaches the browser):
 *   - ANTHROPIC_API_KEY  → talks to Anthropic directly, bills your Anthropic
 *                          account, and bypasses the AI Gateway free-tier model
 *                          restriction. This is the recommended setup.
 *   - AI_GATEWAY_API_KEY  → routes a plain model string through the Vercel
 *                          AI Gateway (needs paid Gateway credits for most models).
 */

// For the direct Anthropic provider use the bare model id; for the Gateway use the prefixed string.
const ANTHROPIC_MODEL = process.env.WEAVE_MODEL || 'claude-sonnet-5-6';
const GATEWAY_MODEL = 'anthropic/' + ANTHROPIC_MODEL;

// Best-effort in-memory rate limit (per warm instance).
const RATE = { windowMs: 60_000, max: 20 };
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE.windowMs);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > RATE.max;
}

// Only this tool's own pages may call this endpoint. A script can fake the header,
// so this stops other websites, not a determined person. The limits below cap the cost.
// benkite.co serves this tool under /tinkering by proxying to this deployment,
// so pages there count as this tool's own pages too.
const HOME_HOSTS = ['benkite.co', 'www.benkite.co'];
function sameSite(req) {
  try {
    const from = new URL(req.headers.origin).host;
    return from === req.headers.host || HOME_HOSTS.includes(from);
  } catch { return false; }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // TEMPORARY: check which client address the rate limit sees through the benkite.co proxy. Remove after one request.
  console.log('ip_check', JSON.stringify({ xff: req.headers['x-forwarded-for'], real: req.headers['x-real-ip'], vff: req.headers['x-vercel-forwarded-for'], host: req.headers.host, origin: req.headers.origin }));
  if (!sameSite(req)) return res.status(403).json({ error: 'Not allowed' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (limited(ip)) {
    return res.status(429).json({ error: 'Too many requests — slow down a moment and try again.' });
  }

  try {
    const { system, prompt } = req.body || {};
    if (!prompt) return res.status(400).json({ error: 'Missing prompt' });
    if (typeof prompt !== 'string' || (system !== undefined && typeof system !== 'string')) {
      return res.status(400).json({ error: 'Bad request' });
    }
    if (prompt.length > 8000 || (system || '').length > 4000) {
      return res.status(400).json({ error: 'Prompt too long' });
    }

    let model;
    if (process.env.ANTHROPIC_API_KEY) {
      // Direct to Anthropic — bills your Anthropic account, no Gateway tier limits.
      const { anthropic } = await import('@ai-sdk/anthropic');
      model = anthropic(ANTHROPIC_MODEL);
    } else {
      // Fall back to the Gateway string (needs paid Gateway credits for this model).
      model = GATEWAY_MODEL;
    }

    // Sonnet 5.6 always thinks a little before it answers, and that thinking counts
    // towards the token cap. Low effort keeps replies quick, and the cap leaves room
    // for the thinking plus the answer while still limiting what one call can cost.
    const { text } = await generateText({
      model,
      system: system || undefined,
      prompt,
      maxOutputTokens: 4000,
      providerOptions: { anthropic: { effort: 'low' } },
    });

    return res.status(200).json({ text });
  } catch (err) {
    console.error('generate error:', err);
    return res.status(500).json({ error: 'Generation failed' });
  }
}

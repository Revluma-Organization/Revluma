/**
 * Revluma Rev Intelligence Routes
 *
 * All routes require authenticateToken.
 * Chat endpoint has dedicated rate limiting to protect against
 * AI cost abuse, accidental request storms, and API automation.
 *
 * POST /api/v1/rev/chat              — send message, get Rev response
 * GET  /api/v1/rev/conversations     — list conversation history (paginated)
 * GET  /api/v1/rev/conversation/:id  — load thread page (newest first; ?before=<seq> pages older)
 * POST /api/v1/rev/message-feedback  — thumbs up/down on a persisted Rev answer
 * POST /api/v1/memory                — write a merchant memory
 * GET  /api/v1/rev/health            — Python service health check
 * GET  /api/v1/rev/readiness         — warm / waking / sleeping, for the cold-start indicator
 * POST /api/v1/rev/conversation/:id/title/generate — model-written title after the first answer
 * POST /api/v1/rev/dictation/punctuate — punctuate voice-input words without changing them
 */

const express    = require('express');
const rateLimit  = require('express-rate-limit');
const router     = express.Router();

const { authenticateToken } = require('../middlewares/authMiddleware');
const { requireActiveSubscription } = require('../middlewares/requireActiveSubscription');
const revController          = require('../controller/revController');
const pythonPresence         = require('../services/pythonPresence');

// Opening Rev loads the conversation list first. When Python runs on demand
// (Render free plan) this starts waking it in the background, so it is
// usually up by the time the merchant has typed a question. Never blocks.
function prewarmPython(req, res, next) {
  try { pythonPresence.prewarm(); } catch { /* never block the page */ }
  next();
}

// ── Rate limiter: chat endpoint ───────────────────────────────────────────────
// 30 messages per minute per IP — enough for active merchant usage,
// tight enough to prevent automated abuse and runaway AI costs.
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down.',
    },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

// ── Rate limiter: memory writes ───────────────────────────────────────────────
// 20 memory writes per 5 minutes per IP
const memoryLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many memory writes. Please wait a moment.',
    },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

// ── Rate limiter: answer feedback ────────────────────────────────────────────
// 60 rating writes per 5 minutes per IP — generous for honest thumb toggling,
// tight enough that the table cannot be used as a write-amplification target.
const feedbackLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 60,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many feedback submissions. Please wait a moment.',
    },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

// ── Rate limiter: dictation punctuation ──────────────────────────────────────
// One call per finished voice input; 30 per minute per IP is generous for
// people and keeps the model pass from being used as a free text API.
const dictationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many voice inputs. Please wait a moment.',
    },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

// Live voice calls: starting a call mints a Gemini token (cost), so starts are
// tight; heartbeats arrive every 15 seconds during a call.
const voiceStartLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 12,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many calls started. Please wait a few minutes.' },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

const voiceSessionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many call updates. Please wait a moment.' },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

// Spoken lines are saved as they finish (batched by the dashboard), so a
// lively call sends more of these than heartbeats.
const voiceTranscriptLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  message: {
    success: false,
    error: { code: 'RATE_LIMITED', message: 'Too many call updates. Please wait a moment.' },
  },
  standardHeaders: true,
  legacyHeaders:   false,
  skip: () => process.env.NODE_ENV === 'test',
});

// ── Routes ────────────────────────────────────────────────────────────────────

// Internal metrics scraper. Controller requires the server-to-server internal key.
router.get('/internal/metrics',              revController.internalMetrics);

// Command Center — authoritative, read-only operational briefing
router.get('/command-center',             authenticateToken,               revController.getCommandCenter);

// Chat — the primary Rev Intelligence endpoint (non-streaming fallback)
router.post('/chat',                      authenticateToken, chatLimiter, requireActiveSubscription(), revController.chat);

// Streaming investigation — plan, progress, evidence and final answer
router.post('/stream',                    authenticateToken, chatLimiter, requireActiveSubscription(), revController.chatStream);

// Conversation retry — re-runs the last user message without duplicating it
router.post('/conversation/:id/retry',    authenticateToken, chatLimiter, requireActiveSubscription(), revController.retryConversation);

// Canonical evidence retrieval — authenticated organization/store scoped
router.get('/evidence',                   authenticateToken,               revController.getEvidence);
router.get('/evidence/:id',               authenticateToken,               revController.getEvidence);

// Read-only tool catalog (authorised capabilities only)
router.get('/tools',                      authenticateToken,               revController.getToolCatalog);

// Conversation history — sidebar list
router.get('/conversations',              authenticateToken, prewarmPython, revController.getConversations);

// Full conversation thread
router.get('/conversation/:id',           authenticateToken,               revController.getConversation);

// Delete a conversation
router.delete('/conversation/:id',        authenticateToken,               revController.deleteConversation);

// Rename a conversation
router.patch('/conversation/:id/title',   authenticateToken,               revController.renameConversation);

// Model-written title after the first answer (replaces automatic titles only)
router.post('/conversation/:id/title/generate', authenticateToken, chatLimiter, revController.generateConversationTitle);

// Thumbs up/down on a persisted Rev answer (upsert; rating null clears)
// Voice input punctuation (formatting only; words are verified unchanged)
router.post('/dictation/punctuate',       authenticateToken, dictationLimiter, revController.punctuateDictation);

// Live voice calls with Rev (audio goes browser <-> Gemini; Node only meters)
router.get('/live/allowance',             authenticateToken, voiceSessionLimiter, revController.getVoiceAllowance);
router.post('/live/session',              authenticateToken, voiceStartLimiter,   revController.startVoiceSession);
router.post('/live/session/:id/heartbeat', authenticateToken, voiceSessionLimiter, revController.voiceSessionHeartbeat);
router.post('/live/session/:id/transcript', authenticateToken, voiceTranscriptLimiter, revController.saveVoiceTranscript);
router.post('/live/session/:id/end',      authenticateToken, voiceSessionLimiter, revController.endVoiceSession);

router.post('/message-feedback',          authenticateToken, feedbackLimiter, revController.submitMessageFeedback);

// Evidence-gated intelligence findings — organization scoped
router.get('/findings',                   authenticateToken,               revController.getIntelligenceFindings);
router.post('/findings/refresh',          authenticateToken,               revController.refreshIntelligenceFindings);
router.get('/findings/money-at-risk',     authenticateToken,               revController.getFindingsMoneyAtRisk);
router.get('/findings/:id',                authenticateToken,               revController.getIntelligenceFinding);
router.patch('/findings/:id',              authenticateToken,               revController.updateIntelligenceFinding);

// Morning briefing — called on first dashboard load each day
router.get('/briefing',                   authenticateToken,               revController.getMorningBriefing);

// Anomaly alert check — called after every business state rebuild
router.post('/alerts/check',               authenticateToken,               revController.checkAndCreateAlerts);

// Python service health (authenticated — internal use)
router.get('/health',                     authenticateToken,               revController.intelligenceHealth);

// GET /api/v1/rev/readiness — what the Rev workspace asks on open. Reports
// whether Python is warm, and fires the prewarm when it is not, without ever
// probing Python itself (so a mere page load cannot keep a free-plan service
// awake around the clock).
router.get('/readiness',                  authenticateToken,               revController.getReadiness);

module.exports = router;

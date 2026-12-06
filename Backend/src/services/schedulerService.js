/**
 * Revluma Scheduler Service
 *
 * Responsibilities:
 * - Business State rebuild
 * - Recommendation outcome evaluation
 * - Morning briefings at 05:00 UTC
 * - Node-side alert queue processing
 *
 * Python communication MUST go through mlService.js.
 *
 * Reliability:
 * - Prevents overlapping runs
 * - Coordinates every job through Postgres locks (schedulerLocks.js) that
 *   also record each pass in automation_job_state. Redis is not on this path:
 *   a Redis outage used to make jobs skip without leaving any trace.
 * - Supports start/stop lifecycle
 * - Does not crash the application when a scheduled task fails
 */

const logger = require('../utils/logger');
const { prisma } = require('../configs/database');
const { raiseAlert, resolveAlert } = require('../utils/engineeringAlert');
const coordination = require('./coordination');
const pythonPresence = require('./pythonPresence');
const businessStateDemand = require('./businessStateDemand');
const { selectBusinessStateOrganization } = require('./businessStateSelection');

const {
    rebuildBusinessState,
    evaluateRecommendationOutcomes,
    generateMorningBriefings,
    orchestrate,
    runIntelligenceAutomation,
} = require('./mlService');
const { syncShopifyStore } = require('./shopifySync');
const { runStoreSyncPass } = require('./syncSupervisor');
const { ABANDONMENT_INACTIVITY_MS } = require('./checkoutInactivity');
const { runFeatureJobs } = require('./featureWorkerService');
const { recoverStuckDeliveries } = require('./webhookDeliveryRecovery');
const { runRecoveryActions } = require('./recoveryActionService');
const { runReaper } = require('./syncStallReaper');
const { runDailyChurnScoring } = require('./churnWorkerService');
const { runTrainingObservationFinalization } = require('./trainingObservationService');
const {
    BUSINESS_STATE_JOB,
    acquireDbLock,
    classifyRebuildOutcome,
    releaseDbLock,
    recordJobSkip,
    resolvePassOutcome,
} = require('./schedulerLocks');
const { intSetting } = require('../utils/intSetting');
const {
    evaluateOrganizationFindings,
} = require('./intelligenceFindingsAggregator');
const { refreshOrganizationFunnels } = require('./funnelSnapshotService');
const {
    persistVerifiedFindings,
    clearUnobservedFindings,
    backfillFindingContracts,
} = require('./intelligenceFindingsRepository');

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

const BUSINESS_STATE_INTERVAL_MS = intSetting('BUSINESS_STATE_INTERVAL_MS', '60000', 5000);

const RECOMMENDATION_OUTCOMES_INTERVAL_MS = intSetting('RECOMMENDATION_OUTCOMES_INTERVAL_MS', '60000', 5000);

const ALERT_QUEUE_INTERVAL_MS = intSetting('ALERT_QUEUE_INTERVAL_MS', '60000', 5000);

const MORNING_BRIEFINGS_INTERVAL_MS = intSetting('MORNING_BRIEFINGS_INTERVAL_MS', '60000', 5000);

const STORE_SYNC_INTERVAL_MS = intSetting('STORE_SYNC_INTERVAL_MS', String(15 * 60 * 1000), 5000);
// Task 229 §3: reap stale-running sync domains and drive stuck stores to a
// terminal state. Runs more often than a full store sync so a wedged store is
// un-stuck within a few minutes, not the next 15-minute sync window.
const SYNC_STALL_REAPER_INTERVAL_MS = intSetting('SYNC_STALL_REAPER_INTERVAL_MS', String(5 * 60 * 1000), 5000);

const WEBHOOK_DELIVERY_RECOVERY_INTERVAL_MS = intSetting('WEBHOOK_DELIVERY_RECOVERY_INTERVAL_MS', String(5 * 60 * 1000), 60000);

const WEBHOOK_DELIVERY_STALE_SECONDS = intSetting('WEBHOOK_DELIVERY_STALE_SECONDS', '900', 300);

const FEATURE_JOB_INTERVAL_MS = intSetting('FEATURE_JOB_INTERVAL_MS', '15000', 5000);

const RECOVERY_ACTION_INTERVAL_MS = intSetting('RECOVERY_ACTION_INTERVAL_MS', '30000', 5000);

const CHURN_SCORING_INTERVAL_MS = intSetting('CHURN_SCORING_INTERVAL_MS', String(60 * 60 * 1000), 5000);

const INTELLIGENCE_AUTOMATION_INTERVAL_MS = intSetting('INTELLIGENCE_AUTOMATION_INTERVAL_MS', String(5 * 60 * 1000), 5000);

const LOCK_TTL_SECONDS = intSetting('SCHEDULER_LOCK_TTL_SECONDS', '300', 30);

const BUSINESS_STATE_LOCK_TTL_SECONDS = intSetting('BUSINESS_STATE_LOCK_TTL_SECONDS', '600', 60);

// Refresh store intelligence findings every 15 minutes so storefront,
// catalog, order, and fulfillment signals remain fresh alongside post-sync runs.
const INTELLIGENCE_FINDINGS_INTERVAL_MS = intSetting(
    'INTELLIGENCE_FINDINGS_INTERVAL_MS',
    String(15 * 60 * 1000),
    60000
);

const FINDINGS_LOCK_TTL_SECONDS = intSetting(
    'INTELLIGENCE_FINDINGS_LOCK_TTL_SECONDS',
    '900',
    60
);

/*
 * Startup passes are staggered rather than fired simultaneously.
 *
 * All ten jobs used to start on the same tick via `void run...()`. Several of
 * them call Python, and every Python request opens its own SQLAlchemy session,
 * so a boot or a restart produced an immediate burst of concurrent sessions
 * against a pool whose ceiling is 12. Spreading the starts costs a few seconds
 * of warm-up and removes the spike. Completion is deliberately NOT awaited:
 * serialising the passes would make startup take as long as the slowest job,
 * which was measured at 40s for a single Business State organization.
 */
const SCHEDULER_STARTUP_STAGGER_MS = intSetting(
    'SCHEDULER_STARTUP_STAGGER_MS',
    '1500',
    0
);

// Bounds a single pass so evaluation time stays predictable as tenants grow.
const FINDINGS_ORG_BATCH_SIZE = Math.min(
    intSetting('INTELLIGENCE_FINDINGS_ORG_BATCH_SIZE', 50, 1),
    500
);

const ALERT_QUEUE_BATCH_SIZE = Math.min(
    intSetting('ALERT_QUEUE_BATCH_SIZE', 25, 1),
    100
);

// -----------------------------------------------------------------------------
// Scheduler state
// -----------------------------------------------------------------------------

let businessStateTimer = null;
let recommendationOutcomesTimer = null;
let alertQueueTimer = null;
let morningBriefingsTimer = null;
let storeSyncTimer = null;
let featureJobTimer = null;
let recoveryActionTimer = null;
let churnScoringTimer = null;
let intelligenceAutomationTimer = null;
let trainingObservationTimer = null;
let webhookDeliveryRecoveryTimer;
let intelligenceFindingsTimer = null;
let syncStallReaperTimer = null;
let startupPassTimers = [];

let businessStateRunning = false;
let recommendationOutcomesRunning = false;
let alertQueueRunning = false;
let morningBriefingsRunning = false;
let storeSyncRunning = false;
let syncStallReaperRunning = false;
let featureJobRunning = false;
let recoveryActionRunning = false;
let churnScoringRunning = false;
let intelligenceAutomationRunning = false;
let trainingObservationRunning = false;
let intelligenceFindingsRunning = false;

let started = false;

// Prevents the same process from repeatedly triggering the daily briefing.
let lastMorningBriefingDate = null;

// -----------------------------------------------------------------------------
// Job locks (Postgres)
// -----------------------------------------------------------------------------

/**
 * Claim a job through the Postgres lock in automation_job_state.
 *
 * Returns the lock, or null when another instance holds a live claim. A
 * lock-store failure is never silent: it is logged, raised as an engineering
 * alert and recorded on the job row when the database accepts writes.
 */
// Locks this process currently holds, so a graceful shutdown (every deploy)
// can hand them back. Otherwise a dead instance's `store-sync` lock blocks the
// next instance from syncing any store for up to its 1 h TTL.
const heldLocks = new Set();

async function acquireLock(lockName, options = {}) {
    const { ttlSeconds = LOCK_TTL_SECONDS } = options;
    try {
        const lock = await acquireDbLock(prisma, lockName, { ttlSeconds });
        if (lock) heldLocks.add(lock);
        resolveAlert('scheduler_lock_store_unavailable', { subject: lockName });
        if (!lock) {
            logger.debug?.('scheduler_lock_held_elsewhere', { lock: lockName });
        }
        return lock;
    } catch (error) {
        const errorType = error?.code || error?.name || 'lock_error';
        logger.error('scheduler_lock_acquire_failed', { lock: lockName, error_type: errorType });
        raiseAlert('scheduler_lock_store_unavailable', {
            severity: 'critical', subject: lockName, error_type: errorType,
        });
        await recordJobSkip(prisma, lockName, 'lock_error', { error_type: errorType });
        return null;
    }
}

/**
 * Shorten a thrown error into something safe to persist. Prisma's validation
 * errors carry a multi-line message with the offending call and a docs link;
 * the first line names the argument and is the part an operator needs.
 */
function truncateErrorDetail(error, limit = 500) {
    const raw = error?.message;
    if (typeof raw !== 'string') return null;
    // Prisma leads with "Invalid `prisma.x.y()` invocation:" and trails with a
    // docs link; neither names the problem. The clause that does is in between.
    const informative = raw
        .split('\n')
        .map(line => line.trim())
        .filter(line => line
            && !line.startsWith('Invalid `prisma')
            && !line.startsWith('Note:')
            && !line.startsWith('https://'));
    const detail = informative.join(' — ');
    if (!detail) return null;
    return detail.length > limit ? `${detail.slice(0, limit - 1)}…` : detail;
}

/**
 * Release a lock this instance owns and record the pass outcome. `outcome`
 * is passed to releaseDbLock: { result, error, status }.
 */
async function releaseLock(lock, outcome = {}) {
    if (!lock) {
        return;
    }
    if (!heldLocks.has(lock)) {
        // Already handed back by releaseHeldSchedulerLocks during shutdown.
        return;
    }
    heldLocks.delete(lock);
    try {
        const released = await releaseDbLock(prisma, lock, outcome);
        if (!released) {
            logger.warn('scheduler_lock_release_superseded', { lock: lock.jobName });
        }
    } catch (error) {
        logger.error('scheduler_lock_release_failed', {
            lock: lock.jobName,
            error_type: error.code || error.name || 'lock_error',
        });
    }
}

// -----------------------------------------------------------------------------
// Business State
// -----------------------------------------------------------------------------

async function runBusinessStateRebuild() {
    if (businessStateRunning) {
        logger.warn('scheduler_business_state_overlap_skipped');
        return;
    }

    // Business-state rebuilds are expensive and must never fall back to
    // per-process locks: a rolling deploy can run more than one instance.
    //
    // The claim lives in Postgres, not Redis. Redis readiness is lost
    // permanently after a transient failure — ioredis stops retrying after five
    // attempts and nothing reconnects — and because this was the only job
    // demanding a distributed lock, one blip silently stopped *every* rebuild
    // until the next process restart, while the rest of the scheduler carried on
    // with local locks. That made a Node-side lock outage look like a Python
    // outage for 16+ hours.
    //
    // Postgres is already a hard dependency and is the system of record for the
    // snapshots being rebuilt, so it is the correct coordinator. The claim is
    // also visible in automation_job_state, so "did this job run?" is answerable
    // from the database without application logs.
    let lock = null;

    try {
        lock = await acquireDbLock(prisma, BUSINESS_STATE_JOB, {
            ttlSeconds: BUSINESS_STATE_LOCK_TTL_SECONDS,
        });
    } catch (error) {
        const errorType = error.code || error.name || 'lock_error';

        // This is the case that used to be invisible: the job cannot run, and
        // nothing downstream would ever notice.
        logger.error('scheduler_business_state_lock_error', { error_type: errorType });
        await recordJobSkip(prisma, BUSINESS_STATE_JOB, 'lock_error', { error_type: errorType });
        return;
    }

    if (!lock) {
        // Another instance holds a live claim. Normal during a rolling deploy,
        // and self-healing because the claim expires after its TTL.
        logger.debug?.('scheduler_business_state_lock_not_acquired');
        return;
    }

    businessStateRunning = true;

    const startedAt = Date.now();
    let succeeded = 0;
    let failed = 0;
    let processed = 0;
    let skipped = 0;

    // The failure reason used to be logged and thrown away, so the heartbeat
    // could say "failed: 1" without saying why. Bounded so a pass over many
    // organizations cannot grow this without limit.
    const failureReasons = [];
    const recordFailureReason = (organizationId, reason) => {
        if (failureReasons.length < 10) {
            failureReasons.push(`${organizationId}:${reason}`);
        }
    };

    try {
        logger.info('scheduler_business_state_started');

        const now = new Date();

        // In on demand mode the pass may open before Python has finished its
        // cold start (the dashboard asks for a rebuild and wakes it at the same
        // moment). A build sent to a sleeping service times out and would put
        // the organization on cooldown, so wait for the wake-up to land.
        if (pythonPresence.isOnDemand() && !pythonPresence.isKnownAwake()) {
            logger.info('scheduler_business_state_waiting_for_wake');
            return;
        }

        // One organization per tick, chosen by businessStateSelection:
        // merchant-requested first, then a newly connected store's first
        // snapshot, then expired snapshots. Store-less organizations are never
        // chosen and every attempt starts a retry cooldown, so nothing can
        // starve a new store or block the queue.
        const selected = await selectBusinessStateOrganization({ prisma, now });
        const organizations = selected ? [selected] : [];

        if (organizations.length === 0) {
            logger.info('scheduler_business_state_no_due_organizations');
            return;
        }

        processed = organizations.length;

        for (const organization of organizations) {
            const correlationId =
                `scheduler-business-state-${organization.id}-${Date.now()}`;

            businessStateDemand.noteAttempt(organization.id);
            logger.info('scheduler_business_state_org_selected', {
                organization_id: organization.id,
                reason: organization.reason,
                correlation_id: correlationId,
            });

            try {
                const result = await rebuildBusinessState({
                    organizationId: organization.id,
                    correlationId,
                });

                /*
                 * One tested helper decides failed / skipped / rebuilt, so a
                 * duplicate build that Python answers with HTTP 200 can never be
                 * counted as a snapshot that was written.
                 */
                const outcome = classifyRebuildOutcome(result);

                if (outcome.outcome === 'failed') {
                    failed++;
                    recordFailureReason(organization.id, outcome.reason);

                    logger.warn('scheduler_business_state_org_failed', {
                        organization_id: organization.id,
                        code: outcome.reason,
                        correlation_id: correlationId,
                    });

                    continue;
                }

                if (outcome.outcome === 'skipped') {
                    skipped++;

                    logger.warn('scheduler_business_state_org_skipped', {
                        organization_id: organization.id,
                        reason: outcome.reason,
                        correlation_id: correlationId,
                    });

                    continue;
                }

                succeeded++;
            } catch (error) {
                failed++;

                const errorType =
                    error.code || error.name || 'processing_error';
                recordFailureReason(organization.id, errorType);

                logger.error('scheduler_business_state_org_exception', {
                    organization_id: organization.id,
                    error_type: errorType,
                    correlation_id: correlationId,
                });
            }
        }

        logger.info('scheduler_business_state_completed', {
            organizations: processed,
            succeeded,
            skipped,
            failed,
            latency_ms: Date.now() - startedAt,
        });
    } catch (error) {
        logger.error('scheduler_business_state_failed', {
            error_type: error.code || error.name || 'processing_error',
            latency_ms: Date.now() - startedAt,
        });
    } finally {
        businessStateRunning = false;

        // Release only our own claim, and leave the run's outcome behind so the
        // heartbeat shows what the last pass actually did.
        // A pass that only skipped work is not a success: no snapshot was
        // written, so the heartbeat must not read as though one was.
        const passOutcome = resolvePassOutcome({
            succeeded,
            skipped,
            failed,
            failureReasons,
        });

        await releaseDbLock(prisma, lock, {
            status: passOutcome.status,
            error: passOutcome.error,
            result: {
                job: BUSINESS_STATE_JOB,
                organizations: processed,
                succeeded,
                skipped,
                failed,
                latency_ms: Date.now() - startedAt,
                finished_at: new Date().toISOString(),
            },
        });
    }
}

// -----------------------------------------------------------------------------
// Recommendation Outcomes
// -----------------------------------------------------------------------------

async function runRecommendationOutcomeEvaluation() {
    if (recommendationOutcomesRunning) {
        logger.warn('scheduler_recommendation_outcomes_overlap_skipped');
        return;
    }

    const lock = await acquireLock('recommendation-outcomes');

    if (!lock) {
        logger.debug?.(
            'scheduler_recommendation_outcomes_lock_not_acquired'
        );
        return;
    }

    recommendationOutcomesRunning = true;

    const startedAt = Date.now();

    try {
        logger.info('scheduler_recommendation_outcomes_started');

        const result = await evaluateRecommendationOutcomes({
            limit: 100,
            correlationId:
                `scheduler-recommendation-outcomes-${Date.now()}`,
        });

        if (!result.success) {
            logger.warn('scheduler_recommendation_outcomes_failed', {
                code: result.error?.code,
                latency_ms: Date.now() - startedAt,
            });

            return;
        }

        logger.info('scheduler_recommendation_outcomes_completed', {
            latency_ms: Date.now() - startedAt,
        });
    } catch (error) {
        logger.error('scheduler_recommendation_outcomes_exception', {
            error_type: error.code || error.name || 'processing_error',
        });
    } finally {
        recommendationOutcomesRunning = false;
        await releaseLock(lock);
    }
}

// -----------------------------------------------------------------------------
// Morning Briefings
// -----------------------------------------------------------------------------

function isMorningBriefingTime() {
    const now = new Date();

    return (
        now.getUTCHours() === 5 &&
        now.getUTCMinutes() === 0
    );
}

async function runMorningBriefings() {
    if (!isMorningBriefingTime()) {
        return;
    }

    const today = new Date().toISOString().slice(0, 10);

    if (lastMorningBriefingDate === today) {
        return;
    }

    if (morningBriefingsRunning) {
        logger.warn('scheduler_morning_briefings_overlap_skipped');
        return;
    }

    const lock = await acquireLock('morning-briefings');

    if (!lock) {
        return;
    }

    // One send per UTC day across instances: the daily claim is a durable
    // Postgres fact, released again only if generation fails so the next
    // tick inside the 05:00 window can retry.
    let dailyClaim = null;
    try {
        dailyClaim = await coordination.acquireLease(`morning-briefings:${today}`, {
            ttlSeconds: 36 * 60 * 60, purpose: 'daily_claim',
        });
    } catch (error) {
        logger.error('scheduler_morning_briefings_claim_failed', {
            error_type: error.code || error.name || 'claim_error',
        });
    }
    if (!dailyClaim) {
        await releaseLock(lock, { status: 'completed', result: { skipped: 'already_claimed_or_unavailable', date_utc: today } });
        return;
    }

    morningBriefingsRunning = true;

    const startedAt = Date.now();

    try {
        logger.info('scheduler_morning_briefings_started', {
            date_utc: today,
        });

        const result = await generateMorningBriefings({
            correlationId:
                `scheduler-morning-briefings-${today}`,
        });

        if (!result.success) {
            logger.warn('scheduler_morning_briefings_failed', {
                code: result.error?.code,
                latency_ms: Date.now() - startedAt,
            });
            await coordination.releaseLease(dailyClaim).catch(() => false);

            return;
        }

        lastMorningBriefingDate = today;

        logger.info('scheduler_morning_briefings_completed', {
            date_utc: today,
            latency_ms: Date.now() - startedAt,
        });
    } catch (error) {
        logger.error('scheduler_morning_briefings_exception', {
            error_type: error.code || error.name || 'processing_error',
        });
        await coordination.releaseLease(dailyClaim).catch(() => false);
    } finally {
        morningBriefingsRunning = false;
        await releaseLock(lock);
    }
}

// -----------------------------------------------------------------------------
// Alert Queue
// -----------------------------------------------------------------------------

async function runAlertQueue() {
    if (alertQueueRunning) {
        logger.warn('scheduler_alert_queue_overlap_skipped');
        return;
    }

    const lock = await acquireLock('alert-queue');

    if (!lock) {
        logger.debug?.('scheduler_alert_queue_lock_not_acquired');
        return;
    }

    alertQueueRunning = true;

    const startedAt = Date.now();

    try {
        logger.info('scheduler_alert_queue_started');

        await prisma.alert_queue.updateMany({
            where: {
                status: 'processing',
                updated_at: { lt: new Date(Date.now() - 10 * 60 * 1000) },
            },
            data: { status: 'pending', updated_at: new Date() },
        });

        const alerts = await prisma.alert_queue.findMany({
            where: {
                status: 'pending',
                available_at: {
                    lte: new Date(),
                },
            },
            orderBy: [
                {
                    severity: 'desc',
                },
                {
                    available_at: 'asc',
                },
                {
                    created_at: 'asc',
                },
            ],
            take: ALERT_QUEUE_BATCH_SIZE,
        });

        if (alerts.length === 0) {
            logger.debug?.('scheduler_alert_queue_empty');

            return;
        }

        let delivered = 0;
        let failed = 0;

        for (const alert of alerts) {
            const claim = await prisma.alert_queue.updateMany({
                where: { id: alert.id, status: 'pending' },
                data: {
                    status: 'processing',
                    attempt_count: { increment: 1 },
                    updated_at: new Date(),
                },
            });
            if (claim.count !== 1) continue;
            try {
                const members = await prisma.organization_members.findMany({
                    where: { organization_id: alert.organization_id, status: 'active' },
                    select: { user_id: true },
                });
                if (members.length === 0) throw new Error('alert_has_no_recipients');
                /*
                 * Alerts that need AI-generated output should go through
                 * mlService.orchestrate().
                 *
                 * We intentionally do not assume every alert requires AI.
                 * The alert payload should explicitly indicate that.
                 */
                const requiresAi =
                    alert.payload &&
                    typeof alert.payload === 'object' &&
                    alert.payload.requires_ai === true;

                if (requiresAi) {
                    const result = await orchestrate({
                        organizationId: alert.organization_id,
                        userId: members[0].user_id,
                        message: alert.message,
                        triggerType: 'alert',
                        triggerPriority:
                            alert.severity || 'normal',
                        contextPayload: {
                            alert_id: alert.id,
                            alert_type: alert.alert_type,
                            action_url: alert.action_url,
                            payload: alert.payload,
                        },
                        correlationId:
                            `scheduler-alert-${alert.id}`,
                    });

                    if (!result.success) {
                        throw new Error(
                            result.error?.code ||
                            'alert_orchestration_failed'
                        );
                    }
                }

                await prisma.notifications.createMany({
                    data: members.map((member) => ({
                        user_id: member.user_id,
                        type: alert.alert_type,
                        message: alert.message,
                        action_url: alert.action_url,
                    })),
                });

                await prisma.alert_queue.update({
                    where: {
                        id: alert.id,
                    },
                    data: {
                        status: 'delivered',
                        delivered_at: new Date(),
                        updated_at: new Date(),
                        last_error: null,
                    },
                });

                delivered++;
            } catch (error) {
                failed++;

                const nextAttemptCount = alert.attempt_count + 1;

                await prisma.alert_queue.update({
                    where: {
                        id: alert.id,
                    },
                    data: {
                        status:
                            nextAttemptCount >= 5
                                ? 'failed'
                                : 'pending',
                        failed_at:
                            nextAttemptCount >= 5
                                ? new Date()
                                : null,
                        last_error: String(error.code || error.name || 'processing_error').slice(0, 500),
                        updated_at: new Date(),
                    },
                });

                logger.error('scheduler_alert_processing_failed', {
                    alert_id: alert.id,
                    organization_id: alert.organization_id,
                    attempt_count: nextAttemptCount,
                    error_type: error.code || error.name || 'processing_error',
                });
            }
        }

        logger.info('scheduler_alert_queue_completed', {
            processed: alerts.length,
            delivered,
            failed,
            latency_ms: Date.now() - startedAt,
        });
    } catch (error) {
        logger.error('scheduler_alert_queue_failed', {
            error_type: error.code || error.name || 'processing_error',
            latency_ms: Date.now() - startedAt,
        });
    } finally {
        alertQueueRunning = false;
        await releaseLock(lock);
    }
}

async function runFeatureQueue() {
    if (featureJobRunning) return;
    const lock = await acquireLock('feature-jobs');
    if (!lock) return;
    featureJobRunning = true;
    try {
        const result = await runFeatureJobs({ limit: 25 });
        logger.info('scheduler_feature_jobs_completed', result);
    } catch (error) {
        logger.error('scheduler_feature_jobs_failed', { error_type: error.code || error.name || 'worker_error' });
    } finally {
        featureJobRunning = false;
        await releaseLock(lock);
    }
}

async function runRecoveryQueue() {
    if (recoveryActionRunning) return;
    const lock = await acquireLock('recovery-actions');
    if (!lock) return;
    recoveryActionRunning = true;
    try {
        const result = await runRecoveryActions({ limit: 25 });
        logger.info('scheduler_recovery_actions_completed', result);
    } catch (error) {
        logger.error('scheduler_recovery_actions_failed', { error_type: error.code || error.name || 'worker_error' });
    } finally {
        recoveryActionRunning = false;
        await releaseLock(lock);
    }
}

const CHURN_SCORING_JOB = 'daily-churn';
const CHURN_SCORING_LOCK_TTL_SECONDS = intSetting(
    'CHURN_SCORING_LOCK_TTL_SECONDS',
    '900',
    60
);

/**
 * Hourly churn scoring pass.
 *
 * Coordination uses the Postgres job lock (not the Redis lock): the pass and
 * its outcome are written to `automation_job_state`, so "did churn run, and
 * did it fail?" is answerable from the database without application logs.
 * This is how the eleven-customer failure storm of 2026-11 stayed invisible
 * for days — the Redis lock left no persistent trace, and per-customer
 * warnings were only in Render logs. A pass with failures now lands as
 * `failed`/`partial` with a structured last_result, exactly like the
 * business-state rebuild.
 */
async function runChurnQueue() {
    if (churnScoringRunning) return;

    let lock = null;
    try {
        lock = await acquireDbLock(prisma, CHURN_SCORING_JOB, {
            ttlSeconds: CHURN_SCORING_LOCK_TTL_SECONDS,
        });
    } catch (error) {
        const errorType = error.code || error.name || 'lock_error';
        logger.error('scheduler_churn_scoring_lock_failed', { error_type: errorType });
        await recordJobSkip(prisma, CHURN_SCORING_JOB, 'lock_error', { error_type: errorType });
        return;
    }
    if (!lock) return;

    churnScoringRunning = true;
    const startedAt = Date.now();
    try {
        const result = await runDailyChurnScoring({ limit: 100 });
        logger.info('scheduler_churn_scoring_completed', result);
        // processed -> succeeded so deriveJobStatus can distinguish a mixed
        // pass (partial) from a total outage (failed).
        await releaseDbLock(prisma, lock, {
            result: {
                job: CHURN_SCORING_JOB,
                succeeded: result?.processed ?? 0,
                failed: result?.failed ?? 0,
                failure_reasons: result?.failure_reasons ?? {},
                latency_ms: Date.now() - startedAt,
                finished_at: new Date().toISOString(),
            },
        });
    } catch (error) {
        const errorType = error.code || error.name || 'worker_error';
        logger.error('scheduler_churn_scoring_failed', { error_type: errorType });
        await releaseDbLock(prisma, lock, {
            status: 'failed',
            error: `churn_error: ${errorType}`,
            result: {
                job: CHURN_SCORING_JOB,
                latency_ms: Date.now() - startedAt,
                finished_at: new Date().toISOString(),
            },
        });
    } finally {
        churnScoringRunning = false;
    }
}

async function runAutomationQueue() {
    if (intelligenceAutomationRunning) return;
    const lock = await acquireLock('intelligence-automation');
    if (!lock) return;
    intelligenceAutomationRunning = true;
    try {
        const result = await runIntelligenceAutomation({
            correlationId: `scheduler-automation-${Date.now()}`,
        });
        if (!result.success) {
            logger.warn('scheduler_intelligence_automation_failed', {
                error_type: result.error?.code || 'worker_error',
            });
        } else {
            logger.info('scheduler_intelligence_automation_accepted', {
                status: result.data?.status || 'accepted',
            });
        }
    } catch (error) {
        logger.error('scheduler_intelligence_automation_failed', {
            error_type: error.code || error.name || 'worker_error',
        });
    } finally {
        intelligenceAutomationRunning = false;
        await releaseLock(lock);
    }
}

const INTELLIGENCE_FINDINGS_JOB = 'intelligence-findings';

/**
 * Evaluate and persist intelligence findings for every tenant that has a store.
 *
 * Findings were previously evaluated only when a merchant called the refresh
 * endpoint, so a qualifying condition could exist for weeks and never be
 * recorded — intelligence_findings had never held a row in production. The
 * detection rules and their evidence gates are deliberately untouched: this
 * supplies only the missing automated caller.
 *
 * Writes stay controlled because persistVerifiedFindings skips any candidate
 * whose evidence is not verified, rechecks store ownership per row, and upserts
 * on organization_id_dedupe_key — so repeated passes update a finding instead
 * of duplicating it.
 */
async function runIntelligenceFindingsRefresh() {
    if (intelligenceFindingsRunning) {
        return;
    }

    let lock = null;
    const startedAt = Date.now();

    try {
        lock = await acquireDbLock(prisma, INTELLIGENCE_FINDINGS_JOB, {
            ttlSeconds: FINDINGS_LOCK_TTL_SECONDS,
        });
    } catch (error) {
        const errorType = error?.code || error?.name || 'unknown';

        // A lock failure must be visible. The Business State rebuild was
        // silently skipped for 16 hours because this case only logged at debug.
        logger.error('scheduler_findings_lock_error', { error_type: errorType });
        await recordJobSkip(prisma, INTELLIGENCE_FINDINGS_JOB, 'lock_error', {
            error_type: errorType,
        });
        return;
    }

    if (!lock) {
        // Another instance holds this pass. Expected in a multi-instance deploy.
        return;
    }

    intelligenceFindingsRunning = true;

    let organizationsEvaluated = 0;
    let findingsPersisted = 0;
    let findingsCleared = 0;
    let organizationFailures = 0;

    try {
        // Only tenants that actually have a store can produce findings. distinct
        // keeps this to one bounded query rather than loading every store row.
        const organizations = await prisma.stores.findMany({
            select: { organization_id: true },
            distinct: ['organization_id'],
            orderBy: { organization_id: 'asc' },
            take: FINDINGS_ORG_BATCH_SIZE,
        });

        for (const row of organizations) {
            const organizationId = row?.organization_id;
            if (!organizationId) continue;

            // One tenant failing must not stop the remaining tenants, and must
            // not leak another tenant's data into this evaluation.
            try {
                // Refresh the ShopifyQL sessions funnel first (6-hour guard per
                // store) so funnel detectors read current snapshots. A funnel
                // failure never blocks the findings pass.
                await refreshOrganizationFunnels(prisma, organizationId).catch((error) => {
                    logger.warn('scheduler_funnel_refresh_failed', {
                        organization_id: organizationId,
                        error_type: error?.code || error?.name || 'unknown',
                    });
                });
                const evaluated = await evaluateOrganizationFindings(
                    prisma,
                    organizationId
                );
                const saved = await persistVerifiedFindings(
                    prisma,
                    organizationId,
                    evaluated.findings
                );

                organizationsEvaluated += 1;
                findingsPersisted += Number.isInteger(saved) ? saved : 0;
                const cleared = await clearUnobservedFindings(prisma, organizationId, evaluated);
                findingsCleared += Number.isInteger(cleared) ? cleared : 0;
            } catch (error) {
                organizationFailures += 1;
                logger.error('scheduler_findings_organization_failed', {
                    organization_id: organizationId,
                    error_type: error?.code || error?.name || 'unknown',
                });
            }
        }

        // Finding contract v2: active findings not re-observed this pass (for
        // example a disconnected store) still get a contract written.
        let contractsBackfilled = 0;
        try {
            contractsBackfilled = await backfillFindingContracts(prisma);
        } catch (error) {
            logger.warn('scheduler_finding_contract_backfill_failed', {
                error_type: error?.code || error?.name || 'unknown',
            });
        }

        logger.info('scheduler_intelligence_findings_completed', {
            contracts_backfilled: contractsBackfilled,
            organizations_evaluated: organizationsEvaluated,
            findings_persisted: findingsPersisted,
            findings_cleared: findingsCleared,
            organization_failures: organizationFailures,
            latency_ms: Date.now() - startedAt,
        });
    } catch (error) {
        logger.error('scheduler_intelligence_findings_failed', {
            error_type: error?.code || error?.name || 'unknown',
        });
    } finally {
        intelligenceFindingsRunning = false;

        await releaseDbLock(prisma, lock, {
            result: {
                job: INTELLIGENCE_FINDINGS_JOB,
                organizations_evaluated: organizationsEvaluated,
                findings_persisted: findingsPersisted,
                findings_cleared: findingsCleared,
                organization_failures: organizationFailures,
                latency_ms: Date.now() - startedAt,
                finished_at: new Date().toISOString(),
            },
        });
    }
}

async function runTrainingObservationQueue() {
    if (trainingObservationRunning) return;
    const lock = await acquireLock('training-observations');
    if (!lock) return;
    trainingObservationRunning = true;
    try {
        const result = await runTrainingObservationFinalization({ limit: 100 });
        logger.info('scheduler_training_observations_completed', result);
    } catch (error) {
        logger.error('scheduler_training_observations_failed', {
            error_type: error.code || error.name || 'worker_error',
        });
    } finally {
        trainingObservationRunning = false;
        await releaseLock(lock);
    }
}

async function promoteInactiveCheckouts() {
    // Inactivity is not Shopify abandonment evidence. Keep these records in
    // their explicit pending/unknown lifecycle until abandonedCheckouts or a
    // verified order supplies a definitive transition. Do not send messages.
    const cutoff = new Date(Date.now() - ABANDONMENT_INACTIVITY_MS);
    const count = await prisma.abandoned_carts.count({
        where: {
            status: 'pending',
            recovered_at: null,
            updated_at: { lte: cutoff },
            stores: { platform: 'shopify', status: { in: ['active', 'connected', 'syncing'] } },
        },
    });
    logger.info('scheduler_inactive_checkouts_observed', { count, lifecycle_changed: false });
    return count;
}

// Store synchronization is supervised (syncSupervisor.js): due-store
// selection honours per-store backoff and authorization state, failures are
// isolated per store, and the pass counters — including skip reasons and the
// stores waiting on backoff or on the merchant — are written to
// automation_job_state under the 'store-sync' job.
const STORE_SYNC_JOB = 'store-sync';
// The pass renews its claim every STORE_SYNC_LOCK_RENEW_MS, so the TTL only
// has to outlive a dead process, not a whole pass. With a 1 h TTL, a deploy
// that killed a pass blocked every store's sync for up to an hour.
const STORE_SYNC_LOCK_TTL_SECONDS = intSetting('STORE_SYNC_LOCK_TTL_SECONDS', '600', 300);
const STORE_SYNC_LOCK_RENEW_MS = 60 * 1000;

async function renewSchedulerLock(lock) {
    if (!lock?.token) return false;
    try {
        const renewed = await prisma.$executeRaw`
            UPDATE automation_job_state
            SET last_started_at = now(), updated_at = now()
            WHERE job_name = ${lock.jobName}
              AND status = 'running'
              AND last_result->>'lock_token' = ${lock.token}
        `;
        return renewed === 1;
    } catch (error) {
        logger.warn('scheduler_lock_renew_failed', { lock: lock.jobName, error_type: error?.code || error?.name || 'lock_error' });
        return false;
    }
}

async function runStoreSync() {
    if (storeSyncRunning) return;
    const lock = await acquireLock(STORE_SYNC_JOB, { ttlSeconds: STORE_SYNC_LOCK_TTL_SECONDS });
    if (!lock) return;
    storeSyncRunning = true;
    const startedAt = Date.now();
    let outcome = {};
    const lockHeartbeat = setInterval(() => { void renewSchedulerLock(lock); }, STORE_SYNC_LOCK_RENEW_MS);
    lockHeartbeat.unref?.();

    try {
        // Observation only: it must never block synchronization.
        try {
            await promoteInactiveCheckouts();
        } catch (observationError) {
            logger.warn('scheduler_inactive_checkouts_observation_failed', {
                error_type: observationError?.code || observationError?.name || 'observation_error',
            });
        }
        const counters = await runStoreSyncPass({
            db: prisma,
            syncFn: (store) => syncShopifyStore(store, { reconcileWebhooks: false }),
            now: Date.now(),
            intervalMs: STORE_SYNC_INTERVAL_MS,
            limit: 10,
        });
        const result = { ...counters, latency_ms: Date.now() - startedAt };
        outcome = { result };
        const log = counters.failed > 0 ? logger.warn : logger.info;
        log.call(logger, 'scheduler_store_sync_completed', result);
    } catch (error) {
        const errorType = error.code || error.name || 'scheduler_error';
        // `errorType` is only the class name, which is not enough to act on: a
        // PrismaClientValidationError reads identically whether the cause is a
        // bad filter, a bad value or a missing field. Production spent an hour
        // with `last_error = 'PrismaClientValidationError'` and no way to tell
        // which clause was wrong. Keep the message too, bounded, so the next
        // failure names its own cause.
        const detail = truncateErrorDetail(error);
        logger.error('scheduler_store_sync_failed', { error_type: errorType, error_detail: detail });
        raiseAlert('store_sync_pass_failed', {
            severity: 'critical', subject: STORE_SYNC_JOB, error_type: errorType, error_detail: detail,
        });
        outcome = {
            status: 'failed',
            error: detail ? `${errorType}: ${detail}` : errorType,
            result: { latency_ms: Date.now() - startedAt },
        };
    } finally {
        clearInterval(lockHeartbeat);
        storeSyncRunning = false;
        await releaseLock(lock, outcome);
    }
}

// Order-history certification on its own cadence (see
// intelligenceShopifyCoverageProducer.runCoverageCertificationPass).
/**
 * Billing housekeeping.
 *
 * Three jobs that all answer the same question — "what happened while nobody
 * was looking?" — and that all used to have no answer:
 *
 * `billing-reconciliation` (every 30 min) asks Paystack about charges that never
 * settled. Without it, a webhook into a mid-deploy URL is a merchant who paid and
 * did not get their plan until they complained.
 *
 * `billing-dunning` (every hour) sends the emails that a `past_due` status
 * change never sent. Idempotent per stage, so an hourly cadence costs nothing.
 *
 * `billing-webhook-maintenance` (daily) releases claims abandoned by a crash and
 * prunes rows past retention. Paystack retries for 72 hours, so a claim stuck at
 * `claimed` is a delivery that would otherwise be lost forever.
 */
const BILLING_RECONCILIATION_INTERVAL_MS = intSetting('BILLING_RECONCILIATION_INTERVAL_MS', String(30 * 60 * 1000), 60 * 1000);
let billingReconciliationRunning = false;
let billingReconciliationTimer = null;

async function runBillingReconciliation() {
    if (billingReconciliationRunning || process.env.BILLING_RECONCILIATION_ENABLED === 'false') return;
    const lock = await acquireLock('billing-reconciliation', { ttlSeconds: 1500 });
    if (!lock) return;
    billingReconciliationRunning = true;
    let outcome = {};
    try {
        const { runReconciliationPass } = require('./reconciliation');
        const result = await runReconciliationPass(prisma, { now: new Date() });
        outcome = { status: 'completed', result };
        // Settling a charge means a webhook was missed, which is worth knowing
        // even though the outcome is a correct one.
        (result.settled > 0 || result.mismatched > 0 ? logger.warn : logger.info)
            .call(logger, 'scheduler_billing_reconciliation_completed', result);
    } catch (error) {
        const errorType = error?.code || error?.name || 'reconciliation_error';
        logger.warn('scheduler_billing_reconciliation_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        billingReconciliationRunning = false;
        await releaseLock(lock, outcome);
    }
}

const BILLING_DUNNING_INTERVAL_MS = intSetting('BILLING_DUNNING_INTERVAL_MS', String(60 * 60 * 1000), 5 * 60 * 1000);
let billingDunningRunning = false;
let billingDunningTimer = null;

async function runBillingDunning() {
    if (billingDunningRunning || process.env.BILLING_DUNNING_ENABLED === 'false') return;
    const lock = await acquireLock('billing-dunning', { ttlSeconds: 900 });
    if (!lock) return;
    billingDunningRunning = true;
    let outcome = {};
    try {
        const { runDunningPass } = require('./dunning');
        const result = await runDunningPass(prisma, { now: new Date(), logger });
        outcome = { status: 'completed', result };
        (result.failed > 0 ? logger.warn : logger.info).call(logger, 'scheduler_billing_dunning_completed', result);
    } catch (error) {
        const errorType = error?.code || error?.name || 'dunning_error';
        logger.warn('scheduler_billing_dunning_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        billingDunningRunning = false;
        await releaseLock(lock, outcome);
    }
}

const BILLING_WEBHOOK_MAINTENANCE_INTERVAL_MS = intSetting('BILLING_WEBHOOK_MAINTENANCE_INTERVAL_MS', String(6 * 60 * 60 * 1000), 5 * 60 * 1000);
let billingWebhookMaintenanceRunning = false;
let billingWebhookMaintenanceTimer = null;

async function runBillingWebhookMaintenance() {
    if (billingWebhookMaintenanceRunning) return;
    const lock = await acquireLock('billing-webhook-maintenance', { ttlSeconds: 900 });
    if (!lock) return;
    billingWebhookMaintenanceRunning = true;
    let outcome = {};
    try {
        const webhookEvents = require('./webhookEvents');
        const stale = await webhookEvents.releaseStaleClaims(prisma, { now: new Date() });
        const pruned = await webhookEvents.prune(prisma, { now: new Date() });
        outcome = { status: 'completed', result: { ...stale, ...pruned } };
        (stale.released > 0 ? logger.warn : logger.info)
            .call(logger, 'scheduler_billing_webhook_maintenance_completed', outcome.result);
    } catch (error) {
        const errorType = error?.code || error?.name || 'webhook_maintenance_error';
        logger.warn('scheduler_billing_webhook_maintenance_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        billingWebhookMaintenanceRunning = false;
        await releaseLock(lock, outcome);
    }
}

const ORDER_COVERAGE_INTERVAL_MS = intSetting('ORDER_COVERAGE_INTERVAL_MS', String(60 * 60 * 1000), 60 * 1000);
let orderCoverageRunning = false;
let orderCoverageTimer = null;

async function runOrderCoverageCertification() {
    if (orderCoverageRunning) return;
    const lock = await acquireLock('order-coverage', { ttlSeconds: 900 });
    if (!lock) return;
    orderCoverageRunning = true;
    let outcome = {};
    try {
        const { runCoverageCertificationPass } = require('./intelligenceShopifyCoverageProducer');
        const result = await runCoverageCertificationPass(prisma, { now: new Date() });
        outcome = { status: 'completed', result };
        logger.info('scheduler_order_coverage_completed', result);
    } catch (error) {
        const errorType = error?.code || error?.name || 'coverage_error';
        logger.warn('scheduler_order_coverage_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        orderCoverageRunning = false;
        await releaseLock(lock, outcome);
    }
}

// Revenue-leak program: grade the detectors against the ground-truth probes
// for every connected store and write the precision ledger
// (leakProgram/replayJob). Runs are skipped when one completed in the last
// 20 hours, so restarts do not multiply them. LEAK_REPLAY_ENABLED=false
// switches it off.
const LEAK_REPLAY_INTERVAL_MS = intSetting('LEAK_REPLAY_INTERVAL_MS', String(6 * 60 * 60 * 1000), 15 * 60 * 1000);
let leakReplayRunning = false;
let leakReplayTimer = null;

async function runLeakReplay() {
    if (leakReplayRunning || process.env.LEAK_REPLAY_ENABLED === 'false') return;
    const lock = await acquireLock('leak-replay', { ttlSeconds: 3600 });
    if (!lock) return;
    leakReplayRunning = true;
    let outcome = {};
    try {
        // Phase 1: re-read a sample of orders from Shopify and compare the money
        // columns to the cent. Independent of the replay; never blocks it.
        try {
            const { runOrderMoneyAudits } = require('./leakProgram/orderMoneyAudit');
            const audit = await runOrderMoneyAudits(prisma, { now: new Date(), logger });
            (audit.failed > 0 ? logger.warn : logger.info).call(logger, 'scheduler_order_money_audit_completed', audit);
        } catch (auditError) {
            logger.warn('scheduler_order_money_audit_failed', { error_type: auditError?.code || auditError?.name || 'order_money_audit_error' });
        }
        const { runScheduledReplays } = require('./leakProgram/replayJob');
        const result = await runScheduledReplays(prisma, { now: new Date(), logger });
        outcome = { status: 'completed', result };
        (result.failed > 0 ? logger.warn : logger.info).call(logger, 'scheduler_leak_replay_completed', result);
    } catch (error) {
        const errorType = error?.code || error?.name || 'leak_replay_error';
        logger.warn('scheduler_leak_replay_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        leakReplayRunning = false;
        await releaseLock(lock, outcome);
    }
}

// Move installs still on a non-expiring Shopify offline token to expiring
// tokens (shopifyTokenMigration). A no-op unless
// SHOPIFY_EXPIRING_OFFLINE_TOKENS=true; the summary lands in last_result.
const TOKEN_MIGRATION_INTERVAL_MS = intSetting('SHOPIFY_TOKEN_MIGRATION_INTERVAL_MS', String(60 * 60 * 1000), 5 * 60 * 1000);
let tokenMigrationRunning = false;
let tokenMigrationTimer = null;

async function runShopifyTokenMigration() {
    if (tokenMigrationRunning) return;
    const { migrationEnabled, runTokenMigrationPass } = require('./shopifyTokenMigration');
    if (!migrationEnabled()) return;
    const lock = await acquireLock('shopify-token-migration', { ttlSeconds: 900 });
    if (!lock) return;
    tokenMigrationRunning = true;
    let outcome = {};
    try {
        const pass = await runTokenMigrationPass(prisma, { now: () => new Date() });
        const { results, ...summary } = pass;
        outcome = { status: 'completed', result: summary };
        const log = summary.rejected > 0 || summary.retry_later > 0 ? logger.warn : logger.info;
        log.call(logger, 'scheduler_shopify_token_migration_completed', {
            candidates: summary.candidates, migrated: summary.migrated, rejected: summary.rejected,
            retry_later: summary.retry_later, superseded: summary.superseded, skipped: summary.skipped?.length || 0,
        });
    } catch (error) {
        const errorType = error?.code || error?.name || 'token_migration_error';
        logger.warn('scheduler_shopify_token_migration_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        tokenMigrationRunning = false;
        await releaseLock(lock, outcome);
    }
}

// Task 229 §3/§9: reap sync domains stuck in `running` (no worker progress
// beyond the stall window) and drive their stores to a canonical terminal
// state. This is what un-sticks a store wedged in initial_sync_status='running'
// / recovery_status='recovering'. Idempotent + bounded; safe to run on every
// interval — it only acts on genuinely stale in-flight stores.
async function runSyncStallReaper() {
    if (syncStallReaperRunning) return;
    const lock = await acquireLock('sync-stall-reaper');
    if (!lock) return;
    syncStallReaperRunning = true;
    const startedAt = Date.now();
    let outcome = {};
    try {
        const result = await runReaper(prisma, { now: Date.now() });
        const housekeeping = await runCoordinationHousekeeping();
        outcome = {
            result: {
                considered: result.considered,
                reaped_domains: result.reaped_domains,
                terminalized_stores: result.terminalized_stores,
                refined_stores: result.refined_stores,
                errors: (result.errors || []).length,
                ...housekeeping,
                latency_ms: Date.now() - startedAt,
            },
        };
        const repaired = result.reaped_domains > 0 || result.terminalized_stores > 0;
        const refined = result.refined_stores > 0;
        if (repaired || refined) {
            logger.warn('scheduler_sync_stall_reaper_repaired', {
                considered: result.considered,
                reaped_domains: result.reaped_domains,
                terminalized_stores: result.terminalized_stores,
                refined_stores: result.refined_stores,
                refine_considered: result.refine_considered,
                reaped: result.results.flatMap(r => r.reaped || []),
                terminalized: result.results.filter(r => r.changed && !r.refined).map(r => r.store_id),
                refined: result.results.filter(r => r.changed && r.refined).map(r => r.store_id),
                errors: result.errors || [],
                latency_ms: Date.now() - startedAt,
            });
            // A store just released from a dead run is due again (its
            // last_synced_at was never advanced). Resume it now instead of
            // waiting up to a full store-sync interval. The pass owns its own
            // lock and per-store lease, so a concurrent pass is a no-op.
            if (result.terminalized_stores > 0 && started) {
                const kick = setTimeout(() => { void scheduledStoreSync(); }, 1000);
                kick.unref?.();
            }
        } else {
            logger.info('scheduler_sync_stall_reaper_completed', {
                considered: result.considered,
                refine_considered: result.refine_considered,
                errors: result.errors || [],
                latency_ms: Date.now() - startedAt,
            });
        }
    } catch (error) {
        const errorType = error?.code || error?.name || 'reaper_error';
        logger.error('scheduler_sync_stall_reaper_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        syncStallReaperRunning = false;
        await releaseLock(lock, outcome);
    }
}

// Expired coordination leases/claims are deleted, and authorization requests
// the merchant never acted on are marked expired, so neither table grows
// without bound and a stale request is never presented as current.
async function runCoordinationHousekeeping() {
    const summary = { leases_purged: null, authorization_requests_expired: null };
    try {
        summary.leases_purged = await coordination.purgeExpired({ db: prisma });
    } catch (error) {
        logger.warn('coordination_purge_failed', { error_type: error?.code || error?.name });
    }
    try {
        const { expireStaleRequests } = require('./authorizationRequests');
        summary.authorization_requests_expired = await expireStaleRequests({ db: prisma });
    } catch (error) {
        logger.warn('authorization_request_expiry_failed', { error_type: error?.code || error?.name });
    }
    return summary;
}

async function runWebhookDeliveryRecovery() {
    const lock = await acquireLock('webhook-delivery-recovery');
    if (!lock) return;
    let outcome = {};
    try {
        const result = await recoverStuckDeliveries({ olderThanSeconds: WEBHOOK_DELIVERY_STALE_SECONDS });
        if (result.recovered) {
            logger.warn('scheduler_webhook_delivery_recovery_completed', result);
        }
        outcome = { result: { ...result } };
        return result;
    } catch (error) {
        const errorType = error?.code || error?.name || 'recovery_error';
        logger.error('scheduler_webhook_delivery_recovery_failed', { error_type: errorType });
        outcome = { status: 'failed', error: errorType };
    } finally {
        await releaseLock(lock, outcome);
    }
}

// -----------------------------------------------------------------------------
// Start
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// Python on demand (Render free hours)
// -----------------------------------------------------------------------------

/*
 * Jobs whose work is calls to the Python service run through pythonJob: in on
 * demand mode (the default on Render) they run only while Python is in use, so
 * the scheduler neither wakes it nor keeps it awake on its own. Their inputs
 * are durable (Postgres queues and snapshots), so a skipped tick is picked up
 * the next time Python is awake. A skip is not a failure: nothing is recorded
 * as failed and no alert is raised. Store sync and webhook recovery always run
 * (backgroundJob); their occasional Python calls quietly defer while it sleeps.
 */
const { pythonJob, backgroundJob } = pythonPresence;

const scheduledBusinessState = pythonJob('business-state', runBusinessStateRebuild);
const scheduledRecommendationOutcomes = pythonJob('recommendation-outcomes', runRecommendationOutcomeEvaluation);
const scheduledAlertQueue = pythonJob('alert-queue', runAlertQueue);
const scheduledMorningBriefings = pythonJob('morning-briefings', runMorningBriefings);
const scheduledFeatureQueue = pythonJob('feature-queue', runFeatureQueue);
const scheduledRecoveryQueue = pythonJob('recovery-queue', runRecoveryQueue);
const scheduledChurnQueue = pythonJob('churn-queue', runChurnQueue);
const scheduledAutomationQueue = pythonJob('intelligence-automation', runAutomationQueue);
const scheduledStoreSync = backgroundJob('store-sync', runStoreSync);
const scheduledWebhookDeliveryRecovery = backgroundJob('webhook-delivery-recovery', runWebhookDeliveryRecovery);

function startScheduler() {
    if (started) {
        logger.warn('scheduler_already_started');
        return;
    }

    started = true;

    logger.info('scheduler_started', {
        business_state_interval_ms:
            BUSINESS_STATE_INTERVAL_MS,

        recommendation_outcomes_interval_ms:
            RECOMMENDATION_OUTCOMES_INTERVAL_MS,

        alert_queue_interval_ms:
            ALERT_QUEUE_INTERVAL_MS,

        morning_briefings_check_interval_ms:
            MORNING_BRIEFINGS_INTERVAL_MS,

        intelligence_findings_interval_ms:
            INTELLIGENCE_FINDINGS_INTERVAL_MS,
    });

    /*
     * Run the minute-based jobs immediately so the application does not wait
     * one full minute after startup — but staggered, so a restart does not
     * open a burst of concurrent Python sessions against a 12-connection pool.
     *
     * Order matters: the jobs that produce intelligence other jobs read come
     * first, and the hourly findings pass comes last because nothing depends
     * on it during warm-up.
     */
    const startupPasses = [
        ['business-state', scheduledBusinessState],
        ['recommendation-outcomes', scheduledRecommendationOutcomes],
        ['alert-queue', scheduledAlertQueue],
        ['store-sync', scheduledStoreSync],
        ['sync-stall-reaper', runSyncStallReaper],
        ['feature-queue', scheduledFeatureQueue],
        ['recovery-queue', scheduledRecoveryQueue],
        ['churn-queue', scheduledChurnQueue],
        ['intelligence-automation', scheduledAutomationQueue],
        ['training-observations', runTrainingObservationQueue],
        ['intelligence-findings', runIntelligenceFindingsRefresh],
        ['webhook-delivery-recovery', scheduledWebhookDeliveryRecovery],
        ['order-coverage', runOrderCoverageCertification],
        ['shopify-token-migration', runShopifyTokenMigration],
        // Last: it grades the findings the passes above just produced.
        ['leak-replay', runLeakReplay],
    ];

    startupPasses.forEach(([jobName, runPass], index) => {
        const delay = index * SCHEDULER_STARTUP_STAGGER_MS;

        const timer = setTimeout(() => {
            startupPassTimers = startupPassTimers.filter(
                (candidate) => candidate !== timer
            );

            // A startup pass must never reject unhandled: an uncaught rejection
            // during warm-up would take the process down before it served traffic.
            Promise.resolve()
                .then(runPass)
                .catch((error) => {
                    logger.error('scheduler_startup_pass_failed', {
                        job: jobName,
                        error_type: error?.code || error?.name || 'startup_error',
                    });
                });
        }, delay);

        // Never hold the event loop open for warm-up alone.
        timer.unref?.();
        startupPassTimers.push(timer);
    });

    logger.info('scheduler_startup_passes_scheduled', {
        passes: startupPasses.length,
        stagger_ms: SCHEDULER_STARTUP_STAGGER_MS,
        warmup_window_ms:
            Math.max(0, startupPasses.length - 1) * SCHEDULER_STARTUP_STAGGER_MS,
    });

    businessStateTimer = setInterval(
        scheduledBusinessState,
        BUSINESS_STATE_INTERVAL_MS
    );

    billingReconciliationTimer = setInterval(() => { void runBillingReconciliation(); }, BILLING_RECONCILIATION_INTERVAL_MS);
    billingReconciliationTimer.unref?.();
    billingDunningTimer = setInterval(() => { void runBillingDunning(); }, BILLING_DUNNING_INTERVAL_MS);
    billingDunningTimer.unref?.();
    billingWebhookMaintenanceTimer = setInterval(() => { void runBillingWebhookMaintenance(); }, BILLING_WEBHOOK_MAINTENANCE_INTERVAL_MS);
    billingWebhookMaintenanceTimer.unref?.();

    orderCoverageTimer = setInterval(() => { void runOrderCoverageCertification(); }, ORDER_COVERAGE_INTERVAL_MS);
    orderCoverageTimer.unref?.();
    leakReplayTimer = setInterval(() => { void runLeakReplay(); }, LEAK_REPLAY_INTERVAL_MS);
    leakReplayTimer.unref?.();
    tokenMigrationTimer = setInterval(() => { void runShopifyTokenMigration(); }, TOKEN_MIGRATION_INTERVAL_MS);
    tokenMigrationTimer.unref?.();

    recommendationOutcomesTimer = setInterval(
        scheduledRecommendationOutcomes,
        RECOMMENDATION_OUTCOMES_INTERVAL_MS
    );

    alertQueueTimer = setInterval(
        scheduledAlertQueue,
        ALERT_QUEUE_INTERVAL_MS
    );

    storeSyncTimer = setInterval(
        scheduledStoreSync,
        STORE_SYNC_INTERVAL_MS
    );

    syncStallReaperTimer = setInterval(
        runSyncStallReaper,
        SYNC_STALL_REAPER_INTERVAL_MS
    );

    featureJobTimer = setInterval(scheduledFeatureQueue, FEATURE_JOB_INTERVAL_MS);
    recoveryActionTimer = setInterval(scheduledRecoveryQueue, RECOVERY_ACTION_INTERVAL_MS);
    churnScoringTimer = setInterval(scheduledChurnQueue, CHURN_SCORING_INTERVAL_MS);
    intelligenceAutomationTimer = setInterval(
        scheduledAutomationQueue,
        INTELLIGENCE_AUTOMATION_INTERVAL_MS
    );
    trainingObservationTimer = setInterval(
        runTrainingObservationQueue,
        CHURN_SCORING_INTERVAL_MS
    );

    intelligenceFindingsTimer = setInterval(
        runIntelligenceFindingsRefresh,
        INTELLIGENCE_FINDINGS_INTERVAL_MS
    );

    webhookDeliveryRecoveryTimer = setInterval(
        scheduledWebhookDeliveryRecovery,
        WEBHOOK_DELIVERY_RECOVERY_INTERVAL_MS
    );

    /*
     * This checks every minute, but runMorningBriefings() only executes
     * when the UTC time is exactly 05:00.
     */
    morningBriefingsTimer = setInterval(
        scheduledMorningBriefings,
        MORNING_BRIEFINGS_INTERVAL_MS
    );
}

// -----------------------------------------------------------------------------
// Stop
// -----------------------------------------------------------------------------

/**
 * Release every scheduler lock this process holds (graceful shutdown). The
 * pass is recorded as failed with an explicit interruption reason, never as
 * completed. Token-matched, so a lock already taken over is left alone.
 */
async function releaseHeldSchedulerLocks({ reason = 'shutdown' } = {}) {
    const locks = [...heldLocks];
    heldLocks.clear();
    const results = await Promise.allSettled(locks.map(lock => releaseDbLock(prisma, lock, {
        status: 'failed',
        error: `interrupted_by_${String(reason).toLowerCase().slice(0, 40)}`,
        result: { interrupted: true },
    })));
    return { released: results.filter(r => r.status === 'fulfilled' && r.value).length, total: locks.length };
}

function stopScheduler() {
    if (!started) {
        return;
    }

    logger.info('scheduler_stopping');

    if (billingReconciliationTimer) {
        clearInterval(billingReconciliationTimer);
        billingReconciliationTimer = null;
    }

    if (billingDunningTimer) {
        clearInterval(billingDunningTimer);
        billingDunningTimer = null;
    }

    if (billingWebhookMaintenanceTimer) {
        clearInterval(billingWebhookMaintenanceTimer);
        billingWebhookMaintenanceTimer = null;
    }

    if (orderCoverageTimer) {
        clearInterval(orderCoverageTimer);
        orderCoverageTimer = null;
    }

    if (leakReplayTimer) {
        clearInterval(leakReplayTimer);
        leakReplayTimer = null;
    }

    if (tokenMigrationTimer) {
        clearInterval(tokenMigrationTimer);
        tokenMigrationTimer = null;
    }

    if (businessStateTimer) {
        clearInterval(businessStateTimer);
        businessStateTimer = null;
    }

    if (recommendationOutcomesTimer) {
        clearInterval(recommendationOutcomesTimer);
        recommendationOutcomesTimer = null;
    }

    if (alertQueueTimer) {
        clearInterval(alertQueueTimer);
        alertQueueTimer = null;
    }

    if (storeSyncTimer) {
        clearInterval(storeSyncTimer);
        storeSyncTimer = null;
    }

    if (syncStallReaperTimer) {
        clearInterval(syncStallReaperTimer);
        syncStallReaperTimer = null;
    }

    if (morningBriefingsTimer) {
        clearInterval(morningBriefingsTimer);
        morningBriefingsTimer = null;
    }

    if (featureJobTimer) {
        clearInterval(featureJobTimer);
        featureJobTimer = null;
    }

    if (recoveryActionTimer) {
        clearInterval(recoveryActionTimer);
        recoveryActionTimer = null;
    }

    if (churnScoringTimer) {
        clearInterval(churnScoringTimer);
        churnScoringTimer = null;
    }

    if (intelligenceAutomationTimer) {
        clearInterval(intelligenceAutomationTimer);
        intelligenceAutomationTimer = null;
    }

    if (trainingObservationTimer) {
        clearInterval(trainingObservationTimer);
        trainingObservationTimer = null;
    }

    if (webhookDeliveryRecoveryTimer) {
        clearInterval(webhookDeliveryRecoveryTimer);
        webhookDeliveryRecoveryTimer = null;
    }

    if (intelligenceFindingsTimer) {
        clearInterval(intelligenceFindingsTimer);
        intelligenceFindingsTimer = null;
    }

    // Cancel any warm-up pass that has not fired yet, so a stop during start-up
    // cannot leave a job running after the scheduler reports itself stopped.
    for (const timer of startupPassTimers) {
        clearTimeout(timer);
    }
    startupPassTimers = [];

    started = false;

    logger.info('scheduler_stopped');
}

// -----------------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------------

module.exports = {
    startScheduler,
    stopScheduler,
    runAlertQueue,
    runChurnQueue,
    runFeatureQueue,
    runWebhookDeliveryRecovery,
    runSyncStallReaper,
    releaseHeldSchedulerLocks,
    runOrderCoverageCertification,
    runShopifyTokenMigration,
    runLeakReplay,
    renewSchedulerLock,
    runRecoveryQueue,
    runAutomationQueue,
    runTrainingObservationQueue,
    runIntelligenceFindingsRefresh,
    runStoreSync,
    runCoordinationHousekeeping,
    promoteInactiveCheckouts,
};

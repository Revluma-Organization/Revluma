/**
 * State for the Founding Merchants application.
 *
 * New visitors start on the quick join (work email and store address), which
 * puts them on the waitlist straight away; the full three step application is
 * optional after that and opens with those two answers filled in.
 *
 * The server is the source of truth: answers shown after a load or a save are
 * the ones the server returned, and the page only moves past a step once the
 * server has confirmed it saved. Local storage only keeps answers that failed
 * to save, so they can be offered back (see recovery.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, newIdempotencyKey, waitlistApi, type Application } from "./api";
import { forgetAllUnsaved, forgetUnsaved, keepUnsaved, unsavedDrafts } from "./recovery";
import { REFERRAL_FORMAT, captureReferral, captureSource, rememberReferral, storeFromSearch } from "./referral";
import { EMPTY_ANSWERS, STEP_FIELDS, stepPayload, validateJoin, validateStep, type Answers, type Errors, type StepNumber } from "./schema";

export type Screen = 1 | 2 | 3 | 4; // 4 = review
export type View = "loading" | "load-error" | "join" | "form" | "resume" | "done";
export type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; step: StepNumber } | { kind: "error"; message: string };
export type Notice = { tone: "info" | "warn"; text: string; action?: "resume" } | null;

const START_IN_FLIGHT_RETRIES = 3;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A first save with an Idempotency-Key, retrying its well-known races. */
async function firstSave(send: (key: string) => Promise<Application>, key: { current: string | null }): Promise<Application> {
  key.current ??= newIdempotencyKey();
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await send(key.current);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === "START_IN_FLIGHT" && attempt < START_IN_FLIGHT_RETRIES) {
        await wait(800 * (attempt + 1));
        continue;
      }
      if (error.code === "START_REPLAY_REJECTED" && attempt === 0) {
        // The answers changed since a lost first save (a new email): start afresh.
        key.current = newIdempotencyKey();
        continue;
      }
      throw error;
    }
  }
}

/** On the list or further along: there is no form left to show by default. */
const isListed = (app: Application | null) => Boolean(app && app.status !== "in_progress");

/** The step whose answers a server field belongs to. */
function stepOfField(field: string): StepNumber | null {
  for (const step of [1, 2, 3] as StepNumber[]) if ((STEP_FIELDS[step] as readonly string[]).includes(field)) return step;
  return null;
}

export function useApplication() {
  const [view, setView] = useState<View>("loading");
  const [screen, setScreen] = useState<Screen>(1);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [furthest, setFurthest] = useState<Screen>(1);
  const [answers, setAnswers] = useState<Answers>(EMPTY_ANSWERS);
  const [errors, setErrors] = useState<Errors>({});
  const [attempted, setAttempted] = useState(false);
  const [attemptKey, setAttemptKey] = useState(0);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [app, setApp] = useState<Application | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [returnToReview, setReturnToReview] = useState(false);
  const [resumeEmail, setResumeEmail] = useState("");
  const [referral, setReferral] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  // One save at a time: a second Continue while the first is in flight is ignored.
  const busy = useRef(false);
  // Kept across retries of the same first save so the server can de-duplicate them.
  const startKey = useRef<string | null>(null);
  const joinKey = useRef<string | null>(null);
  // The hidden bot trap on step 1 (people never see or fill it).
  const honeypot = useRef<HTMLInputElement>(null);
  const answersRef = useRef(answers);
  answersRef.current = answers;

  /** Show what the server has, then lay unsaved local answers over it. */
  const adopt = useCallback((next: Application | null, options: { restoreDrafts?: boolean } = {}) => {
    setApp(next);
    let merged: Answers = next ? { ...EMPTY_ANSWERS, ...next.answers, phone: next.answers.phone ?? "" } : EMPTY_ANSWERS;
    let restored = false;
    if (options.restoreDrafts && (!next || next.status === "in_progress" || next.status === "joined")) {
      const drafts = unsavedDrafts();
      for (const step of [1, 2, 3] as StepNumber[]) {
        if (!drafts[step]) continue;
        // A draft for a step the server has never seen, or newer edits to an earlier step.
        merged = { ...merged, ...drafts[step] };
        restored = true;
      }
    }
    answersRef.current = merged;
    setAnswers(merged);
    if (restored) setNotice({ tone: "info", text: "We restored answers that hadn't been saved yet. Continue to save them." });
    return merged;
  }, []);

  const goTo = useCallback((next: Screen, dir: 1 | -1) => {
    setDirection(dir);
    setScreen(next);
    setErrors({});
    setAttempted(false);
  }, []);

  const load = useCallback(async () => {
    setView("loading");
    setReferral(captureReferral());
    setSource(captureSource());
    try {
      const current = await waitlistApi.resume();
      const hadDrafts = Object.keys(unsavedDrafts()).length > 0;
      adopt(current, { restoreDrafts: true });
      if (isListed(current)) {
        // A quick joiner with unsaved answers from the full form goes back to it.
        if (current!.status === "joined" && hadDrafts) {
          const step = current!.current_step as Screen;
          setFurthest(step);
          setScreen(step);
          setView("form");
          return;
        }
        forgetAllUnsaved();
        setView("done");
        return;
      }
      const step = (current?.current_step ?? 1) as Screen;
      setFurthest(step);
      setScreen(step);
      // New visitors start with the quick join, unless they have unsaved full form answers.
      const joining = !current && !hadDrafts;
      if (joining && !answersRef.current.store_url) {
        // A personal invite link (?store=) arrives with the store filled in.
        const store = storeFromSearch(typeof window === "undefined" ? "" : window.location.search);
        if (store) {
          const prefilled = { ...answersRef.current, store_url: store };
          answersRef.current = prefilled;
          setAnswers(prefilled);
        }
      }
      setView(joining ? "join" : "form");
    } catch {
      setView("load-error");
    }
  }, [adopt]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = useCallback(<K extends keyof Answers>(field: K, value: Answers[K]) => {
    const next = { ...answersRef.current, [field]: value };
    answersRef.current = next;
    setAnswers(next);
    // Once an error is showing, clear it as soon as the answer is fixed.
    setErrors((current) => {
      if (!current[field]) return current;
      const step = stepOfField(field as string);
      if (!step) return current;
      const fresh = validateStep(step, next);
      const copy = { ...current };
      if (fresh[field]) copy[field] = fresh[field];
      else delete copy[field];
      return copy;
    });
    setSave((s) => (s.kind === "error" || s.kind === "saved" ? { kind: "idle" } : s));
  }, []);

  /** Validate one field when it loses focus (only if it has a value or was already flagged). */
  const blur = useCallback((field: keyof Answers) => {
    const step = stepOfField(field as string);
    if (!step) return;
    const value = answersRef.current[field];
    const empty = value === "" || value === null || (Array.isArray(value) && !value.length);
    setErrors((current) => {
      if (empty && !current[field]) return current;
      const fresh = validateStep(step, answersRef.current);
      const copy = { ...current };
      if (fresh[field]) copy[field] = fresh[field];
      else delete copy[field];
      return copy;
    });
  }, []);

  /** Save one step, retrying the first save's well-known races. */
  const sendStep = useCallback(
    async (step: StepNumber, current: Answers): Promise<Application> => {
      if (step === 1 && !app) {
        const payload: Record<string, unknown> = { ...stepPayload(1, current), hp_field: honeypot.current?.value ?? "" };
        if (referral && REFERRAL_FORMAT.test(referral)) payload.referral_code = referral;
        if (source) payload.source = source;
        return firstSave((key) => waitlistApi.start(payload, key), startKey);
      }
      return waitlistApi.saveStep(step, stepPayload(step, current));
    },
    [app, referral, source],
  );

  const handleError = useCallback(
    (error: unknown, step: StepNumber | null, failure?: string) => {
      const e = error instanceof ApiError ? error : new ApiError(0, null, "Unable to save.");
      if (step) keepUnsaved(step, answersRef.current);
      if (e.code === "VALIDATION") {
        const fields: Errors = {};
        for (const [field, message] of Object.entries(e.fields)) fields[field as keyof Answers] = message;
        setErrors(fields);
        setAttempted(true);
        setAttemptKey((k) => k + 1);
        setSave({ kind: "idle" });
        return;
      }
      if (e.code === "EMAIL_HAS_APPLICATION") {
        setErrors({ work_email: "This email already has an application." });
        setAttempted(true);
        setNotice({ tone: "warn", text: "This email already has an application. We can email you a code to continue it here.", action: "resume" });
        setResumeEmail(answersRef.current.work_email.trim());
        setSave({ kind: "idle" });
        return;
      }
      if (e.code === "NO_SESSION") {
        setNotice({
          tone: "warn",
          text: "This browser is no longer signed in to your application. Continue with your email to pick it up again.",
          action: "resume",
        });
        setResumeEmail(answersRef.current.work_email.trim());
        setSave({ kind: "idle" });
        return;
      }
      if (e.code === "ALREADY_SUBMITTED" && e.application) {
        adopt(e.application);
        forgetAllUnsaved();
        setView("done");
        setSave({ kind: "idle" });
        return;
      }
      if ((e.code === "STEP_LOCKED" || e.code === "INCOMPLETE") && e.application) {
        adopt(e.application);
        const target = (e.step ?? e.application.current_step) as Screen;
        setFurthest(e.application.current_step as Screen);
        goTo(target, -1);
        setNotice({ tone: "warn", text: "Some answers are missing. Please finish this step first." });
        setSave({ kind: "idle" });
        return;
      }
      const fallback = failure ?? (step ? "Unable to save. Retry." : "Unable to submit. Retry.");
      setSave({ kind: "error", message: e.transient ? fallback : e.message || fallback });
    },
    [adopt, goTo],
  );

  const continueStep = useCallback(async () => {
    if (busy.current || screen === 4) return;
    const step = screen as StepNumber;
    const current = answersRef.current;
    const found = validateStep(step, current);
    setAttempted(true);
    if (Object.keys(found).length) {
      setErrors(found);
      setAttemptKey((k) => k + 1);
      setSave({ kind: "idle" });
      return { ok: false as const, errors: found };
    }
    setErrors({});
    busy.current = true;
    setSave({ kind: "saving" });
    try {
      const saved = await sendStep(step, current);
      startKey.current = null;
      forgetUnsaved(step);
      adopt(saved);
      setNotice(
        step === 1 && !app && referral && !saved.referred
          ? { tone: "info", text: `We couldn't find referral code ${referral}, so your application continues without one.` }
          : null,
      );
      const reached = Math.max(saved.current_step, step + 1) as Screen;
      setFurthest(reached);
      setSave({ kind: "saved", step });
      goTo(returnToReview ? 4 : ((step + 1) as Screen), 1);
      if (returnToReview) setReturnToReview(false);
      return { ok: true as const };
    } catch (error) {
      handleError(error, step);
      return { ok: false as const };
    } finally {
      busy.current = false;
    }
  }, [adopt, app, goTo, handleError, referral, returnToReview, screen, sendStep]);

  const back = useCallback(() => {
    if (busy.current || screen === 1) return;
    setSave({ kind: "idle" });
    setNotice(null);
    goTo((screen - 1) as Screen, -1);
  }, [goTo, screen]);

  const edit = useCallback(
    (step: StepNumber) => {
      if (busy.current) return;
      setSave({ kind: "idle" });
      setReturnToReview(true);
      goTo(step, -1);
    },
    [goTo],
  );

  /** Reopen an earlier step from the progress rail (nothing unsaved is sent). */
  const jump = useCallback(
    (target: Screen) => {
      if (busy.current || target === screen || target > furthest) return;
      setSave({ kind: "idle" });
      setNotice(null);
      if (target === 4) {
        setReturnToReview(false);
        goTo(4, 1);
        return;
      }
      setReturnToReview(furthest === 4);
      goTo(target, target < screen ? -1 : 1);
    },
    [furthest, goTo, screen],
  );

  /**
   * Join the waitlist. From the quick join: work email and store address (one
   * idempotent first save, like start). From the full form: with the answers
   * already saved, so someone short on time keeps their place and finishes later.
   */
  const join = useCallback(async () => {
    if (busy.current) return { ok: false as const };
    const current = answersRef.current;
    if (!app) {
      const found = validateJoin(current);
      setAttempted(true);
      if (Object.keys(found).length) {
        setErrors(found);
        setAttemptKey((k) => k + 1);
        setSave({ kind: "idle" });
        return { ok: false as const, errors: found };
      }
    }
    setErrors({});
    busy.current = true;
    setSave({ kind: "saving" });
    try {
      let joined: Application;
      if (app) {
        joined = await waitlistApi.join({});
      } else {
        const payload: Record<string, unknown> = {
          work_email: current.work_email.trim(),
          store_url: current.store_url.trim(),
          hp_field: honeypot.current?.value ?? "",
        };
        if (referral && REFERRAL_FORMAT.test(referral)) payload.referral_code = referral;
        if (source) payload.source = source;
        joined = await firstSave((key) => waitlistApi.join(payload, key), joinKey);
        joinKey.current = null;
      }
      // Keep anything typed but not yet saved on the full form for later.
      adopt(joined);
      setNotice(
        !app && referral && !joined.referred ? { tone: "info", text: `We couldn't find referral code ${referral}, so you joined without one.` } : null,
      );
      setSave({ kind: "idle" });
      setJustSubmitted(true);
      setView("done");
      return { ok: true as const };
    } catch (error) {
      if (!app && error instanceof ApiError && error.status === 404 && error.code === "HTTP_404") {
        // The server doesn't offer the quick join (yet): the full application still works.
        joinKey.current = null;
        setSave({ kind: "idle" });
        setDirection(1);
        setScreen(1);
        setView("form");
        setNotice({ tone: "info", text: "Quick join isn't available right now. Your answers are in the full application below." });
        return { ok: false as const };
      }
      handleError(error, null, "Unable to join. Retry.");
      return { ok: false as const };
    } finally {
      busy.current = false;
    }
  }, [adopt, app, handleError, referral, source]);

  /** From the quick join to the full form, keeping what was typed. */
  const openFullForm = useCallback(() => {
    if (busy.current) return;
    setSave({ kind: "idle" });
    setNotice(null);
    setErrors({});
    setAttempted(false);
    setDirection(1);
    setScreen(1);
    setView("form");
  }, []);

  /** Back to the quick join (only before anything is saved). */
  const openJoin = useCallback(() => {
    if (busy.current || app) return;
    setSave({ kind: "idle" });
    setNotice(null);
    setErrors({});
    setAttempted(false);
    setDirection(-1);
    setView("join");
  }, [app]);

  /** A quick joiner opens the optional full application where they left it. */
  const finishApplication = useCallback(() => {
    if (!app || app.status !== "joined") return;
    const step = (app.current_step || 1) as Screen;
    setJustSubmitted(false);
    setNotice(null);
    setSave({ kind: "idle" });
    setFurthest(step);
    goTo(step, 1);
    setView("form");
  }, [app, goTo]);

  const submit = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setSave({ kind: "saving" });
    try {
      const done = await waitlistApi.submit();
      adopt(done);
      forgetAllUnsaved();
      setSave({ kind: "idle" });
      setJustSubmitted(true);
      setView("done");
    } catch (error) {
      handleError(error, null);
    } finally {
      busy.current = false;
    }
  }, [adopt, handleError]);

  const openResume = useCallback((email?: string) => {
    if (email !== undefined) setResumeEmail(email);
    setView("resume");
  }, []);

  const closeResume = useCallback(() => setView(isListed(app) ? "done" : app ? "form" : "join"), [app]);

  /** A code from the email was accepted: this browser now holds the application. */
  const resumed = useCallback(
    (next: Application) => {
      adopt(next, { restoreDrafts: false });
      startKey.current = null;
      setNotice(null);
      setErrors({});
      setSave({ kind: "idle" });
      if (isListed(next)) {
        forgetAllUnsaved();
        setView("done");
        return;
      }
      const step = next.current_step as Screen;
      setFurthest(step);
      setDirection(1);
      setScreen(step);
      setView("form");
    },
    [adopt],
  );

  /** Shared device: sign this browser out of the application and start a new one. */
  const startOver = useCallback(async () => {
    if (busy.current) return;
    try {
      await waitlistApi.endSession();
    } catch {
      // Signing out is best effort; the page still clears.
    }
    forgetAllUnsaved();
    startKey.current = null;
    joinKey.current = null;
    setApp(null);
    answersRef.current = EMPTY_ANSWERS;
    setAnswers(EMPTY_ANSWERS);
    setFurthest(1);
    setNotice(null);
    setSave({ kind: "idle" });
    setReturnToReview(false);
    goTo(1, -1);
    setView("join");
  }, [goTo]);

  return {
    view,
    screen,
    direction,
    furthest,
    answers,
    errors,
    attempted,
    attemptKey,
    save,
    app,
    notice,
    referral,
    justSubmitted,
    returnToReview,
    resumeEmail,
    honeypot,
    load,
    update,
    blur,
    continueStep,
    back,
    edit,
    jump,
    submit,
    join,
    openFullForm,
    openJoin,
    finishApplication,
    openResume,
    closeResume,
    resumed,
    startOver,
    dismissNotice: () => setNotice(null),
    setReferral: (code: string) => {
      setReferral(code || null);
      rememberReferral(code || null);
    },
  };
}

export type ApplicationState = ReturnType<typeof useApplication>;

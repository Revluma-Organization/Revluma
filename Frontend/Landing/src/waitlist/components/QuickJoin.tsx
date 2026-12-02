import { useState } from "react";
import { ClipboardList, Zap } from "lucide-react";
import { normaliseShopifyUrl } from "../schema";
import { REFERRAL_FORMAT } from "../referral";
import type { ApplicationState } from "../useApplication";
import { TextField } from "./fields";
import { StepFrame } from "./StepFrame";

export const JOIN_LABELS: Record<string, string> = {
  work_email: "Work email",
  store_url: "Shopify store URL",
};

/**
 * The quick join: two answers and the store is on the waitlist, with a place
 * in the queue and a share link. The full application is offered afterwards
 * (optional), with these two answers already filled in.
 */
export function QuickJoin({ state }: { state: ApplicationState }) {
  const { answers: a, errors, update, blur } = state;
  const [showReferral, setShowReferral] = useState(false);
  const [referralError, setReferralError] = useState<string | undefined>();
  const storeHost = normaliseShopifyUrl(a.store_url)?.replace("https://", "");
  const saving = state.save.kind === "saving";

  return (
    <StepFrame
      step={0}
      total={4}
      idBase="wl-join"
      countLabel="Takes under a minute"
      title="Join the waitlist"
      icon={Zap}
      description="Your work email and store address are all we need to hold your place. You can tell us more afterwards, if you like."
      errors={errors}
      labels={JOIN_LABELS}
      showSummary={state.attempted}
      attemptKey={state.attemptKey}
      save={state.save}
      onContinue={() => void state.join()}
      continueLabel="Join the waitlist"
      busyLabel="Joining"
    >
      <div className="wl-grid">
        <TextField
          name="work_email"
          label="Work email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="you@yourstore.com"
          value={a.work_email}
          error={errors.work_email}
          onValue={(v) => update("work_email", v)}
          onBlur={() => blur("work_email")}
          maxLength={254}
          required
        />
        <TextField
          name="store_url"
          label="Shopify store URL"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="yourstore.myshopify.com"
          value={a.store_url}
          error={errors.store_url}
          onValue={(v) => update("store_url", v)}
          onBlur={() => blur("store_url")}
          maxLength={300}
          hint={
            storeHost && !errors.store_url ? (
              <>
                We'll save it as <strong>{storeHost}</strong>. No store connection needed.
              </>
            ) : (
              "Your myshopify.com address or your store's own domain."
            )
          }
          required
        />
        {showReferral || state.referral ? (
          <TextField
            name="referral_code"
            label="Referral code"
            optional
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            placeholder="RV-XXXXXXXX"
            value={state.referral ?? ""}
            error={referralError}
            onValue={(v) => {
              setReferralError(undefined);
              state.setReferral(v.toUpperCase().replace(/\s+/g, ""));
            }}
            onBlur={() => setReferralError(state.referral && !REFERRAL_FORMAT.test(state.referral) ? "Referral codes look like RV-XXXXXXXX." : undefined)}
            maxLength={20}
            hint="From the merchant who shared Revluma with you."
          />
        ) : (
          <div className="wl-field wl-field--link">
            <button type="button" className="wl-link" onClick={() => setShowReferral(true)}>
              Have a referral code?
            </button>
          </div>
        )}
      </div>

      <div className="wl-alt">
        <ClipboardList size={18} strokeWidth={2} aria-hidden="true" />
        <p>
          <strong>Rather tell us everything now?</strong> The full application asks about your store, challenges and priorities. About four minutes, saved as
          you go.{" "}
          <button type="button" className="wl-link" onClick={state.openFullForm} disabled={saving}>
            Fill in the full application
          </button>
        </p>
      </div>

      {/* Bot trap: hidden from people and assistive tech; anything typed here means a bot. */}
      <div className="wl-hp" aria-hidden="true">
        <label htmlFor="wl-hp">Leave this empty</label>
        <input ref={state.honeypot} id="wl-hp" name="hp_field" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>
    </StepFrame>
  );
}

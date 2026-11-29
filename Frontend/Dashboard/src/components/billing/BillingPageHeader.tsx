import type { FC, ReactNode } from "react";

/** Title row shared by the Billing tabs (Overview, Plan, Payment methods, Invoices). */
export const BillingPageHeader: FC<{ title: string; description?: ReactNode; actions?: ReactNode }> = ({ title, description, actions }) => (
  <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <div className="min-w-0">
      <h1 className="font-display text-[24px] font-semibold leading-8 tracking-[-0.03em] text-ink sm:text-[26px]">{title}</h1>
      {description ? <p className="mt-1 max-w-2xl text-[13.5px] leading-5 text-ink-muted">{description}</p> : null}
    </div>
    {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
  </header>
);

/**
 * Revluma's brand surface: the landing page's featured pricing gradient. It is
 * fixed in both themes (like the logo), so white text keeps its contrast.
 */
export const brandSurface = "bg-[linear-gradient(160deg,#6250F2_0%,#3B22DF_55%,#2B13CF_100%)]";

/** Rounded panel in the settings house style. */
export const panelClass = "rounded-2xl border border-line bg-panel shadow-[0_1px_2px_rgba(16,24,40,0.04)]";

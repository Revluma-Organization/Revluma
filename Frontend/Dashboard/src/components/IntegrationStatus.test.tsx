import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { IntegrationStatusBadge, integrationBadgeLabel } from "./IntegrationStatus";

describe("IntegrationStatusBadge", () => {
  it("reads 'Synchronizing' only for a store that has never completed a sync", () => {
    expect(integrationBadgeLabel("synchronizing")).toBe("Synchronizing");
    expect(integrationBadgeLabel("synchronizing", true)).toBe("Refreshing");
  });

  it("never relabels other states", () => {
    expect(integrationBadgeLabel("connected", true)).toBe("Connected");
    expect(integrationBadgeLabel("sync_failed", true)).toBe("Sync failed");
  });

  it("renders the refresh wording next to an already-synced store", () => {
    render(<IntegrationStatusBadge status="synchronizing" previouslySynced />);
    expect(screen.getByText("Refreshing")).toBeInTheDocument();
  });
});

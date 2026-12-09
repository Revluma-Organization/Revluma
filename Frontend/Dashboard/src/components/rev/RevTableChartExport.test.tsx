import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TableChartSpec } from "@/lib/revVisuals";

const exporter = vi.hoisted(() => ({
  chartPngBlob: vi.fn(),
  downloadBlob: vi.fn(),
}));
vi.mock("@/lib/revChartExport", async () => {
  const actual = await vi.importActual<typeof import("@/lib/revChartExport")>("@/lib/revChartExport");
  return { ...actual, chartPngBlob: exporter.chartPngBlob, downloadBlob: exporter.downloadBlob };
});

import RevTableChart from "./RevTableChart";

const spec: TableChartSpec = {
  kind: "bar", labelColumn: 0, categoryLabel: "Product",
  series: [{ column: 1, label: "Net sales" }] as TableChartSpec["series"],
  rows: [{ label: "Ring", values: [120] }, { label: "Chain", values: [80] }],
};

function renderWithSvg(tone: "light" | "dark" = "light") {
  const view = render(<RevTableChart spec={spec} tone={tone} />);
  // jsdom gives ResponsiveContainer no size, so recharts draws nothing; put
  // the chart surface in place the way a browser would.
  const plot = view.container.querySelector("figure > div[aria-hidden='true']")!;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "recharts-surface");
  plot.appendChild(svg);
  return svg;
}

afterEach(() => { exporter.chartPngBlob.mockReset(); exporter.downloadBlob.mockReset(); });

describe("RevTableChart PNG download (ChatGPT interactive charts)", () => {
  it("rasterises the chart on the answer background and downloads it by name", async () => {
    const blob = new Blob(["png"], { type: "image/png" });
    exporter.chartPngBlob.mockResolvedValue(blob);
    const svg = renderWithSvg("dark");
    fireEvent.click(screen.getByRole("button", { name: "Download chart as PNG" }));
    await waitFor(() => expect(exporter.downloadBlob).toHaveBeenCalledTimes(1));
    expect(exporter.chartPngBlob).toHaveBeenCalledWith(svg, "#000000");
    expect(exporter.downloadBlob.mock.calls[0][0]).toBe(blob);
    expect(exporter.downloadBlob.mock.calls[0][1]).toMatch(/^rev-net-sales-\d{4}-\d{2}-\d{2}\.png$/);
  });
  it("explains when the browser cannot create the image", async () => {
    exporter.chartPngBlob.mockRejectedValue(new Error("canvas unavailable"));
    renderWithSvg();
    fireEvent.click(screen.getByRole("button", { name: "Download chart as PNG" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be created");
    expect(exporter.downloadBlob).not.toHaveBeenCalled();
  });
});

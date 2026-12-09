/**
 * Download a rendered chart as a PNG (ChatGPT interactive charts, Jun 2026:
 * "download as PNG"). The chart's own SVG is rasterised at 2x on the answer's
 * background, so the image matches what the merchant sees.
 */

export function chartFileName(label: string | undefined, now = new Date()): string {
  const slug = (label || "chart")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "chart";
  const day = now.toISOString().slice(0, 10);
  return `rev-${slug}-${day}.png`;
}

/** Serialise an SVG element into a standalone SVG document string. */
export function serializeChartSvg(svg: SVGSVGElement, width: number, height: number): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  // Text inherits the page font in the DOM; pin it so the image renders the same.
  clone.setAttribute("font-family", "ui-sans-serif, -apple-system, system-ui, 'Segoe UI', Helvetica, Arial, sans-serif");
  return new XMLSerializer().serializeToString(clone);
}

export async function chartPngBlob(svg: SVGSVGElement, background: string, scale = 2): Promise<Blob> {
  const box = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(box.width || Number(svg.getAttribute("width")) || 600));
  const height = Math.max(1, Math.round(box.height || Number(svg.getAttribute("height")) || 300));
  const markup = serializeChartSvg(svg, width, height);
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("chart image failed to load"));
      element.src = url;
    });
    const padding = 16;
    const canvas = document.createElement("canvas");
    canvas.width = (width + padding * 2) * scale;
    canvas.height = (height + padding * 2) * scale;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas unavailable");
    context.scale(scale, scale);
    context.fillStyle = background;
    context.fillRect(0, 0, width + padding * 2, height + padding * 2);
    context.drawImage(image, padding, padding, width, height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("png encoding failed"))), "image/png");
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

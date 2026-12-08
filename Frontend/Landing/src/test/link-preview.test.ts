import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// What WhatsApp, LinkedIn, X, Slack and email apps show when someone shares a
// link: a large 1200x630 image about that page, not the bare logo.
// Images: Frontend/assets/images/og/, drawn by marketing/og/render_og.py.
const FRONTEND = resolve(__dirname, "../../..");

const PAGES = [
  { file: "index.html", url: "https://getrevluma.com/", image: "landing.jpg" },
  { file: "scan.html", url: "https://getrevluma.com/scan", image: "scan.jpg" },
  { file: "waitlist.html", url: "https://getrevluma.com/waitlist", image: "waitlist.jpg" },
  { file: "updates.html", url: "https://getrevluma.com/updates", image: "updates.jpg" },
];

function meta(html: string, attr: "property" | "name", key: string): string | undefined {
  const m = html.match(new RegExp(`<meta ${attr}="${key.replace(/[:.]/g, "\\$&")}" content="([^"]*)"`));
  return m?.[1];
}

/** Width and height from a baseline or progressive JPEG's SOF marker. */
function jpegSize(buf: Buffer): { width: number; height: number } {
  let i = 2;
  while (i < buf.length) {
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error("no SOF marker");
}

describe("Link previews", () => {
  for (const page of PAGES) {
    it(`${page.file} shares a large image about the page`, () => {
      const html = readFileSync(resolve(FRONTEND, page.file), "utf8");
      const image = `https://getrevluma.com/assets/images/og/${page.image}`;
      expect(meta(html, "property", "og:image")).toMatch(new RegExp(`^${image.replace(/[.?]/g, "\\$&")}(\\?v=\\d+)?$`));
      expect(meta(html, "name", "twitter:image")).toBe(meta(html, "property", "og:image"));
      expect(meta(html, "name", "twitter:card")).toBe("summary_large_image");
      expect(meta(html, "property", "og:url")).toBe(page.url);
      expect(meta(html, "property", "og:title")?.length).toBeGreaterThan(10);
      expect(meta(html, "property", "og:description")?.length).toBeGreaterThan(30);
      expect(meta(html, "property", "og:image:alt")?.length).toBeGreaterThan(20);

      const file = resolve(FRONTEND, "assets/images/og", page.image);
      expect(existsSync(file)).toBe(true);
      const buf = readFileSync(file);
      expect(jpegSize(buf)).toEqual({ width: 1200, height: 630 });
      expect(buf.length).toBeLessThan(300 * 1024); // WhatsApp skips large preview images
    });
  }
});

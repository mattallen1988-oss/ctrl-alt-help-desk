// Custom logo and app icon. Kept in the database, so backups and restores carry them along.
// The settings page converts every upload to PNG in the browser, so PNG is the only type stored or served.
import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import crypto from "node:crypto";
import { sqlite, getSettings, now } from "./storage";
import { audit } from "./audit";
import { esc } from "./mailer";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 2048;

sqlite.exec(`CREATE TABLE IF NOT EXISTS branding (
  kind TEXT PRIMARY KEY, data BLOB NOT NULL, version TEXT NOT NULL, updated TEXT NOT NULL
);`);

type Kind = "logo" | "icon";
const version = (kind: Kind) => (sqlite.prepare("SELECT version FROM branding WHERE kind=?").get(kind) as { version: string } | undefined)?.version;
const image = (kind: Kind) => (sqlite.prepare("SELECT data FROM branding WHERE kind=?").get(kind) as { data: Buffer } | undefined)?.data;

/** Addresses of the custom images, or null while the built-in ones are in use. They change with every upload. */
export function brandingUrls() {
  const logo = version("logo"), icon = version("icon");
  return { logoUrl: logo ? `/api/public/logo?v=${logo}` : null, iconUrl: icon ? `/icon-512.png?v=${icon}` : null };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function problem(b: unknown, kind: Kind): string | null {
  if (!Buffer.isBuffer(b) || b.length < 33 || !b.subarray(0, 8).equals(PNG) || b.toString("latin1", 12, 16) !== "IHDR") return "Send the image as a PNG file";
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) return `The image can be up to ${MAX_SIDE} pixels wide and tall`;
  if (kind === "icon" && (w !== 512 || h !== 512)) return "The icon must be 512 by 512 pixels";
  return null;
}

/** Puts the help desk name and icon in the page itself, so the browser tab is right before the app loads. */
export function brandHtml(html: string) {
  const { iconUrl } = brandingUrls();
  let out = html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(getSettings().appName)}</title>`);
  if (iconUrl) out = out.replace(/(<link rel="(?:icon|apple-touch-icon)" href=")[^"]*"/g, (_m, start) => `${start}${iconUrl}"`);
  return out;
}

export function registerBranding(app: Express, admin: RequestHandler) {
  const send = (res: Response, data: Buffer, cache: string) => {
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", cache);
    res.end(data);
  };

  app.get("/api/public/logo", (req, res) => {
    const data = image("logo");
    if (!data) return res.status(404).json({ message: "No custom logo" });
    send(res, data, req.query.v === version("logo") ? "public, max-age=31536000, immutable" : "no-cache");
  });

  // These replace the built-in files of the same name; without a custom icon the built-in ones are served.
  app.get(["/icon-192.png", "/icon-512.png"], (_req, res, next) => {
    const data = image("icon");
    if (!data) return next();
    send(res, data, "no-cache");
  });
  app.get("/manifest.webmanifest", (_req, res) => {
    const name = getSettings().appName, { iconUrl } = brandingUrls();
    res.setHeader("Cache-Control", "no-cache");
    res.type("application/manifest+json").send(JSON.stringify({
      name, short_name: name, description: "Submit and follow IT tickets.",
      start_url: "./", scope: "./", display: "standalone", background_color: "#ffffff", theme_color: "#0c6a8f",
      icons: iconUrl
        ? [{ src: iconUrl, sizes: "512x512", type: "image/png", purpose: "any" }]
        : [
            { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
          ],
    }));
  });

  const raw = express.raw({ type: () => true, limit: MAX_BYTES });
  const tooLarge = (e: any, _req: Request, res: Response, next: (e?: unknown) => void) =>
    e?.type === "entity.too.large" ? res.status(413).json({ message: "The image must be 2 MB or smaller" }) : next(e);
  const save = (kind: Kind) => (req: Request, res: Response) => {
    const bad = problem(req.body, kind);
    if (bad) return res.status(400).json({ message: bad });
    const v = crypto.createHash("sha256").update(req.body).digest("hex").slice(0, 16);
    sqlite.transaction(() => {
      // A new logo makes the old icon wrong. The settings page sends the matching icon next.
      if (kind === "logo") sqlite.prepare("DELETE FROM branding WHERE kind='icon'").run();
      sqlite.prepare("INSERT INTO branding(kind,data,version,updated) VALUES(?,?,?,?) ON CONFLICT(kind) DO UPDATE SET data=excluded.data, version=excluded.version, updated=excluded.updated").run(kind, req.body, v, now());
    })();
    if (kind === "logo") audit(req.user, "settings.logo", "Uploaded a new logo", req.ip);
    res.json(brandingUrls());
  };
  app.put("/api/settings/branding/logo", admin, raw, tooLarge, save("logo"));
  app.put("/api/settings/branding/icon", admin, raw, tooLarge, save("icon"));
  app.delete("/api/settings/branding", admin, (req, res) => {
    sqlite.prepare("DELETE FROM branding").run();
    audit(req.user, "settings.logo", "Went back to the built-in logo", req.ip);
    res.json(brandingUrls());
  });
}

import express from 'express';
import type { Express, RequestHandler } from 'express';
import fs from "node:fs";
import path from "node:path";
import { brandHtml } from "./branding";

export function serveStatic(app: Express) {
  const distPath = path.resolve(__dirname, "public");
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  const page = fs.readFileSync(path.resolve(distPath, "index.html"), "utf-8");
  const sendPage: RequestHandler = (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.type("html").send(brandHtml(page));
  };
  app.get("/index.html", sendPage);
  app.use(express.static(distPath, { index: false }));

  // fall through to the app page if the file doesn't exist
  app.use("/{*path}", sendPage);
}

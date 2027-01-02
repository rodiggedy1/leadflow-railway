import express, { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { createServer as createViteServer } from "vite";
import viteConfig from "../../vite.config";

export async function setupVite(app: Express, server: Server) {
  const serverOptions = {
    middlewareMode: true,
    hmr: { server, clientPort: 443, protocol: "wss" as const },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "../..",
        "client",
        "index.html"
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

// HTML is revalidated on every load so a page from an older deploy (pointing at bundles that no
// longer exist) is never reused from a browser or Cloudflare cache. ETag/Last-Modified still let an
// unchanged page come back as a cheap 304. Hashed bundles keep express.static's default headers.
const HTML_CACHE_CONTROL = "no-cache";

/**
 * Speed (owner, 2027-01-02): built code files under /assets carry a fingerprint of their contents in their name
 * (index-3VbhLPjn.js). A new release gives every changed file a new name, so browsers may keep these files for a year
 * without asking again; the page itself (index.html, no-cache above) names the current files on every load.
 */
export const HASHED_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";
const HASHED_ASSET_NAME = /-[A-Za-z0-9_-]{8}\.(js|css|woff2?|ttf|otf|png|jpe?g|gif|svg|webp|avif|ico|wasm|json|map)$/;

export function isHashedAssetFile(distPath: string, filePath: string): boolean {
  const relative = path.relative(path.join(distPath, "assets"), filePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
  return HASHED_ASSET_NAME.test(path.basename(filePath));
}

function builtClientPath() {
  return process.env.NODE_ENV === "development"
    ? path.resolve(import.meta.dirname, "../..", "dist", "public")
    : path.resolve(import.meta.dirname, "public");
}

export function serveStatic(app: Express, distPath = builtClientPath()) {
  if (!fs.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  app.use(
    express.static(distPath, {
      setHeaders(res, filePath) {
        if (filePath.endsWith(".html")) res.setHeader("Cache-Control", HTML_CACHE_CONTROL);
        else if (isHashedAssetFile(distPath, filePath)) res.setHeader("Cache-Control", HASHED_ASSET_CACHE_CONTROL);
      },
    })
  );

  // Built bundles live under /assets with hashed names. A missing one (asked for by a page from an
  // older deploy) must be a real 404: answering with index.html makes browsers reject it as a module
  // script ("text/html is not a valid JavaScript MIME type") and the page stays white.
  // no-store keeps Cloudflare and browsers from caching the 404 across a deploy.
  app.use("/assets", (_req, res) => {
    res.status(404).set("Cache-Control", "no-store").type("text/plain").send("Not found");
  });

  // fall through to index.html if the file doesn't exist
  app.use("*", (_req, res) => {
    res.set("Cache-Control", HTML_CACHE_CONTROL);
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateForBrowserModule } from "../../src/main";

describe("generateForBrowserModule", () => {
    let rootPath;

    beforeEach(async () => {
        rootPath = await fs.mkdtemp(
            path.join(os.tmpdir(), "apimock-browser-module-"),
        );
        await fs.mkdir(path.join(rootPath, "api"));
    });

    afterEach(async () => {
        await fs.rm(rootPath, { recursive: true, force: true });
    });

    it("loads mock contents when the generated module is imported", async () => {
        expect.assertions(1);
        await fs.writeFile(
            path.join(rootPath, "api", "profile.json"),
            JSON.stringify({ defaultResponse: { body: { value: "old" } } }),
        );
        await fs.writeFile(
            path.join(rootPath, "api", "users_post.mjs"),
            `export default { defaultResponse: { body: { value: "old" } } };`,
        );
        const outputPath = path.join(rootPath, "public", "mocks.mjs");

        await generateForBrowserModule("api", "public/mocks.mjs", {
            rootPath,
            baseApiPath: "/api",
        });

        await fs.writeFile(
            path.join(rootPath, "api", "profile.json"),
            JSON.stringify({
                defaultResponse: { body: { value: "new-json" } },
            }),
        );
        await fs.writeFile(
            path.join(rootPath, "api", "users_post.mjs"),
            `export default { defaultResponse: { body: { value: "new-module" } } };`,
        );

        const { default: mocks } = await import(
            `${pathToFileURL(outputPath).href}?test=${Date.now()}`
        );

        expect(mocks).toEqual(
            expect.arrayContaining([
                {
                    defaultResponse: { body: { value: "new-json" } },
                    meta: { url: "/api/profile", method: "GET" },
                },
                {
                    defaultResponse: { body: { value: "new-module" } },
                    meta: { url: "/api/users", method: "POST" },
                },
            ]),
        );
    });

    it("rejects CommonJS files because browsers cannot import them", async () => {
        expect.assertions(1);
        await fs.writeFile(
            path.join(rootPath, "api", "legacy.cjs"),
            `module.exports = {};`,
        );

        await expect(
            generateForBrowserModule("api", "public/mocks.mjs", { rootPath }),
        ).rejects.toThrow("CommonJS mock files cannot be dynamically loaded");
    });

    it("rejects paths that cannot be used as Vite and browser imports", async () => {
        expect.assertions(1);
        await fs.writeFile(path.join(rootPath, "api", "profile#1.json"), "{}");

        await expect(
            generateForBrowserModule("api", "generated/mocks.mjs", {
                rootPath,
            }),
        ).rejects.toThrow('Mock file paths cannot contain "#", "?" or "%"');
    });

    it("bundles dynamically imported mocks with Vite", async () => {
        expect.assertions(3);
        await fs.writeFile(
            path.join(rootPath, "api", "user profile.json"),
            JSON.stringify({ defaultResponse: { body: { value: "json" } } }),
        );
        await fs.writeFile(
            path.join(rootPath, "api", "users_post.mjs"),
            `export default { defaultResponse: { body: () => ({ value: "module" }) } };`,
        );
        const outputPath = path.join(rootPath, "generated", "mocks.mjs");

        await generateForBrowserModule("api", outputPath, { rootPath });
        await build({
            configFile: false,
            root: rootPath,
            logLevel: "silent",
            build: {
                outDir: "dist",
                lib: {
                    entry: outputPath,
                    formats: ["es"],
                    fileName: () => "bundle.mjs",
                },
            },
        });
        await fs.writeFile(
            path.join(rootPath, "index.html"),
            `<script type="module" src="/generated/mocks.mjs"></script>`,
        );
        await build({
            configFile: false,
            root: rootPath,
            logLevel: "silent",
            build: { outDir: "app-dist", manifest: true },
        });
        const manifest = JSON.parse(
            await fs.readFile(
                path.join(rootPath, "app-dist", ".vite", "manifest.json"),
                "utf8",
            ),
        );
        expect(
            Object.values(manifest)
                .map((entry) => entry.src)
                .filter(Boolean),
        ).toEqual(
            expect.arrayContaining([
                "api/user profile.json",
                "api/users_post.mjs",
            ]),
        );

        await fs.rm(path.join(rootPath, "api"), {
            recursive: true,
            force: true,
        });
        const { default: mocks } = await import(
            pathToFileURL(path.join(rootPath, "dist", "bundle.mjs")).href
        );

        expect(mocks).toHaveLength(2);
        expect(
            mocks.map(({ defaultResponse, meta }) => ({
                value:
                    typeof defaultResponse.body === "function"
                        ? defaultResponse.body().value
                        : defaultResponse.body.value,
                ...meta,
            })),
        ).toEqual(
            expect.arrayContaining([
                { value: "json", url: "/user profile", method: "GET" },
                { value: "module", url: "/users", method: "POST" },
            ]),
        );
    });
});

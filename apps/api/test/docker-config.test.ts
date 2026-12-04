import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const runningInDockerBuild = process.env.LEDGERLENS_DOCKER_BUILD === "1";

test(
  "Docker image uses the pinned runtime and runs as a non-root user",
  { skip: runningInDockerBuild ? "Docker build configuration is checked by the host test run" : false },
  async () => {
    const [dockerfile, compose] = await Promise.all([
      readFile(new URL("../../../Dockerfile", import.meta.url), "utf8"),
      readFile(new URL("../../../compose.yaml", import.meta.url), "utf8"),
    ]);
    assert.match(dockerfile, /FROM node:24\.22\.3-bookworm-slim AS build/u);
    assert.match(dockerfile, /corepack prepare pnpm@12\.21\.0 --activate/u);
    assert.match(dockerfile, /pnpm install --frozen-lockfile/u);
    assert.match(dockerfile, /pnpm check && LEDGERLENS_DOCKER_BUILD=1 pnpm test && pnpm build/u);
    assert.match(dockerfile, /USER node/u);
    assert.match(dockerfile, /DATABASE_PATH=\/data\/ledgerlens\.sqlite/u);
    assert.doesNotMatch(dockerfile, /persistence-probe/u);
    assert.doesNotMatch(dockerfile, /chmod\s+(?:-R\s+)?777/u);
    assert.match(compose, /target:\s+production/u);
    assert.match(compose, /\$\{LEDGERLENS_IMAGE:-ledgerlens:local\}/u);
    assert.match(compose, /\$\{LEDGERLENS_HTTP_PORT:-8080\}:3000/u);
    assert.match(compose, /app-data:\/data/u);
  },
);

test("Docker build context excludes local data and generated files", {
  skip: runningInDockerBuild ? "Docker build configuration is checked by the host test run" : false,
}, async () => {
  const ignore = await readFile(new URL("../../../.dockerignore", import.meta.url), "utf8");
  for (const required of [".env", ".env.*", ".data", "**/*.sqlite", "**/*.pdf", "node_modules", "dist"]) {
    assert.ok(ignore.split(/\r?\n/u).includes(required), `missing Docker exclusion: ${required}`);
  }
});

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const checkScript = fileURLToPath(
  new URL("./check-package-versions.ts", import.meta.url)
);

test("requires a package version update when only a source file is deleted", () => {
  using fixture = {
    path: mkdtempSync(join(tmpdir(), "hono-kit-release-")),
    [Symbol.dispose]() {
      rmSync(this.path, { recursive: true, force: true });
    },
  };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=Release test",
        "-c",
        "user.email=release-test@example.invalid",
        ...args,
      ],
      { cwd: fixture.path }
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  const packageDir = join(fixture.path, "packages/example");
  const manifestPath = join(packageDir, "package.json");
  const writeManifest = (version: string) =>
    writeFileSync(manifestPath, JSON.stringify({ name: "example", version }));

  git("init", "--quiet");
  mkdirSync(join(packageDir, "src"), { recursive: true });
  writeManifest("1.0.0");
  writeFileSync(
    join(packageDir, "src/index.ts"),
    "export const example = 1;\n"
  );
  git("add", "packages");
  git("commit", "--quiet", "-m", "Initial package");
  const base = git("rev-parse", "HEAD");
  const check = () =>
    Bun.spawnSync([process.execPath, checkScript, base, "HEAD"], {
      cwd: fixture.path,
    });
  git("rm", "--quiet", "packages/example/src/index.ts");
  git("commit", "--quiet", "-m", "Remove source file");

  const missingVersion = check();
  expect(missingVersion.exitCode).toBe(1);
  expect(missingVersion.stderr.toString()).toContain(
    "example: package files changed but version is still 1.0.0"
  );

  writeManifest("1.0.1");
  git("add", "packages/example/package.json");
  git("commit", "--quiet", "-m", "Declare new version");
  expect(check().exitCode).toBe(0);
});

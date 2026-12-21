import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export const presentation = "lib/presentation/quote_badge.dart";
export const domain = "lib/domain/quote_price.dart";
export const data = "lib/data/quote_repository.dart";
const sources = {
  [presentation]: `import 'package:flutter/widgets.dart';
import '../data/quote_repository.dart';

int badgePrice(int cents) => QuoteRepository().quote(cents);

class QuoteBadge extends StatelessWidget {
  const QuoteBadge({required this.cents, super.key});
  final int cents;

  int badgeWidth() {
    if (cents > 1000) return cents ~/ 10;
    if (cents < 100) return cents + 10;
    return cents;
  }

  @override
  Widget build(BuildContext context) => SizedBox(width: badgeWidth().toDouble());
}
`,
  [domain]: "int quotePrice(int cents) => cents + 25;\n\nabstract interface class QuoteSourceRepository {\n  int quote(int cents);\n}\n",
  [data]: "import '../domain/quote_price.dart';\n\nclass QuoteRepository implements QuoteSourceRepository {\n  @override\n  int quote(int cents) => quotePrice(cents);\n}\n",
  "pubspec.yaml": "name: archpilot_synthetic_quote\nenvironment:\n  sdk: '>=3.0.0 <4.0.0'\ndependencies:\n  flutter:\n    sdk: flutter\n"
};

export function nativeGit() {
  const executable = process.platform === "win32" ? "git.exe" : "git";
  return realpathSync(process.env.ARCHPILOT_REPOSITORY_GIT_EXECUTABLE ?? (process.env.PATH ?? "").split(delimiter)
    .filter(Boolean).map(path => join(path, executable)).find(path => existsSync(path)) ?? executable);
}

export async function createSyntheticFixture(git: string) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "archpilot-synthetic-refactoring-"));
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    const command = (...args: string[]) => execFileSync(git, ["-c", "core.hooksPath=./absent-hooks",
      "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", ...args], {
      cwd: root, encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "pipe"],
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(root, "absent-global-config"), GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" }
    }).trim();
    for (const [path, text] of Object.entries(sources)) {
      const file = join(root, ...path.split("/"));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text, { flag: "wx" });
    }
    command("init", "--quiet", "--template=", "--initial-branch=main");
    command("add", "--all");
    command("commit", "--quiet", "-m", "Synthetic ArchPilot refactoring fixture");
    return { root, commit: command("rev-parse", "HEAD"), paths: [presentation, domain, data], git, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

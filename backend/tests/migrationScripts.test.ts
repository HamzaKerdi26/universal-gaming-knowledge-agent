import fs from "fs";
import path from "path";

describe("Prisma migration npm scripts", () => {
  it("routes every supported migration alias through the PowerShell wrapper", () => {
    const packagePath = path.resolve(__dirname, "..", "package.json");
    const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8")) as {
      scripts: Record<string, string>;
    };
    const migrationScripts = Object.entries(packageJson.scripts).filter(
      ([name]) => name === "prisma:migrate" || name.startsWith("prisma:migrate:")
    );

    expect(migrationScripts.map(([name]) => name).sort()).toEqual([
      "prisma:migrate",
      "prisma:migrate:deploy",
      "prisma:migrate:dev",
      "prisma:migrate:status",
    ]);
    for (const [, command] of migrationScripts) {
      expect(command).toContain("scripts\\migrate.ps1");
    }
  });
});

import { spawn } from "node:child_process";

// Redocly CLI runs npm internally for update checks, which:
// 1. Prints "new version available" banners
// 2. Warns about pnpm-specific npm_config_* env vars npm doesn't recognize
// Fix both: disable update notifications and strip pnpm env vars.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("npm_config_")),
);
cleanEnv["REDOCLY_TELEMETRY"] = "off";

export function run(
  command: string,
  args: string[],
  cwd: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: cleanEnv,
      stdio: "inherit",
    });

    child.on("error", reject);

    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `${command} ${args.join(" ")} failed with code ${String(code)}`,
        ),
      );
    });
  });
}

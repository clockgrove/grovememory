import { existsSync } from "node:fs";
import { createRequire } from "node:module";

// Probe before offering the optional package, including on a search-only install.
export function card() {
  if (process.platform === "darwin" && process.arch === "arm64") return "coreml";
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    !["/proc/driver/nvidia", "/dev/nvidiactl", "/usr/lib/wsl/lib/libnvidia-ml.so.1"].some((path) =>
      existsSync(path),
    )
  )
    return;
  try {
    const { DynamicLibrary } = createRequire(import.meta.url)("node:ffi");
    const driver = new DynamicLibrary("libcuda.so.1");
    try {
      if (driver.getFunction("cuInit", { arguments: ["u32"], return: "i32" })(0) === 0)
        return "cuda";
    } finally {
      driver.close();
    }
  } catch {
    // The driver may be installed without an accessible card.
  }
}

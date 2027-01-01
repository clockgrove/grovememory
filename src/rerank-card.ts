import { existsSync } from "node:fs";
import { createRequire } from "node:module";

// Node says once, as node:ffi loads, that it is experimental. That tells the person nothing.
function ffi() {
  const emit = process.emitWarning;
  process.emitWarning = ((...args: Parameters<typeof emit>) => {
    if (!String(args[0]).startsWith("FFI is an experimental feature")) emit.apply(process, args);
  }) as typeof emit;
  try {
    return createRequire(import.meta.url)("node:ffi");
  } finally {
    process.emitWarning = emit;
  }
}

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
    const { DynamicLibrary } = ffi();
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
